use std::time::{SystemTime, UNIX_EPOCH};

/// A small token bucket used to pace calls to the API.
#[derive(Clone, Debug)]
pub struct RateLimiter {
    rate_per_sec: u64,
    capacity: u64,
    tokens: u64,
    last_refill_ms: Option<u64>,
    remainder_millis_tokens: u128,
}

impl RateLimiter {
    pub fn new(rate_per_sec: u64, capacity: u64) -> Self {
        let capacity = capacity.max(1);
        Self {
            rate_per_sec: rate_per_sec.max(1),
            capacity,
            tokens: capacity,
            last_refill_ms: None,
            remainder_millis_tokens: 0,
        }
    }

    pub fn try_acquire(&mut self) -> bool {
        self.try_acquire_at(now_millis())
    }

    pub fn try_acquire_at(&mut self, now_ms: u64) -> bool {
        match self.last_refill_ms {
            None => {
                self.last_refill_ms = Some(now_ms);
            }
            Some(previous) if now_ms < previous => {
                self.last_refill_ms = Some(now_ms);
                self.remainder_millis_tokens = 0;
            }
            Some(previous) => {
                let elapsed = (now_ms - previous) as u128;
                let credit = elapsed
                    .saturating_mul(self.rate_per_sec as u128)
                    .saturating_add(self.remainder_millis_tokens);
                let whole = (credit / 1_000).min(self.capacity as u128) as u64;
                let next_tokens = self.tokens.saturating_add(whole).min(self.capacity);
                self.tokens = next_tokens;
                self.remainder_millis_tokens = if next_tokens >= self.capacity {
                    0
                } else {
                    credit % 1_000
                };
                self.last_refill_ms = Some(now_ms);
            }
        }

        if self.tokens >= 1 {
            self.tokens -= 1;
            true
        } else {
            false
        }
    }

    pub fn capacity(&self) -> u64 {
        self.capacity
    }

    pub fn rate_per_sec(&self) -> u64 {
        self.rate_per_sec
    }
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}
