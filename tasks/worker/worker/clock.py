"""Wall-clock and ISO-8601 timestamp helpers."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone


def now() -> datetime:
    """Return the current wall-clock time."""

    return datetime.now()


def from_epoch(epoch_seconds: float) -> datetime:
    """Convert a POSIX timestamp to a UTC datetime."""

    return datetime.fromtimestamp(epoch_seconds, tz=timezone.utc)


def parse(value: str) -> datetime:
    """Parse an ISO-8601 timestamp string."""

    return datetime.fromisoformat(value)


def timestamp(moment: datetime | None = None) -> str:
    """Serialise a datetime (or current time) as an ISO-8601 string."""

    if moment is None:
        moment = now()
    return moment.isoformat(timespec="microseconds")


def seconds_later(moment: datetime, seconds: float) -> str:
    """Serialise ``moment`` shifted forward by ``seconds``."""

    return timestamp(moment + timedelta(seconds=seconds))
