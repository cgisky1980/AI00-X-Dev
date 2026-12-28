use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Require 30 seconds of uninterrupted low free VRAM before eviction.
pub(crate) fn sample(slot: &Mutex<Option<Instant>>, ratio: f64, now: Instant) -> u8 {
    let Ok(mut since) = slot.lock() else {
        return 0;
    };
    if !ratio.is_finite() || ratio >= 0.15 {
        *since = None;
        return 0;
    }
    if now.duration_since(*since.get_or_insert(now)) >= Duration::from_secs(30) {
        *since = None;
        return 2;
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sustained_pressure_triggers_once_then_rearms() {
        let slot = Mutex::new(None);
        let start = Instant::now();
        for (seconds, tier) in [(0, 0), (29, 0), (30, 2), (31, 0), (61, 2)] {
            assert_eq!(
                sample(&slot, 0.149, start + Duration::from_secs(seconds)),
                tier
            );
        }
    }

    #[test]
    fn recovery_or_invalid_sample_resets_timer() {
        for ratio in [0.15, 0.4, f64::NAN] {
            let slot = Mutex::new(None);
            let start = Instant::now();
            assert_eq!(sample(&slot, 0.1, start), 0);
            assert_eq!(sample(&slot, ratio, start + Duration::from_secs(29)), 0);
            assert_eq!(sample(&slot, 0.1, start + Duration::from_secs(30)), 0);
        }
    }
}
