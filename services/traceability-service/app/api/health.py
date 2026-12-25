import logging
from functools import lru_cache
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response, status
from redis import Redis
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import redis_url
from app.db import get_session

SERVICE_NAME = "traceability-service"

logger = logging.getLogger(__name__)

router = APIRouter()

# How long to wait for each dependency.
TIMEOUT_SECONDS = 2


# Its own client, not the consumer's: the consumer waits up to 5 s for new entries, which is far
# too long for a health check. Creating it does not connect.
@lru_cache
def get_health_redis() -> Redis:
    """The Redis client of the health check, shared by every request."""
    return Redis.from_url(
        redis_url(),
        socket_connect_timeout=TIMEOUT_SECONDS,
        socket_timeout=TIMEOUT_SECONDS,
    )


def check_database(session: Session) -> bool:
    """True if PostgreSQL answers a trivial query."""
    try:
        session.execute(text("SELECT 1"))
    except SQLAlchemyError:
        # The response only names the dependency; the log keeps the real cause for whoever debugs it.
        logger.warning("Database health check failed", exc_info=True)
        return False
    return True


def check_redis(client: Redis) -> bool:
    """True if Redis answers PING."""
    try:
        client.ping()
    except RedisError:
        logger.warning("Redis health check failed", exc_info=True)
        return False
    return True


@router.get("/health")
def health(
    response: Response,
    session: Annotated[Session, Depends(get_session)],
    redis: Annotated[Redis, Depends(get_health_redis)],
) -> dict[str, Any]:
    """Report whether the service is ready: 200 if it can do its work, 503 if it cannot.

    On 503, `detail` names the dependency that does not answer.
    """
    # The dependencies are PostgreSQL and Redis. Each check has a short timeout, so one that
    # hangs cannot keep this endpoint (or the container's HEALTHCHECK) waiting.
    dependencies = {"database": check_database(session), "redis": check_redis(redis)}
    failed = [name for name, healthy in dependencies.items() if not healthy]
    body: dict[str, Any] = {
        "status": "unavailable" if failed else "ok",
        "service": SERVICE_NAME,
        "dependencies": {
            name: "ok" if healthy else "unavailable" for name, healthy in dependencies.items()
        },
    }
    if failed:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        body["detail"] = ", ".join(failed)
    return body
