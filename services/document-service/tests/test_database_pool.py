import pytest
from sqlalchemy import Engine, text

from app.config import max_concurrent_requests, queue_wait_seconds
from app.db import IDLE_IN_TRANSACTION_TIMEOUT_MS, MAX_OVERFLOW, POOL_SIZE, POOL_TIMEOUT_SECONDS


def test_the_default_limit_leaves_connections_free_for_the_health_check():
    # A request that gets in must always find a connection, and some are kept for /health.
    assert max_concurrent_requests() <= POOL_SIZE + MAX_OVERFLOW - 3


def test_the_limit_and_the_wait_can_be_set_from_the_environment(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MAX_CONCURRENT_REQUESTS", "7")
    monkeypatch.setenv("QUEUE_WAIT_SECONDS", "0.5")

    assert max_concurrent_requests() == 7
    assert queue_wait_seconds() == 0.5


def test_a_request_waits_for_a_connection_for_a_short_time_only():
    assert POOL_TIMEOUT_SECONDS <= 5


# Uses the PostgreSQL of the tests (skipped without it).
def test_the_pool_has_the_configured_size(engine: Engine):
    assert engine.pool.size() == POOL_SIZE  # type: ignore[attr-defined]
    assert engine.pool._max_overflow == MAX_OVERFLOW  # type: ignore[attr-defined]
    assert engine.pool.timeout() == POOL_TIMEOUT_SECONDS  # type: ignore[attr-defined]


def test_postgresql_closes_a_connection_left_idle_in_a_transaction(engine: Engine):
    with engine.connect() as connection:
        value = connection.execute(text("SHOW idle_in_transaction_session_timeout")).scalar_one()

    assert value == "1min"
    assert IDLE_IN_TRANSACTION_TIMEOUT_MS == 60_000
