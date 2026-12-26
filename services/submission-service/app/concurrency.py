"""Load shedding: no more requests are worked on at once than the database pool can serve.

Why. Every request that touches the database holds one connection from the pool until its
response is built, and it needs a worker thread to finish. With more requests than connections,
the threads fill up with requests that wait for a connection, and the requests that hold the
connections wait for a thread: nobody moves until the waiting requests give up (the pool timeout),
one batch after another. A burst of a few hundred requests then keeps the service blocked for
minutes after it has ended.

What. `ConcurrencyLimitMiddleware` lets in at most `limit` requests at a time. A request that
finds no free place waits a moment and, if none frees, is answered at once with `503` and
`Retry-After`, so the client knows to try again instead of waiting for a timeout. The health
check is never held back.
"""

import asyncio

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# These paths are always let in, so that a busy service can still say it is alive.
EXEMPT_PATHS = frozenset({"/health"})


class ConcurrencyLimitMiddleware:
    """Answers `503` to a request that finds the service full for longer than `wait_seconds`."""

    def __init__(self, app: ASGIApp, limit: int, wait_seconds: float):
        self.app = app
        self._wait_seconds = wait_seconds
        self._places = asyncio.Semaphore(limit)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] in EXEMPT_PATHS:
            await self.app(scope, receive, send)
            return

        try:
            await asyncio.wait_for(self._places.acquire(), self._wait_seconds)
        except TimeoutError:
            body = {"error": {"code": "SERVICE_BUSY", "message": "Too many requests, try again"}}
            response = JSONResponse(body, status_code=503, headers={"Retry-After": "1"})
            await response(scope, receive, send)
            return

        try:
            await self.app(scope, receive, send)
        finally:
            self._places.release()
