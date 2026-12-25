import io
import json
import logging
import sys
from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.logging_config import (
    REQUEST_ID_HEADER,
    JsonFormatter,
    JsonStreamHandler,
    RequestLogMiddleware,
    configure_logging,
    request_id_var,
)

SERVICE = "test-service"


class Collector(logging.Handler):
    """Keeps every line written while a request runs, already formatted as JSON.

    The line has to be built while the request runs, because the identifier of the request is
    only known during it.
    """

    def __init__(self) -> None:
        super().__init__()
        self.setFormatter(JsonFormatter(SERVICE))
        self.lines: list[dict] = []

    def emit(self, record: logging.LogRecord) -> None:
        # The test client (httpx) logs the requests it makes, in this same process. Those lines
        # are not the service's: they would show the query string the service must not log.
        if record.name.startswith("httpx"):
            return
        self.lines.append(json.loads(self.format(record)))


@pytest.fixture
def collector() -> Iterator[Collector]:
    handler = Collector()
    root = logging.getLogger()
    previous_level = root.level
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    yield handler
    root.removeHandler(handler)
    root.setLevel(previous_level)


@pytest.fixture
def client() -> TestClient:
    """A small app with the middleware, so these tests need no database or Redis."""
    app = FastAPI()
    app.add_middleware(RequestLogMiddleware)

    @app.get("/ping")
    def ping() -> dict[str, str]:
        logging.getLogger("test").info("inside the endpoint")
        return {"request_id": request_id_var.get()}

    @app.get("/boom")
    def boom() -> None:
        raise RuntimeError("something broke")

    return TestClient(app, raise_server_exceptions=False)


def make_record(message: str = "hello", **extra) -> logging.LogRecord:
    record = logging.LogRecord("test", logging.INFO, __file__, 1, message, None, None)
    record.__dict__.update(extra)
    return record


class TestJsonFormatter:
    def test_writes_one_json_object_with_the_fixed_fields(self):
        line = JsonFormatter(SERVICE).format(make_record("hello"))

        entry = json.loads(line)
        assert entry["level"] == "INFO"
        assert entry["service"] == SERVICE
        assert entry["logger"] == "test"
        assert entry["message"] == "hello"
        assert entry["timestamp"].endswith("+00:00")

    def test_leaves_out_the_request_id_when_there_is_none(self):
        entry = json.loads(JsonFormatter(SERVICE).format(make_record()))

        assert "request_id" not in entry

    def test_includes_the_request_id_of_the_request_in_progress(self):
        token = request_id_var.set("abc-123")
        try:
            entry = json.loads(JsonFormatter(SERVICE).format(make_record()))
        finally:
            request_id_var.reset(token)

        assert entry["request_id"] == "abc-123"

    def test_includes_only_the_extra_fields_it_knows(self):
        record = make_record(status=200, path="/x", customer_name="Acme")

        entry = json.loads(JsonFormatter(SERVICE).format(record))

        assert entry["status"] == 200
        assert entry["path"] == "/x"
        assert "customer_name" not in entry  # not on the list: it could be personal data

    def test_keeps_a_traceback_and_accented_text_in_a_single_line(self):
        try:
            raise ValueError("falló la conexión")
        except ValueError:
            record = logging.LogRecord("test", logging.ERROR, __file__, 1, "Error", None, None)
            record.exc_info = sys.exc_info()

        line = JsonFormatter(SERVICE).format(record)

        assert "\n" not in line
        entry = json.loads(line)
        assert "ValueError: falló la conexión" in entry["exception"]
        assert "Traceback" in entry["exception"]


class TestRequestLogMiddleware:
    def test_gives_each_request_an_identifier_and_returns_it(self, client: TestClient):
        response = client.get("/ping")

        request_id = response.headers[REQUEST_ID_HEADER]
        assert len(request_id) == 32
        assert response.json() == {"request_id": request_id}

    def test_uses_the_identifier_the_caller_sends(self, client: TestClient):
        response = client.get("/ping", headers={REQUEST_ID_HEADER: "from-the-gateway.1"})

        assert response.headers[REQUEST_ID_HEADER] == "from-the-gateway.1"

    @pytest.mark.parametrize("sent", ["has spaces", "x" * 65, "line\tbreak", "a;b"])
    def test_replaces_an_identifier_that_is_not_valid(self, client: TestClient, sent: str):
        response = client.get("/ping", headers={REQUEST_ID_HEADER: sent})

        assert response.headers[REQUEST_ID_HEADER] != sent
        assert len(response.headers[REQUEST_ID_HEADER]) == 32

    def test_every_line_of_the_request_carries_its_identifier(
        self, client: TestClient, collector: Collector
    ):
        client.get("/ping", headers={REQUEST_ID_HEADER: "req-1"})

        assert [line["message"] for line in collector.lines] == ["inside the endpoint", "request"]
        assert {line["request_id"] for line in collector.lines} == {"req-1"}

    def test_logs_the_request_with_its_method_path_status_and_duration(
        self, client: TestClient, collector: Collector
    ):
        client.get("/ping")

        line = collector.lines[-1]
        assert (line["method"], line["path"], line["status"]) == ("GET", "/ping", 200)
        assert line["duration_ms"] >= 0

    def test_does_not_log_the_query_string(self, client: TestClient, collector: Collector):
        client.get("/ping?customer=Acme%20S.L.&tax_id=B12345678")

        assert "Acme" not in json.dumps(collector.lines)
        assert "B12345678" not in json.dumps(collector.lines)
        assert collector.lines[-1]["path"] == "/ping"

    def test_does_not_leak_the_identifier_to_the_next_request(self, client: TestClient):
        client.get("/ping")

        assert request_id_var.get() is None

    def test_answers_an_unhandled_error_with_the_common_body_and_the_identifier(
        self, client: TestClient, collector: Collector
    ):
        response = client.get("/boom", headers={REQUEST_ID_HEADER: "req-err"})

        assert response.status_code == 500
        assert response.json() == {
            "error": {"code": "INTERNAL_ERROR", "message": "Internal server error"}
        }
        assert response.headers[REQUEST_ID_HEADER] == "req-err"

    def test_logs_the_unhandled_error_once_with_its_traceback_and_identifier(
        self, client: TestClient, collector: Collector
    ):
        client.get("/boom", headers={REQUEST_ID_HEADER: "req-err"})

        errors = [line for line in collector.lines if line["level"] == "ERROR"]
        assert len(errors) == 1
        assert "RuntimeError: something broke" in errors[0]["exception"]
        assert errors[0]["request_id"] == "req-err"
        assert collector.lines[-1]["status"] == 500


class TestConfigureLogging:
    @pytest.fixture(autouse=True)
    def restore_logging(self) -> Iterator[None]:
        root = logging.getLogger()
        handlers, level = list(root.handlers), root.level
        uvicorn_access = logging.getLogger("uvicorn.access")
        disabled = uvicorn_access.disabled
        yield
        root.handlers, root.level = handlers, level
        uvicorn_access.disabled = disabled

    def test_writes_every_line_as_json_to_the_stream(self):
        stream = io.StringIO()
        configure_logging(SERVICE, stream=stream)

        logging.getLogger("app.something").warning("careful")
        logging.getLogger("uvicorn.error").info("Started server process [1]")

        lines = stream.getvalue().splitlines()
        entries = [json.loads(line) for line in lines]
        assert [entry["message"] for entry in entries] == [
            "careful",
            "Started server process [1]",
        ]
        assert {entry["service"] for entry in entries} == {SERVICE}

    def test_can_be_called_twice_without_repeating_every_line(self):
        stream = io.StringIO()
        configure_logging(SERVICE, stream=stream)
        configure_logging(SERVICE, stream=stream)

        logging.getLogger("app.something").warning("once")

        assert len(stream.getvalue().splitlines()) == 1
        installed = [h for h in logging.getLogger().handlers if isinstance(h, JsonStreamHandler)]
        assert len(installed) == 1

    def test_turns_off_the_access_log_of_uvicorn(self):
        stream = io.StringIO()
        configure_logging(SERVICE, stream=stream)

        logging.getLogger("uvicorn.access").info('127.0.0.1 - "GET / HTTP/1.1" 200')

        assert stream.getvalue() == ""

    def test_reads_the_level_from_the_environment(self, monkeypatch: pytest.MonkeyPatch):
        monkeypatch.setenv("LOG_LEVEL", "warning")
        stream = io.StringIO()
        configure_logging(SERVICE, stream=stream)

        logging.getLogger("app.something").info("hidden")
        logging.getLogger("app.something").warning("shown")

        assert [json.loads(line)["message"] for line in stream.getvalue().splitlines()] == ["shown"]

    def test_falls_back_to_info_when_the_level_is_not_valid(self, monkeypatch: pytest.MonkeyPatch):
        monkeypatch.setenv("LOG_LEVEL", "LOUD")
        configure_logging(SERVICE, stream=io.StringIO())

        assert logging.getLogger().level == logging.INFO
