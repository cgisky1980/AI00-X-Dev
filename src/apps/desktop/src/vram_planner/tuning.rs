//! Passive comparisons across normal loads. No prompt capture or replay.
use super::{history, now, smooth, update, Plan};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

const MIN: u32 = 4;
const BACKOFF: u64 = 24 * 3600;
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Plain,
    Mtp,
    Kvmem,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Trial {
    count: u32,
    prefill_us: u64,
    decode_us: u64,
    memory_mb: u64,
    last: u64,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Comparisons {
    // Each bucket contains baseline, MTP and KVMem samples, respectively.
    groups: BTreeMap<String, [Trial; 3]>,
    blocked: [u64; 3],
    misses: [u32; 3],
}
impl Trial {
    fn score(&self) -> u64 {
        // Equivalent latency for prefill plus 64 generated tokens.
        self.prefill_us
            .saturating_add(self.decode_us.saturating_mul(64))
    }
    fn wins(&self, base: &Self) -> bool {
        let faster = self.score() as f64 <= base.score() as f64 * 0.93;
        let smaller = self.memory_mb > 0
            && base.memory_mb > 0
            && self.memory_mb as f64 <= base.memory_mb as f64 * 0.85;
        faster || (smaller && self.score() as f64 <= base.score() as f64 * 1.03)
    }
}
impl Comparisons {
    fn choose(&self, mtp: bool, kv: bool, budget: u64, time: u64) -> (Mode, bool) {
        let Some((group, rows)) = self
            .groups
            .iter()
            .max_by_key(|(_, r)| r.iter().map(|v| v.last).max())
        else {
            return (Mode::Plain, false);
        };
        let base = &rows[0];
        let mut best = Mode::Plain;
        if base.count < MIN || time.saturating_sub(base.last) > 7 * BACKOFF {
            return (best, false);
        }
        for (mode, allowed) in [
            (Mode::Mtp, mtp),
            (Mode::Kvmem, kv && group.starts_with("long-")),
        ] {
            let i = mode as usize;
            let trial = &rows[i];
            if !allowed || self.blocked[i] > time || trial.memory_mb > budget {
                continue;
            }
            if trial.count < MIN || time.saturating_sub(trial.last) > 7 * BACKOFF {
                return (mode, true);
            }
            if trial.wins(base)
                && (best == Mode::Plain || trial.score() < rows[best as usize].score())
            {
                best = mode
            }
        }
        (best, false)
    }
    fn record(&mut self, mode: Mode, r: &Value, memory: u64, time: u64) {
        if !matches!(r["finish"].as_str(), Some("stop" | "length" | "tool_calls")) {
            return;
        }
        let prompt = r["prompt_tokens"].as_u64().unwrap_or_default();
        let tokens = r["completion_tokens"].as_u64().unwrap_or_default();
        let cached = r["cached_tokens"].as_u64().unwrap_or_default();
        let (Some(prefill), Some(decode)) = (r["prefill_ms"].as_f64(), r["decode_ms"].as_f64())
        else {
            return;
        };
        if prompt == 0
            || tokens < 16
            || cached > prompt
            || !(0.0..600000.0).contains(&prefill)
            || decode <= 0.0
            || decode > 600000.0
        {
            return;
        }
        let long = prompt > 32768;
        if mode == Mode::Kvmem && !long {
            return;
        }
        let key = format!(
            "{}-{}-{}-{}",
            if long { "long" } else { "short" },
            prompt.ilog2(),
            tokens.ilog2(),
            cached.saturating_mul(4) / prompt
        );
        if !self.groups.contains_key(&key) && self.groups.len() >= 64 {
            if let Some(old) = self
                .groups
                .iter()
                .min_by_key(|(_, rows)| rows.iter().map(|r| r.last).max())
                .map(|(k, _)| k.clone())
            {
                self.groups.remove(&old);
            }
        }
        let rows = self.groups.entry(key).or_default();
        let i = mode as usize;
        let row = &mut rows[i];
        if time.saturating_sub(row.last) > 7 * BACKOFF {
            *row = Trial::default();
        }
        row.count = row.count.saturating_add(1);
        row.last = time;
        row.prefill_us = smooth(row.prefill_us, (prefill * 1000.) as u64);
        row.decode_us = smooth(row.decode_us, (decode * 1000. / tokens as f64) as u64);
        row.memory_mb = smooth(row.memory_mb, memory);
        if i != 0
            && rows[0].count >= MIN
            && rows[i].count >= 2
            && rows[i].score() > rows[0].score().saturating_mul(2)
        {
            self.blocked[i] = time + BACKOFF;
        }
    }
}

impl Plan {
    pub(super) fn tune(&mut self, key: String, mtp: bool, kv: bool) {
        self.comparison = Some(key.clone());
        let Some(data) = history(&key).comparisons else {
            return;
        };
        (self.mode, self.testing) = data.choose(mtp, kv, self.budget_mb, now());
        if self.mode != Mode::Plain {
            self.profile.push_str(match self.mode {
                Mode::Mtp => "-mtp",
                _ => "-kvmem",
            });
        }
    }
    pub fn block_trial(&self) {
        if self.mode == Mode::Plain {
            return;
        }
        if let Some(key) = &self.comparison {
            update(key, |s| {
                s.comparisons.get_or_insert_with(Default::default).blocked[self.mode as usize] =
                    now() + BACKOFF
            });
        }
    }
}

#[derive(Default)]
pub struct Cursor {
    requests: u64,
    drafts: u64,
    kv: u64,
    fallbacks: u64,
}
impl Cursor {
    pub fn observe(&mut self, stats: &Value, plan: &Plan, meter: &super::Meter) {
        let Some(n) = stats["requests"].as_u64() else {
            return;
        };
        let count = n.saturating_sub(self.requests);
        if count == 0 {
            return;
        }
        let drafts = stats["drafts"]
            .get(0)
            .and_then(Value::as_u64)
            .unwrap_or_default();
        let kv = stats["kvmem"]["requests"].as_u64().unwrap_or_default();
        let fallbacks = stats["kvmem"]["fallbacks"].as_u64().unwrap_or_default();
        let active = match plan.mode {
            Mode::Plain => drafts == 0 && kv == 0,
            Mode::Mtp => stats["draft_kind"] == "MTP" && drafts > self.drafts,
            Mode::Kvmem => kv > self.kv && fallbacks == self.fallbacks,
        };
        *self = Self {
            requests: n,
            drafts,
            kv,
            fallbacks,
        };
        let Some(recent) = stats["recent"].as_array() else {
            return;
        };
        let new = &recent[recent.len().saturating_sub(count as usize)..];

        for r in new {
            meter.request(
                (r["prefill_ms"].as_f64().unwrap_or_default()
                    + r["decode_ms"].as_f64().unwrap_or_default()) as u64,
                r["completion_tokens"].as_u64().unwrap_or_default(),
            );
        }
        let Some(key) = &plan.comparison else { return };
        if !matches!(stats["backend"].as_str(), Some("cuda" | "vulkan")) {
            return;
        }
        // A counter snapshot cannot attribute memory to earlier requests in a batch.
        let memory = if count == 1 && stats["busy"] == 0 {
            meter.current_mb()
        } else {
            0
        };
        // Draft counters are cumulative. A mixed batch cannot establish per-request activation.
        if plan.mode != Mode::Plain && (count != 1 || stats["busy"] != 0) {
            return;
        }
        if plan.mode != Mode::Plain && new.iter().any(|r| r["finish"] == "error") {
            plan.block_trial();
            return;
        }
        update(key, |s| {
            let data = s.comparisons.get_or_insert_with(Default::default);
            let i = plan.mode as usize;
            if !active {
                if plan.mode != Mode::Plain
                    && (plan.mode != Mode::Kvmem
                        || stats["kvmem"].is_null()
                        || new
                            .iter()
                            .any(|r| r["prompt_tokens"].as_u64().unwrap_or_default() > 32768))
                {
                    data.misses[i] = data.misses[i].saturating_add(1);
                    if data.misses[i] >= 3 {
                        data.blocked[i] = now() + BACKOFF;
                        data.misses[i] = 0;
                    }
                }
                return;
            }
            data.misses[i] = 0;
            for r in new {
                data.record(plan.mode, r, memory, now());
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn batch(data: &mut Comparisons, mode: Mode, prompt: u64, decode: u64, memory: u64, time: u64) {
        let r = serde_json::json!({"prompt_tokens":prompt,"completion_tokens":64,"cached_tokens":0,"finish":"stop","prefill_ms":100,"decode_ms":decode});
        for _ in 0..MIN {
            data.record(mode, &r, memory, time);
        }
    }
    #[test]
    fn baseline_then_supported_mode_then_verified_winner() {
        let mut d = Comparisons::default();
        assert_eq!(d.choose(true, true, 8000, 1), (Mode::Plain, false));
        batch(&mut d, Mode::Plain, 256, 900, 4000, 1);
        assert_eq!(d.choose(false, true, 8000, 2), (Mode::Plain, false));
        assert_eq!(d.choose(true, true, 8000, 2), (Mode::Mtp, true));
        batch(&mut d, Mode::Mtp, 256, 650, 4500, 2);
        assert_eq!(d.choose(true, true, 8000, 3), (Mode::Mtp, false));
        assert_eq!(d.choose(true, true, 4100, 3), (Mode::Plain, false));
        assert_eq!(
            d.choose(true, true, 8000, 8 * BACKOFF),
            (Mode::Plain, false)
        );
    }
    #[test]
    fn preferences_survive_storage_without_request_content() {
        let mut d = Comparisons::default();
        batch(&mut d, Mode::Plain, 512, 900, 0, 1);
        batch(&mut d, Mode::Mtp, 512, 600, 0, 2);
        let bytes = serde_json::to_vec(&d).unwrap();
        let restored: Comparisons = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(restored.choose(true, false, 8000, 3), (Mode::Mtp, false));
        assert!(!String::from_utf8(bytes).unwrap().contains("prompt_tokens"));
    }
    #[test]
    fn long_context_memory_saving_and_backoff() {
        let mut d = Comparisons::default();
        batch(&mut d, Mode::Plain, 40000, 900, 6000, 1);
        assert_eq!(d.choose(false, true, 8000, 2), (Mode::Kvmem, true));
        batch(&mut d, Mode::Kvmem, 40000, 910, 4000, 2);
        assert_eq!(d.choose(false, true, 8000, 3), (Mode::Kvmem, false));
        batch(&mut d, Mode::Kvmem, 40000, 5000, 4000, 4);
        assert!(d.blocked[2] > 4);
        assert_eq!(d.choose(false, true, 8000, 5), (Mode::Plain, false));
    }
    #[test]
    fn reject_unmatched_buckets_errors_and_marginal_wins() {
        let mut d = Comparisons::default();
        batch(&mut d, Mode::Plain, 512, 900, 4000, 1);
        batch(&mut d, Mode::Mtp, 512, 890, 4000, 2);
        assert_eq!(d.choose(true, true, 8000, 3), (Mode::Plain, false));
        batch(&mut d, Mode::Mtp, 4096, 100, 3000, 4);
        assert_eq!(d.choose(true, true, 8000, 5), (Mode::Plain, false));
        d.record(Mode::Plain, &serde_json::json!({"finish":"error"}), 0, 6);
        assert_eq!(d.groups.len(), 2);
    }
}
