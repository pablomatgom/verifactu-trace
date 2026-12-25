"""Structured logs: every line the service writes is one JSON object.

`configure_logging` sends everything to a stream (stdout in the containers) in the same format:
the logs of the application, those of uvicorn and, when the migrations run, those of Alembic.
`RequestLogMiddleware` gives each request an identifier, returns it in a header and writes one
line per request, so everything a request did can be found by that identifier.

Nothing here logs the query string, the headers or the body of a request: they can hold the
name or the tax id of a customer.
"""

import json
import logging
import os
import re
import sys
import time
import uuid
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import TextIO

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

REQUEST_ID_HEADER = "X-Request-Id"

# What a caller may send as identifier. Anything else is replaced, so a client cannot fill the
# logs with long text or with characters that break a line.
_VALID_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")

# The identifier of the request being handled. It lives in a ContextVar so any code that runs
# for the request (including the endpoints that FastAPI runs in a thread) can read it.
request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

# The fields a log call can add with `extra={...}`. Others are ignored on purpose.
EXTRA_FIELDS = ("method", "path", "status", "duration_ms")

logger = logging.getLogger(__name__)


class JsonFormatter(logging.Formatter):
    """Writes each record as a single line of JSON."""

    def __init__(self, service: str):
        super().__init__()
        self._service = service

    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(
                timespec="milliseconds"
            ),
            "level": record.levelname,
            "service": self._service,
            "logger": record.name,
            "message": record.getMessage(),
        }
        request_id = request_id_var.get()
        if request_id:
            entry["request_id"] = request_id
        for field in EXTRA_FIELDS:
            if hasattr(record, field):
                entry[field] = getattr(record, field)
        if record.exc_info:
            # The traceback has line breaks; inside a JSON string they are escaped, so the
            # record is still one line.
            entry["exception"] = self.formatException(record.exc_info)
        return json.dumps(entry, ensure_ascii=False)


class JsonStreamHandler(logging.StreamHandler):
    """The handler configure_logging installs. A class of its own, so it can find it again."""


def _level() -> int:
    """The level of LOG_LEVEL (INFO if it is missing or is not a level name)."""
    name = os.environ.get("LOG_LEVEL", "INFO").upper()
    return logging.getLevelNamesMapping().get(name, logging.INFO)


def configure_logging(service: str, stream: TextIO | None = None) -> None:
    """Send every log of the process to `stream` (stdout by default) as JSON.

    Safe to call more than once: it replaces the handler it installed before.
    """
    handler = JsonStreamHandler(stream or sys.stdout)
    handler.setFormatter(JsonFormatter(service))

    root = logging.getLogger()
    root.handlers = [h for h in root.handlers if not isinstance(h, JsonStreamHandler)]
    root.addHandler(handler)
    root.setLevel(_level())

    # uvicorn installs its own handlers (plain text). Remove them so its records reach the root
    # handler, and turn off its access log: the middleware writes a richer line per request.
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
    logging.getLogger("uvicorn.access").disabled = True


def _request_id_of(scope: Scope) -> str:
    """The identifier the caller sent, if it is valid, or a new one."""
    sent = Headers(scope=scope).get(REQUEST_ID_HEADER)
    if sent and _VALID_REQUEST_ID.fullmatch(sent):
        return sent
    return uuid.uuid4().hex


class RequestLogMiddleware:
    """Gives every request an identifier and logs it when it ends.

    The identifier is the one the caller sent in `X-Request-Id` (the gateway sends one) or a new
    one. It is returned in the same header and added to every log line written while the
    request runs.
    """

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = _request_id_of(scope)
        token = request_id_var.set(request_id)
        started_at = time.perf_counter()
        status = 500
        response_started = False

        async def send_with_id(message: Message) -> None:
            nonlocal status, response_started
            if message["type"] == "http.response.start":
                response_started = True
                status = message["status"]
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception:
            # Log it here, where the identifier is still set, and answer with the common error
            # body. Letting it go would leave uvicorn to log it without the identifier.
            logger.exception("Unhandled error while handling the request")
            if response_started:
                raise
            body = {"error": {"code": "INTERNAL_ERROR", "message": "Internal server error"}}
            await JSONResponse(body, status_code=500)(scope, receive, send_with_id)
        finally:
            logger.info(
                "request",
                extra={
                    "method": scope["method"],
                    "path": scope["path"],
                    "status": status,
                    "duration_ms": round((time.perf_counter() - started_at) * 1000, 1),
                },
            )
            request_id_var.reset(token)
