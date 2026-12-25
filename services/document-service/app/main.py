from fastapi import FastAPI

from app.api import delivery_notes, documents, health, invoices, orders
from app.api.errors import register_error_handlers
from app.api.health import SERVICE_NAME
from app.logging_config import RequestLogMiddleware, configure_logging

configure_logging(SERVICE_NAME)

app = FastAPI(title=SERVICE_NAME, version="0.1.0")

app.add_middleware(RequestLogMiddleware)
register_error_handlers(app)

app.include_router(health.router)
app.include_router(orders.router)
app.include_router(delivery_notes.router)
app.include_router(invoices.router)
app.include_router(documents.router)
