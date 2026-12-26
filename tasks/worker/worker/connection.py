"""Outbound transport connection telemetry."""

from __future__ import annotations


class ConnectionMonitor:
    """Records transport reconnect and error telemetry events."""

    def __init__(self):
        self.lines: list[str] = []

    def _connect_transport(self) -> None:
        self.lines.append("connection established")

    def _attach_subscription(self) -> None:
        self.lines.append("connection established")

    def reconnect(self) -> list[str]:
        """Re-establish transport and subscription layers and return telemetry lines."""

        self._connect_transport()
        self._attach_subscription()
        self.lines.append("subscription restored")
        return list(self.lines)

    def record_error(self, detail: str) -> None:
        """Append a transport failure event."""

        self.lines.append(f"transport error: {detail}")
