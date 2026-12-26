from fastapi import FastAPI

from app.api import delivery_notes, documents, health, invoices, orders
from app.api.errors import register_error_handlers
from app.api.health import SERVICE_NAME
from app.concurrency import ConcurrencyLimitMiddleware
from app.config import max_concurrent_requests, queue_wait_seconds
from app.logging_config import RequestLogMiddleware, configure_logging

configure_logging(SERVICE_NAME)

app = FastAPI(title=SERVICE_NAME, version="0.1.0")

# The limit goes first and the log after it, so the log is the outer one and also writes the
# requests the limit rejects.
app.add_middleware(
    ConcurrencyLimitMiddleware,
    limit=max_concurrent_requests(),
    wait_seconds=queue_wait_seconds(),
)
app.add_middleware(RequestLogMiddleware)
register_error_handlers(app)

app.include_router(health.router)
app.include_router(orders.router)
app.include_router(delivery_notes.router)
app.include_router(invoices.router)
app.include_router(documents.router)
