"""Retry policy and downstream HTTP status classification."""

from worker.retry import RetryPolicy, should_retry_status


def test_retry_policy_allows_a_retry():
    policy = RetryPolicy(
        max_attempts=3,
        base_delay_seconds=0.0,
        max_delay_seconds=0.0,
        jitter_seconds=0.0,
    )
    assert policy.should_retry(1) is True
    assert policy.should_retry(3) is False


def test_retry_delay_is_non_negative():
    policy = RetryPolicy(
        max_attempts=4,
        base_delay_seconds=0.25,
        max_delay_seconds=10.0,
        jitter_seconds=0.0,
    )
    assert policy.delay_for(1) >= 0
    assert policy.delay_for(3) >= 0


def test_retryable_supplier_and_webhook_statuses():
    assert should_retry_status(409) is True
    assert should_retry_status(429) is True
    assert should_retry_status(400) is False
    assert should_retry_status(422) is False
    assert should_retry_status(503) is True
