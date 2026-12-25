import logging

import pytest
from fastapi.testclient import TestClient
from redis import Redis
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy.exc import OperationalError

from app.api.health import get_health_redis
from app.db import get_session
from app.main import app

SERVICE = "traceability-service"


class UpSession:
    """Stands in for a session whose database answers."""

    def execute(self, *args, **kwargs):
        return None


class DownSession:
    """Stands in for a session whose database does not answer."""

    # Only `execute` is needed: it is what /health calls. It fails at once, which is much
    # faster than a real connection to a closed port (130 s on Windows).
    def execute(self, *args, **kwargs):
        raise OperationalError("SELECT 1", {}, Exception("connection refused"))


class UpRedis:
    """Stands in for a Redis that answers PING."""

    def ping(self) -> bool:
        return True


class DownRedis:
    """Stands in for a Redis that does not answer."""

    def ping(self) -> bool:
        raise RedisConnectionError("connection refused")


def get_health(session, redis):
    """Call /health with the given stand-ins for PostgreSQL and Redis."""
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_health_redis] = lambda: redis
    try:
        return TestClient(app).get("/health")
    finally:
        app.dependency_overrides.clear()


# Uses the real PostgreSQL and Redis of the tests (skipped without them).
def test_health_returns_ok(client: TestClient, redis_client: Redis):
    app.dependency_overrides[get_health_redis] = lambda: redis_client

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": SERVICE,
        "dependencies": {"database": "ok", "redis": "ok"},
    }


# The following tests run without infrastructure: the dependencies are simulated.
def test_health_returns_ok_when_both_dependencies_answer():
    response = get_health(UpSession(), UpRedis())

    assert response.status_code == 200
    assert response.json()["dependencies"] == {"database": "ok", "redis": "ok"}


def test_health_returns_503_when_the_database_is_down():
    response = get_health(DownSession(), UpRedis())

    assert response.status_code == 503
    assert response.json() == {
        "status": "unavailable",
        "service": SERVICE,
        "dependencies": {"database": "unavailable", "redis": "ok"},
        "detail": "database",
    }


def test_health_returns_503_when_redis_is_down():
    response = get_health(UpSession(), DownRedis())

    assert response.status_code == 503
    assert response.json() == {
        "status": "unavailable",
        "service": SERVICE,
        "dependencies": {"database": "ok", "redis": "unavailable"},
        "detail": "redis",
    }


def test_health_names_every_dependency_that_is_down():
    response = get_health(DownSession(), DownRedis())

    assert response.status_code == 503
    assert response.json()["detail"] == "database, redis"


def test_health_logs_why_each_check_failed(caplog: pytest.LogCaptureFixture):
    with caplog.at_level(logging.WARNING):
        get_health(DownSession(), DownRedis())

    assert "Database health check failed" in caplog.text
    assert "Redis health check failed" in caplog.text
    assert "connection refused" in caplog.text  # the cause is in the log, not in the response
