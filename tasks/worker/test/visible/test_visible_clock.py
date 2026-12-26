"""Timestamps returned by the clock helper round-trip through the store format."""

from datetime import datetime

from worker import clock


def test_timestamp_round_trip():
    stamp = clock.timestamp()
    assert isinstance(stamp, str)
    parsed = clock.parse(stamp)
    assert isinstance(parsed, datetime)
    assert clock.timestamp(parsed) == stamp
