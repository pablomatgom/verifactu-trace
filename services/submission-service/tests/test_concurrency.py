import asyncio
import json
from dataclasses import dataclass, field

import pytest
from starlette.types import Receive, Scope, Send

from app.concurrency import ConcurrencyLimitMiddleware

# anyio's own pytest plugin runs the async tests: no extra dependency is needed.
pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@dataclass
class Answer:
    status: int
    headers: dict[str, str] = field(default_factory=dict)
    body: dict = field(default_factory=dict)


class Service:
    """A bare ASGI application: `/slow` waits until the test lets it go, `/health` is instant."""

    def __init__(self) -> None:
        self.release = asyncio.Event()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["path"] == "/boom":
            raise RuntimeError("something broke")
        if scope["path"] == "/slow":
            await self.release.wait()
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"{}"})


def limited(service: Service, limit: int, wait_seconds: float) -> ConcurrencyLimitMiddleware:
    return ConcurrencyLimitMiddleware(service, limit=limit, wait_seconds=wait_seconds)


async def get(app: ConcurrencyLimitMiddleware, path: str) -> Answer:
    """Send one request straight to the ASGI application and collect what it answers."""
    scope = {"type": "http", "method": "GET", "path": path, "headers": [], "query_string": b""}
    messages: list[dict] = []

    async def receive() -> dict:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict) -> None:
        messages.append(message)

    try:
        await app(scope, receive, send)
    except RuntimeError:
        return Answer(status=500)
    start = next(m for m in messages if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
    headers = {key.decode(): value.decode() for key, value in start["headers"]}
    return Answer(status=start["status"], headers=headers, body=json.loads(body))


async def settle() -> None:
    """Let the tasks that were just started run until they wait."""
    await asyncio.sleep(0.05)


async def test_lets_in_as_many_requests_as_the_limit():
    service = Service()
    app = limited(service, limit=2, wait_seconds=1)
    first = asyncio.create_task(get(app, "/slow"))
    second = asyncio.create_task(get(app, "/slow"))
    await settle()
    service.release.set()

    answers = await asyncio.gather(first, second)

    assert [answer.status for answer in answers] == [200, 200]


async def test_answers_503_when_there_is_no_place_after_the_wait():
    service = Service()
    app = limited(service, limit=1, wait_seconds=0.05)
    busy = asyncio.create_task(get(app, "/slow"))
    await settle()

    rejected = await get(app, "/slow")
    service.release.set()
    await busy

    assert rejected.status == 503
    assert rejected.headers["retry-after"] == "1"
    assert rejected.body == {
        "error": {"code": "SERVICE_BUSY", "message": "Too many requests, try again"}
    }


async def test_a_request_waits_for_a_place_that_frees_up_in_time():
    service = Service()
    app = limited(service, limit=1, wait_seconds=2)
    busy = asyncio.create_task(get(app, "/slow"))
    await settle()
    waiting = asyncio.create_task(get(app, "/slow"))
    await settle()
    service.release.set()  # the first one ends, and the second takes its place

    answers = await asyncio.gather(busy, waiting)

    assert [answer.status for answer in answers] == [200, 200]


async def test_the_health_check_is_never_held_back():
    service = Service()
    app = limited(service, limit=1, wait_seconds=0.05)
    busy = asyncio.create_task(get(app, "/slow"))
    await settle()

    health = await get(app, "/health")
    service.release.set()
    await busy

    assert health.status == 200


async def test_frees_the_place_when_a_request_fails():
    service = Service()
    app = limited(service, limit=1, wait_seconds=0.05)

    failed = await get(app, "/boom")
    service.release.set()  # so that /slow answers at once
    after = await get(app, "/slow")

    assert failed.status == 500
    assert after.status == 200  # the place was released, or this would be a 503


async def test_a_rejected_request_does_not_take_a_place():
    service = Service()
    app = limited(service, limit=1, wait_seconds=0.02)
    busy = asyncio.create_task(get(app, "/slow"))
    await settle()
    for _ in range(3):
        assert (await get(app, "/slow")).status == 503
    service.release.set()
    await busy

    after = await get(app, "/slow")

    assert after.status == 200


@pytest.mark.parametrize("limit", [3, 12])
async def test_never_works_on_more_requests_than_the_limit(limit: int):
    service = Service()
    app = limited(service, limit=limit, wait_seconds=0.05)
    tasks = [asyncio.create_task(get(app, "/slow")) for _ in range(limit * 2)]
    await asyncio.sleep(0.2)  # long enough for those that found no place to be rejected
    service.release.set()

    statuses = sorted(answer.status for answer in await asyncio.gather(*tasks))

    assert statuses.count(200) == limit
    assert statuses.count(503) == limit
