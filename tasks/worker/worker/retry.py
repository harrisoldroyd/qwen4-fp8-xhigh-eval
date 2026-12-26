"""Retry policy and HTTP status classification for outbound calls."""

from __future__ import annotations

import random
from dataclasses import dataclass

RETRYABLE_STATUS = frozenset({409, 429})


def should_retry_status(status_code: int) -> bool:
    """Return True when a downstream HTTP response should be retried."""

    return status_code in RETRYABLE_STATUS or status_code >= 500


@dataclass(frozen=True)
class RetryPolicy:
    max_attempts: int = 3
    base_delay_seconds: float = 0.5
    max_delay_seconds: float = 30.0
    jitter_seconds: float = 0.05

    def should_retry(self, attempt: int) -> bool:
        """Return True when another attempt may be made after ``attempt``."""

        return attempt < self.max_attempts

    def delay_for(self, attempt: int) -> float:
        """Compute backoff delay in seconds before the next attempt."""

        exponent = max(0, attempt - 1)
        delay = min(self.max_delay_seconds, self.base_delay_seconds * (2**exponent))
        if self.jitter_seconds:
            delay += random.uniform(0.0, self.jitter_seconds)
        return delay
