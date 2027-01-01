//! Global keyboard / mouse input counters (Echo-style 键鼠统计).
//!
//! Platform-agnostic aggregation lives here: an [`InputShared`] is updated by
//! the platform capture thread (`windows.rs`, Raw Input) and drained by the
//! usage-stats collector every flush tick. Only counts are kept:
//!   - per local minute: total keys, left/right/middle clicks, wheel notches,
//!     cursor travel (96-DPI logical pixels)
//!   - per local hour: count per virtual-key code
//!
//! No text, no key order, no window titles are recorded.

use std::sync::{Arc, Mutex};

use chrono::{DateTime, Local, Timelike, Utc};

#[cfg(target_os = "windows")]
mod windows;

/// Per-minute input counters (already closed bucket, ready to persist).
#[derive(Debug, Clone)]
pub struct MinuteBucket {
    /// UTC timestamp of the local minute start (RFC3339 when stored).
    pub minute_at: DateTime<Utc>,
    pub keys: i64,
    pub clicks_left: i64,
    pub clicks_right: i64,
    pub clicks_middle: i64,
    pub wheel: i64,
    pub mouse_px: f64,
}

/// Per-hour virtual-key counts (already closed bucket, ready to persist).
#[derive(Debug, Clone)]
pub struct KeyHourBucket {
    /// UTC timestamp of the local hour start.
    pub hour_at: DateTime<Utc>,
    /// `(normalized virtual key code, count)` pairs.
    pub counts: Vec<(u16, i64)>,
}

/// Result of draining the shared counters.
#[derive(Debug, Default)]
pub struct InputFlush {
    pub minutes: Vec<MinuteBucket>,
    pub key_hours: Vec<KeyHourBucket>,
}

impl InputFlush {
    pub fn is_empty(&self) -> bool {
        self.minutes.is_empty() && self.key_hours.is_empty()
    }
}

/// Normalize left/right modifier VK codes to their generic code so the
/// keyboard heatmap counts both sides on the same keycap.
pub fn normalize_vk(vk: u16) -> Option<u16> {
    match vk {
        0 | 0xFF => None,
        // Shift / Ctrl / Alt left+right → generic
        0xA0 | 0xA1 => Some(0x10),
        0xA2 | 0xA3 => Some(0x11),
        0xA4 | 0xA5 => Some(0x12),
        // Right Windows key → left Windows key
        0x5C => Some(0x5B),
        other => Some(other),
    }
}

/// Left-click / right-click / middle-click button marker.
#[derive(Debug, Clone, Copy)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

#[derive(Default)]
struct InputState {
    pending_minutes: Vec<MinuteBucket>,
    pending_key_hours: Vec<KeyHourBucket>,
    current_minute: Option<MinuteBucket>,
    current_key_hour: Option<KeyHourBucket>,
}

/// Shared counter state mutated by the capture thread and drained by the
/// collector. Uses a std Mutex (held only for a few arithmetic ops).
#[derive(Default)]
pub struct InputShared {
    state: Mutex<InputState>,
}

fn local_minute_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let local = now.with_timezone(&Local);
    local
        .with_second(0)
        .and_then(|d| d.with_nanosecond(0))
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or(now)
}

fn local_hour_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let local = now.with_timezone(&Local);
    local
        .with_minute(0)
        .and_then(|d| d.with_second(0))
        .and_then(|d| d.with_nanosecond(0))
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or(now)
}

fn new_minute_bucket(minute_at: DateTime<Utc>) -> MinuteBucket {
    MinuteBucket {
        minute_at,
        keys: 0,
        clicks_left: 0,
        clicks_right: 0,
        clicks_middle: 0,
        wheel: 0,
        mouse_px: 0.0,
    }
}

fn minute_has_data(bucket: &MinuteBucket) -> bool {
    bucket.keys > 0
        || bucket.clicks_left > 0
        || bucket.clicks_right > 0
        || bucket.clicks_middle > 0
        || bucket.wheel > 0
        || bucket.mouse_px > 0.0
}

impl InputShared {
    fn lock_state(&self) -> std::sync::MutexGuard<'_, InputState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn ensure_buckets(state: &mut InputState, now: DateTime<Utc>) {
        let minute_key = local_minute_start(now);
        let minute_stale = state
            .current_minute
            .as_ref()
            .is_none_or(|b| b.minute_at != minute_key);
        if minute_stale {
            if let Some(prev) = state.current_minute.take() {
                if minute_has_data(&prev) {
                    state.pending_minutes.push(prev);
                }
            }
            state.current_minute = Some(new_minute_bucket(minute_key));
        }

        let hour_key = local_hour_start(now);
        let hour_stale = state
            .current_key_hour
            .as_ref()
            .is_none_or(|b| b.hour_at != hour_key);
        if hour_stale {
            if let Some(prev) = state.current_key_hour.take() {
                if !prev.counts.is_empty() {
                    state.pending_key_hours.push(prev);
                }
            }
            state.current_key_hour = Some(KeyHourBucket {
                hour_at: hour_key,
                counts: Vec::new(),
            });
        }
    }

    /// Record a key-down event (auto-repeat filtered by the caller).
    pub fn record_key(&self, vk: u16) {
        let Some(vk) = normalize_vk(vk) else {
            return;
        };
        let now = Utc::now();
        let mut state = self.lock_state();
        Self::ensure_buckets(&mut state, now);
        if let Some(bucket) = state.current_minute.as_mut() {
            bucket.keys += 1;
        }
        if let Some(hour) = state.current_key_hour.as_mut() {
            if let Some(entry) = hour.counts.iter_mut().find(|(k, _)| *k == vk) {
                entry.1 += 1;
            } else {
                hour.counts.push((vk, 1));
            }
        }
    }

    pub fn record_click(&self, button: MouseButton) {
        let now = Utc::now();
        let mut state = self.lock_state();
        Self::ensure_buckets(&mut state, now);
        if let Some(bucket) = state.current_minute.as_mut() {
            match button {
                MouseButton::Left => bucket.clicks_left += 1,
                MouseButton::Right => bucket.clicks_right += 1,
                MouseButton::Middle => bucket.clicks_middle += 1,
            }
        }
    }

    /// Record wheel notches (magnitude, positive or negative both count).
    pub fn record_wheel(&self, notches: i64) {
        if notches == 0 {
            return;
        }
        let now = Utc::now();
        let mut state = self.lock_state();
        Self::ensure_buckets(&mut state, now);
        if let Some(bucket) = state.current_minute.as_mut() {
            bucket.wheel += notches.abs();
        }
    }

    /// Record cursor travel in 96-DPI logical pixels.
    pub fn record_mouse_move(&self, logical_px: f64) {
        if !(logical_px > 0.0) || !logical_px.is_finite() {
            return;
        }
        let now = Utc::now();
        let mut state = self.lock_state();
        Self::ensure_buckets(&mut state, now);
        if let Some(bucket) = state.current_minute.as_mut() {
            bucket.mouse_px += logical_px;
        }
    }

    /// Close the current buckets and take everything accumulated so far.
    pub fn drain(&self) -> InputFlush {
        let mut state = self.lock_state();
        if let Some(current) = state.current_minute.take() {
            if minute_has_data(&current) {
                state.pending_minutes.push(current);
            }
        }
        if let Some(current) = state.current_key_hour.take() {
            if !current.counts.is_empty() {
                state.pending_key_hours.push(current);
            }
        }
        InputFlush {
            minutes: std::mem::take(&mut state.pending_minutes),
            key_hours: std::mem::take(&mut state.pending_key_hours),
        }
    }
}

/// Handle to the running input capture. Dropping it does not stop the
/// platform thread (input capture lives for the whole process lifetime).
#[derive(Clone)]
pub struct InputRecorder {
    shared: Arc<InputShared>,
}

impl InputRecorder {
    /// Start global input capture (Raw Input on Windows; no-op elsewhere).
    pub fn start() -> Self {
        let shared = Arc::new(InputShared::default());

        #[cfg(target_os = "windows")]
        {
            let sink_shared = shared.clone();
            let spawn = std::thread::Builder::new()
                .name("usage-stats-input".to_string())
                .spawn(move || {
                    if let Err(e) = windows::run_raw_input_loop(sink_shared) {
                        log::warn!("usage_stats: input capture stopped: {}", e);
                    }
                });
            if let Err(e) = spawn {
                log::warn!("usage_stats: failed to spawn input capture thread: {}", e);
            }
        }

        Self { shared }
    }

    /// Drain completed buckets (call from the collector flush tick / shutdown).
    pub fn drain(&self) -> InputFlush {
        self.shared.drain()
    }
}
