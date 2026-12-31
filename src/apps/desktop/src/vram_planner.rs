//! Admission control for independent engine processes. Never store user inputs.
use crate::{gguf_context as ctx, gguf_meta::LlmMeta, vram_monitor::GpuMemoryInfo};
use ai00_x_core::service::config::GgufLoadOptions;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    time::Instant,
};

pub const MIB: u64 = 1024 * 1024;
// Legacy estimates only until this device has observations.
pub const ASR: u64 = 1500 * MIB;
pub const TTS: u64 = 3000 * MIB;
pub static VOICE_LOAD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn stamp(path: &std::path::Path) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::hash::DefaultHasher::new();
    path.hash(&mut h);
    if let Ok(md) = path.metadata() {
        md.len().hash(&mut h);
        md.modified().ok().hash(&mut h);
    }
    h.finish()
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn smooth(old: u64, new: u64) -> u64 {
    if old == 0 {
        return new;
    }
    if new == 0 {
        return old;
    }
    old.saturating_mul(3).saturating_add(new) / 4
}
pub const ROUTER: u64 = 256 * MIB;
pub static LOAD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static ASR_GPU: AtomicBool = AtomicBool::new(false);
static TTS_GPU: AtomicBool = AtomicBool::new(false);

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default)]
struct Sample {
    updated: u64,
    profile: String,
    retry_after: u64,
    unit_us: u64,
    peak_mb: u64,
    expert_mb: u64,
    loads: u32,
    ready_mb: u64,
    load_ms: u64,
    calls: u32,
    last_ms: u64,
    last_units: u64,
    reclaimed_mb: u64,
}
fn file() -> PathBuf {
    ai00_x_core::infrastructure::app_paths::path_manager::get_path_manager_arc()
        .user_data_dir()
        .join("inference-costs-v1.json")
}
static HISTORY: LazyLock<Mutex<BTreeMap<String, Sample>>> = LazyLock::new(|| {
    let records = std::fs::read(file())
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    Mutex::new(records)
});
fn update(key: &str, f: impl FnOnce(&mut Sample)) {
    let Ok(mut records) = HISTORY.lock() else {
        return;
    };
    let record = records.entry(key.to_owned()).or_default();
    record.updated = now();
    f(record);
    if records.len() > 512 {
        if let Some(old) = records
            .iter()
            .min_by_key(|(_, s)| s.updated)
            .map(|(k, _)| k.clone())
        {
            records.remove(&old);
        }
    }
    drop(records);
    static WRITER: LazyLock<std::sync::mpsc::SyncSender<()>> = LazyLock::new(|| {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                std::thread::sleep(std::time::Duration::from_millis(250));
                let snapshot = HISTORY.lock().ok().map(|r| r.clone());
                if let Some(records) = snapshot {
                    persist(records);
                }
            }
        });
        tx
    });
    let _ = WRITER.try_send(());
}
fn persist(records: BTreeMap<String, Sample>) {
    let path = file();
    if let Some(dir) = path.parent() {
        if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(dir) {
            if serde_json::to_writer(&mut tmp, &records).is_ok() {
                let _ = tmp.persist(path);
            }
        }
    }
}
fn history(key: &str) -> Sample {
    HISTORY
        .lock()
        .ok()
        .and_then(|r| r.get(key).cloned())
        .unwrap_or_default()
}
impl Sample {
    fn footprint(&self, fallback: u64) -> u64 {
        let measured = match (self.ready_mb, self.reclaimed_mb) {
            (a, 0) => a,
            (0, b) => b,
            (a, b) => smooth(a, b),
        };
        let measured = measured.max(self.peak_mb);
        if measured == 0 || measured > 1024 * 1024 {
            fallback
        } else {
            measured * MIB
        }
    }
}
fn voice_key(hw: &str, id: &str) -> String {
    history(&format!("{hw}/{id}")).profile
}
fn voice_cost(hw: &str, id: &str) -> Sample {
    history(&format!("{hw}/{}/gpu", voice_key(hw, id)))
}
fn gpu_flag(id: &str) -> &'static AtomicBool {
    if id == "asr" {
        &ASR_GPU
    } else {
        &TTS_GPU
    }
}
static ACTIVE: LazyLock<Mutex<BTreeMap<String, String>>> = LazyLock::new(Default::default);
pub fn cost(id: &str, fallback: u64) -> (u64, u64) {
    let key = ACTIVE
        .lock()
        .ok()
        .and_then(|a| a.get(id).cloned())
        .unwrap_or_default();
    let sample = history(&key);
    (sample.footprint(fallback), sample.load_ms)
}
pub fn on_gpu(id: &str) -> bool {
    gpu_flag(id).load(Ordering::SeqCst)
}

#[derive(Clone)]
pub struct Snapshot {
    pub mem: Option<GpuMemoryInfo>,
    hardware: String,
    asr: u64,
    tts: u64,
    headroom: u64,
}
impl Snapshot {
    pub fn read() -> Self {
        let devices = crate::vram_monitor::enumerate_gpus();
        let gpu = crate::vram_monitor::primary(&devices);
        let mem = gpu.as_ref().and_then(|g| g.memory);
        let hardware = format!(
            "{}-{}-{}-{}-{}",
            gpu.map_or(0, |g| g.index),
            gpu.map(|g| g.name.as_str()).unwrap_or_default(),
            mem.map_or(0, |m| m.total_bytes),
            std::thread::available_parallelism().map_or(1, usize::from),
            crate::llama_server_manager::find_engine_exe()
                .as_deref()
                .map_or(0, stamp)
        );
        let asr = voice_cost(&hardware, "asr").footprint(ASR);
        let tts = voice_cost(&hardware, "tts").footprint(TTS);
        let headroom = crate::vram_manager::system_reserve()
            .max(mem.map_or(0, |m| (m.total_bytes / 16).clamp(1024 * MIB, 2048 * MIB)));
        Self {
            mem,
            hardware,
            asr,
            tts,
            headroom,
        }
    }
    pub fn budget(&self) -> u64 {
        let Some(m) = self.mem else { return 0 };
        let pending = pending_voice(self.asr, self.tts, on_gpu("asr"), on_gpu("tts"));
        m.free_bytes
            .saturating_sub(self.headroom + pending + ROUTER)
            .min(
                (m.total_bytes * ctx::AUTO_BUDGET_PERCENT / 100)
                    .saturating_sub(self.asr + self.tts + ROUTER),
            )
    }
    fn asr_fits(&self, tts_resident: bool) -> bool {
        let reserve = if tts_resident { 0 } else { self.tts };
        self.mem.is_some_and(|m| {
            m.free_bytes.saturating_sub(self.headroom) >= self.asr.saturating_add(reserve)
        })
    }
    pub fn begin(&self, id: &str, gpu: bool) -> Meter {
        Meter {
            epoch: CHANGES.lock().map_or(0, |s| s.0),
            key: format!("{}/{id}/{}", self.hardware, if gpu { "gpu" } else { "cpu" }),
            gpu,
            start: Instant::now(),
            free: self.mem.map(|m| m.free_bytes),
        }
    }
}

// A card delta is ambiguous when two managed engines change residency together.
static CHANGES: Mutex<(u64, usize)> = Mutex::new((0, 0));
pub struct Change(u64);
impl Change {
    pub fn start() -> Self {
        let mut state = CHANGES.lock().unwrap_or_else(|e| e.into_inner());
        state.0 = state.0.wrapping_add(1);
        state.1 += 1;
        Self(if state.1 == 1 { state.0 } else { 0 })
    }
    pub fn isolated(&self) -> bool {
        self.0 != 0 && CHANGES.lock().is_ok_and(|s| s.0 == self.0)
    }
}
impl Drop for Change {
    fn drop(&mut self) {
        if let Ok(mut state) = CHANGES.lock() {
            state.1 = state.1.saturating_sub(1);
        }
    }
}
pub struct Meter {
    epoch: u64,
    key: String,
    gpu: bool,
    start: Instant,
    free: Option<u64>,
}
impl Meter {
    pub fn register(&self, id: &str, expert: u64) {
        if let Ok(mut a) = ACTIVE.lock() {
            a.insert(id.to_string(), self.key.clone());
        }
        update(&self.key, |s| s.expert_mb = expert);
    }
    pub fn request(&self, elapsed: u64, tokens: u64) {
        update(&self.key, |s| {
            s.calls = s.calls.saturating_add(1);
            s.last_ms = elapsed;
            s.last_units = tokens;
        });
    }
    pub fn failed(&self) {
        update(&self.key, |s| s.retry_after = now() + 300);
    }

    pub fn ready(&self, change: &Change) -> u64 {
        let elapsed = self.start.elapsed().as_millis() as u64;
        let delta = if self.gpu && change.isolated() {
            self.free
                .zip(crate::vram_monitor::query_vram(None))
                .map_or(0, |(b, m)| b.saturating_sub(m.free_bytes) / MIB)
        } else {
            0
        };
        update(&self.key, |s| {
            s.peak_mb = s.peak_mb.saturating_mul(3) / 4;
            s.loads = s.loads.saturating_add(1);
            s.load_ms = smooth(s.load_ms, elapsed);
            s.retry_after = 0;
            if s.ready_mb == 0 || delta <= s.ready_mb.saturating_mul(3) {
                s.ready_mb = smooth(s.ready_mb, delta);
            }
        });
        log::info!(
            "[planner] {} load={}ms observed={}MiB",
            self.key,
            elapsed,
            delta
        );
        delta
    }
    pub fn call(&self, start: Instant, units: usize) {
        let elapsed = start.elapsed();
        let usage = if self.gpu && CHANGES.lock().is_ok_and(|s| s.0 == self.epoch && s.1 == 0) {
            self.free
                .zip(crate::vram_monitor::query_vram(None))
                .map_or(0, |(b, m)| b.saturating_sub(m.free_bytes) / MIB)
        } else {
            0
        };
        update(&self.key, |s| {
            if usage <= s.ready_mb.saturating_mul(2) {
                s.peak_mb = s.peak_mb.max(usage);
            }
            s.calls = s.calls.saturating_add(1);
            s.last_ms = elapsed.as_millis() as u64;
            s.last_units = units as u64;
            if units > 0 {
                s.unit_us = smooth(s.unit_us, elapsed.as_micros() as u64 / units as u64);
            }
        });
    }
    pub fn release(&self, before: Option<GpuMemoryInfo>) {
        if self.gpu {
            if let Some((a, b)) = before.zip(crate::vram_monitor::query_vram(None)) {
                update(&self.key, |s| {
                    s.reclaimed_mb = smooth(
                        s.reclaimed_mb,
                        b.free_bytes.saturating_sub(a.free_bytes) / MIB,
                    )
                });
            }
        }
    }
}

fn voice_profile(id: &str, dir: &std::path::Path, quant: &str) -> String {
    let snapshot = Snapshot::read();
    let profile = format!("{id}-{}-{quant}", stamp(dir));
    update(&format!("{}/{id}", snapshot.hardware), |s| {
        s.profile = profile.clone()
    });
    profile
}

// The TTS launcher deliberately has no CPU device argument or CPU retry.
pub fn tts<T>(
    dir: &std::path::Path,
    quant: &str,
    start: impl FnOnce() -> Result<T, String>,
) -> Result<(T, Meter), String> {
    let profile = voice_profile("tts", dir, quant);
    let snapshot = Snapshot::read();
    let need = snapshot.tts.saturating_add(
        snapshot
            .headroom
            .saturating_sub(crate::vram_manager::system_reserve()),
    );
    crate::vram_manager::ensure_capacity(need, None)
        .map_err(|e| format!("TTS requires GPU: {e}"))?;
    let change = Change::start();
    let mut meter = Snapshot::read().begin(&profile, true);
    if !change.isolated() {
        meter.free = None;
    }
    let engine = start()?;
    meter.ready(&change);
    meter.register("tts", 0);
    TTS_GPU.store(true, Ordering::SeqCst);
    Ok((engine, meter))
}

pub fn asr<T>(
    dir: &std::path::Path,
    allow_gpu: bool,
    mut start: impl FnMut(bool) -> Result<T, String>,
) -> Result<(T, Meter), String> {
    let id = "asr";
    let profile = voice_profile(id, dir, "");
    let change = Change::start();
    let snapshot = Snapshot::read();
    let gpu = allow_gpu
        && snapshot.asr_fits(on_gpu("tts"))
        && voice_cost(&snapshot.hardware, id).retry_after <= now();
    let mut meter = snapshot.begin(&profile, gpu);
    if !change.isolated() {
        meter.free = None;
    }
    let engine = match start(gpu) {
        Ok(e) => e,
        Err(e) if gpu => {
            log::warn!("[planner] {id} GPU load failed: {e}, retry on CPU");
            meter.failed();
            meter = Snapshot::read().begin(&profile, false);
            start(false)?
        }
        Err(e) => return Err(e),
    };
    meter.ready(&change);
    meter.register(id, 0);
    gpu_flag(id).store(meter.gpu, Ordering::SeqCst);
    Ok((engine, meter))
}
pub fn unloaded(id: &str, before: Snapshot, change: Change) {
    if gpu_flag(id).swap(false, Ordering::SeqCst) && change.isolated() {
        before
            .begin(&voice_key(&before.hardware, id), true)
            .release(before.mem);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    #[serde(skip)]
    pub profile: String,
    pub learned: bool,
    pub gpu: bool,
    pub budget_mb: u64,
    pub expert_mb: u64,
    pub context: u32,
    pub estimate_mb: u64,
    pub asr_mb: u64,
    pub tts_mb: u64,
    pub reason: &'static str,
}
pub fn plan(
    snapshot: &Snapshot,
    path: &std::path::Path,
    meta: &LlmMeta,
    weight: u64,
    projector: u64,
    custom: Option<&GgufLoadOptions>,
) -> Plan {
    let budget = snapshot.budget();
    let moe = ctx::is_moe(meta);
    let base = if moe {
        weight / 8 + 2200 * MIB
    } else {
        weight.saturating_add((weight / 7).max(ctx::FIXED_OVERHEAD_BYTES))
    }
    .saturating_add(projector);
    let profile = format!("gguf-{}-{weight}-{projector}-{custom:?}", stamp(path));
    let past = history(&format!("{}/{profile}/gpu", snapshot.hardware));
    let learned = past.ready_mb > 0 || past.reclaimed_mb > 0;
    let base = if !learned {
        base
    } else if moe {
        past.footprint(base)
            .saturating_sub(past.expert_mb.saturating_mul(MIB))
            .max(weight / 8)
    } else {
        past.footprint(base).max(weight)
    };
    let trained = ctx::trained_context(meta);
    let ceiling = trained;
    let fits = |n| base.saturating_add(ctx::kv_bytes_for_context(meta, n)) <= budget;
    let recommended = ctx::CONTEXT_LADDER
        .iter()
        .rev()
        .copied()
        .find(|&n| n <= ceiling && fits(n))
        .unwrap_or(trained.min(ctx::CONTEXT_LADDER[0]));
    let context = custom.and_then(|o| o.context).unwrap_or(recommended);
    let fixed = base.saturating_add(ctx::kv_bytes_for_context(meta, context));
    let gpu = snapshot.mem.is_some()
        && (custom.is_some() || (fits(context) && past.retry_after <= now()));
    let expert_mb = if moe && gpu {
        custom
            .and_then(|o| o.expert_mb)
            .map(u64::from)
            .unwrap_or_else(|| budget.saturating_sub(fixed) / MIB)
            .min(weight / MIB)
    } else {
        0
    };
    let estimate_mb = if gpu {
        fixed.div_ceil(MIB).saturating_add(expert_mb)
    } else {
        0
    };
    let reason = if !gpu && snapshot.mem.is_none() {
        "unknown"
    } else if !gpu {
        "cpu"
    } else if estimate_mb > budget / MIB {
        "risk"
    } else if context < ceiling && custom.is_none() {
        "shorter"
    } else {
        "fits"
    };
    Plan {
        profile,
        learned,
        gpu,
        budget_mb: budget / MIB,
        expert_mb,
        context,
        estimate_mb,
        asr_mb: snapshot.asr / MIB,
        tts_mb: snapshot.tts / MIB,
        reason,
    }
}
fn pending_voice(asr: u64, tts: u64, a: bool, t: bool) -> u64 {
    (if a { 0 } else { asr }) + (if t { 0 } else { tts })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn adapter_choice_does_not_follow_free_memory() {
        use crate::vram_monitor::{primary, GpuInfo};
        let card = |index, free| GpuInfo {
            index,
            name: "same".to_string(),
            vendor: "NVIDIA".into(),
            memory: Some(GpuMemoryInfo {
                total_bytes: 100,
                free_bytes: free,
                used_bytes: 100 - free,
            }),
        };
        for cards in [[card(0, 90), card(1, 20)], [card(0, 10), card(1, 95)]] {
            assert_eq!(primary(&cards).unwrap().index, 0);
        }
    }
    #[test]
    fn simultaneous_loads_are_not_attributed_to_one_model() {
        let first = Change::start();
        assert!(first.isolated());
        let second = Change::start();
        assert!(!first.isolated() && !second.isolated());
        drop(second);
        assert!(!first.isolated());
    }
    #[test]
    fn observations_replace_cold_cost_in_both_directions() {
        let mut s = Sample::default();
        assert_eq!(s.footprint(ASR), ASR);
        s.ready_mb = 800;
        assert_eq!(s.footprint(ASR), 800 * MIB);
        s.peak_mb = 1800;
        assert_eq!(s.footprint(ASR), 1800 * MIB);
        assert_eq!(smooth(800, 0), 800);
        assert_eq!(smooth(800, 1200), 900);
    }
    #[test]
    fn asr_always_preserves_pending_tts_budget() {
        let mut snapshot = Snapshot {
            hardware: String::new(),
            mem: Some(GpuMemoryInfo {
                total_bytes: 100,
                free_bytes: 55,
                used_bytes: 45,
            }),
            asr: 20,
            tts: 40,
            headroom: 5,
        };
        assert!(!snapshot.asr_fits(false));
        assert!(snapshot.asr_fits(true));
        snapshot.mem.as_mut().unwrap().free_bytes = 65;
        assert!(snapshot.asr_fits(false));
        snapshot.mem.as_mut().unwrap().free_bytes = 25;
        assert!(!snapshot.asr_fits(false));
    }
    #[test]
    fn avoid_charging_resident_voices_twice() {
        assert_eq!(pending_voice(10, 20, true, true), 0);
        assert_eq!(pending_voice(10, 20, true, false), 20);
        assert_eq!(pending_voice(10, 20, false, true), 10);
        assert_eq!(pending_voice(10, 20, false, false), 30);
    }
    #[test]
    fn history_changes_admission_on_matching_hardware_only() {
        let mut snapshot = Snapshot {
            hardware: "test-device".into(),
            asr: ASR,
            tts: TTS,
            headroom: MIB,
            mem: Some(GpuMemoryInfo {
                total_bytes: 16384 * MIB,
                free_bytes: 16384 * MIB,
                used_bytes: 0,
            }),
        };
        let meta = LlmMeta {
            architecture: "spark2_5".into(),
            has_mtp: false,
            n_layers: 36,
            n_kv_heads: 4,
            head_dim: 256,
            context_length: Some(65536),
            sliding_window: Some(512),
            full_attn_layers: 9,
        };
        let decide = |snap: &Snapshot| {
            plan(
                snap,
                std::path::Path::new("test-model"),
                &meta,
                3000 * MIB,
                0,
                None,
            )
        };
        let initial = decide(&snapshot);
        assert!(initial.gpu);
        let key = format!("test-device/{}/gpu", initial.profile);
        HISTORY.lock().unwrap().insert(
            key.clone(),
            Sample {
                ready_mb: 9900,
                ..Default::default()
            },
        );
        assert!(!decide(&snapshot).gpu);
        snapshot.hardware = "other".into();
        assert!(decide(&snapshot).gpu);
        HISTORY.lock().unwrap().remove(&key);
    }
}
