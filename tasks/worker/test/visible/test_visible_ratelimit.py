"""Rate limiter basic single-tenant behaviour."""

from datetime import datetime, timezone

from worker.ratelimit import RateLimiter


def test_burst_is_consumed_then_blocked():
    limiter = RateLimiter(rate_per_second=0.0, burst=2)
    moment = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)

    assert limiter.allow("t1", moment) is True
    assert limiter.allow("t1", moment) is True
    assert limiter.allow("t1", moment) is False
