"""Domain exceptions for the fulfilment worker."""


class WorkerError(Exception):
    """Base exception for domain failures."""


class FeedError(WorkerError):
    """Raised when a supplier feed is malformed or contains invalid data."""


class UnknownSku(WorkerError):
    """Raised when an order references a SKU absent from inventory."""

    def __init__(self, sku: str):
        self.sku = sku
        super().__init__(f"unknown sku: {sku}")


class InsufficientStock(WorkerError):
    """Raised when requested units exceed available inventory."""

    def __init__(self, sku: str, requested: int, available: int):
        self.sku = sku
        self.requested = requested
        self.available = available
        super().__init__(
            f"insufficient stock for {sku}: requested {requested}, available {available}"
        )


class InvalidQuantity(WorkerError):
    """Raised when an allocation quantity is not strictly positive."""

    def __init__(self, quantity: int):
        self.quantity = quantity
        super().__init__(f"quantity must be positive, got {quantity}")


class UnknownMessageKind(WorkerError):
    """Raised when the queue delivers an unsupported message kind."""

    def __init__(self, kind: str):
        self.kind = kind
        super().__init__(f"unknown message kind: {kind}")


class LeaseError(WorkerError):
    """Raised when a background job cannot acquire or commit under its lease."""


class CircuitOpenError(WorkerError):
    """Raised when an outbound webhook endpoint circuit breaker is open."""

    def __init__(self, endpoint: str):
        self.endpoint = endpoint
        super().__init__(f"circuit open for endpoint: {endpoint}")


class CollectorError(WorkerError):
    """Raised when an upstream collector fails to fetch or decode a feed."""


class NormalizationError(WorkerError):
    """Raised when an inbound supplier record fails schema normalization."""


class RoutingError(WorkerError):
    """Raised when no eligible warehouse or carrier matches an order line."""


class AlertError(WorkerError):
    """Raised when alert rule configuration or evaluation is invalid."""
