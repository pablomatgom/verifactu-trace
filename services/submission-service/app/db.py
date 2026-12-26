"""Database access: the declarative base, the engine and the per-request session."""

from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, MetaData, create_engine
from sqlalchemy.orm import DeclarativeBase, Session

from app.config import database_schema, database_url

# Seconds to wait for PostgreSQL to accept a connection.
CONNECT_TIMEOUT_SECONDS = 3

# The pool: up to POOL_SIZE + MAX_OVERFLOW connections at once. A request that finds none
# free waits POOL_TIMEOUT_SECONDS and fails. app/concurrency.py keeps the requests below
# this number, so in practice nobody waits.
POOL_SIZE = 5
MAX_OVERFLOW = 10
POOL_TIMEOUT_SECONDS = 5

# PostgreSQL closes a connection whose transaction stays open and idle for this long. It is
# a safety net: if a request ever leaves its connection behind, the pool gets it back.
IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000


class Base(DeclarativeBase):
    """Parent class of every model (`class Document(Base): ...`).

    SQLAlchemy records each model's table in `Base.metadata`. Alembic reads that list
    (see migrations/env.py) to autogenerate migrations.
    """

    # Every table of this service lives in its own PostgreSQL schema. Setting it here means
    # the models do not have to repeat it, and none can end up in the wrong schema.
    metadata = MetaData(schema=database_schema())


@lru_cache
def get_engine() -> Engine:
    """Return the engine of the application: the URL plus a pool of open connections.

    lru_cache makes this run once, so the whole process shares a single engine and a single
    pool (a new engine per request would open a new connection every time). It also means the
    engine is created on first use, not on import, so importing this module does not need
    DATABASE_URL.
    """
    # pool_pre_ping checks that a pooled connection is still alive before handing it out,
    # and replaces it if it is not (for instance, after PostgreSQL restarted). connect_timeout
    # gives up on a PostgreSQL that does not answer, so /health reports it instead of hanging.
    return create_engine(
        database_url(),
        pool_pre_ping=True,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        pool_timeout=POOL_TIMEOUT_SECONDS,
        connect_args={
            "connect_timeout": CONNECT_TIMEOUT_SECONDS,
            "options": f"-c idle_in_transaction_session_timeout={IDLE_IN_TRANSACTION_TIMEOUT_MS}",
        },
    )


def get_session() -> Iterator[Session]:
    """FastAPI dependency: one session per request.

    The endpoint declares `session: Session = Depends(get_session)`. FastAPI runs this
    function up to the `yield` and hands the session over; when the response is done, it
    resumes here, the `with` closes the session and the connection goes back to the pool.

    It does not commit. Whoever completes a use case (the service layer) must call
    `session.commit()`, or the changes are discarded when the session closes.
    The tests replace this dependency with a session that rolls back (see tests/conftest.py).
    """
    with Session(get_engine()) as session:
        yield session
