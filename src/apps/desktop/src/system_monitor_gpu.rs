use std::{collections::HashMap, mem::size_of};
use windows::{
    core::{w, PCWSTR},
    Win32::System::Performance::*,
};

pub(super) struct Sampler {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

// PDH handles are process-wide. The monitor moves its exclusive sampler
// between blocking workers and never polls or closes it concurrently.
unsafe impl Send for Sampler {}

impl Sampler {
    pub(super) fn new() -> Option<Self> {
        Self::open(w!(r"\GPU Engine(*)\Utilization Percentage"))
    }
    fn open(path: PCWSTR) -> Option<Self> {
        let mut sampler = Self {
            query: PDH_HQUERY::default(),
            counter: PDH_HCOUNTER::default(),
        };
        unsafe {
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut sampler.query) != 0
                || PdhAddEnglishCounterW(sampler.query, path, 0, &mut sampler.counter) != 0
            {
                return None;
            }
            // Rate counters need two observations before they can report a value.
            PdhCollectQueryData(sampler.query);
        }
        Some(sampler)
    }

    pub(super) fn sample(&mut self) -> Option<f32> {
        let mut engines = HashMap::<String, f64>::new();
        for (name, usage) in self.values()? {
            if let Some((_, engine)) = name.split_once("_luid_") {
                let engine = engine.split('#').next().unwrap_or(engine);
                *engines.entry(engine.to_owned()).or_default() += usage;
            }
        }
        engines
            .into_values()
            .reduce(f64::max)
            .map(|usage| usage.min(100.0) as f32)
    }

    fn values(&mut self) -> Option<Vec<(String, f64)>> {
        unsafe {
            if PdhCollectQueryData(self.query) != 0 {
                return None;
            }
            let mut bytes = 0;
            let mut count = 0;
            if PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                None,
            ) != PDH_MORE_DATA
            {
                return None;
            }
            let mut buffer = vec![
                PDH_FMT_COUNTERVALUE_ITEM_W::default();
                (bytes as usize)
                    .div_ceil(size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>())
            ];
            if PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                Some(buffer.as_mut_ptr()),
            ) != 0
            {
                return None;
            }

            let mut values = Vec::new();
            for item in buffer.iter().take(count as usize) {
                if item.FmtValue.CStatus > 1 || item.szName.is_null() {
                    continue;
                }
                let Ok(name) = item.szName.to_string() else {
                    continue;
                };
                let usage = item.FmtValue.Anonymous.doubleValue;
                if usage.is_finite() && usage >= 0.0 {
                    values.push((name, usage));
                }
            }
            Some(values)
        }
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        if !self.query.0.is_null() {
            unsafe { PdhCloseQuery(self.query) };
        }
    }
}

pub(crate) fn process_memory() -> HashMap<u32, u64> {
    static QUERY: std::sync::Mutex<Option<Sampler>> = std::sync::Mutex::new(None);
    let Ok(mut query) = QUERY.lock() else {
        return HashMap::new();
    };
    if query.is_none() {
        *query = Sampler::open(w!(r"\GPU Process Memory(*)\Dedicated Usage"));
    }
    let Some(values) = query.as_mut().and_then(Sampler::values) else {
        *query = None;
        return HashMap::new();
    };
    by_pid(values)
}
fn by_pid(values: Vec<(String, f64)>) -> HashMap<u32, u64> {
    let mut usage = HashMap::<u32, u64>::new();
    for (name, bytes) in values {
        let Some(pid) = name
            .strip_prefix("pid_")
            .and_then(|v| v.split_once("_luid_"))
            .and_then(|(p, _)| p.parse().ok())
        else {
            continue;
        };
        let total = usage.entry(pid).or_default();
        *total = total.saturating_add(bytes as u64);
    }
    usage
}
#[cfg(test)]
mod tests {
    #[test]
    fn unrelated_processes_do_not_inflate_engine_usage() {
        let usage = super::by_pid(vec![
            ("pid_12_luid_a_phys_0".into(), 10.),
            ("pid_12_luid_b_phys_0".into(), 2.),
            ("pid_123_luid_a_phys_0".into(), 999.),
            ("_Total".into(), 1011.),
        ]);
        assert_eq!(usage.get(&12), Some(&12));
        assert_eq!(usage.len(), 2);
    }
}
