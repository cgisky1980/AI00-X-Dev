//! Admission control for independent engine processes. Never store user inputs.
mod tuning;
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
pub use tuning::{Cursor, Mode};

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
    comparisons: Option<tuning::Comparisons>,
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
        .join("inference-costs-v2.json")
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
#[derive(Clone, PartialEq)]
struct Resident {
    born: Option<u64>,
    key: String,
    pid: u32,
    gpu: bool,
}
static ACTIVE: LazyLock<Mutex<BTreeMap<String, Resident>>> = LazyLock::new(Default::default);
pub fn cost(id: &str, fallback: u64) -> (u64, u64) {
    let key = ACTIVE
        .lock()
        .ok()
        .and_then(|a| a.get(id).map(|v| v.key.clone()))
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
            pid: 0,
            born: None,
            key: format!("{}/{id}/{}", self.hardware, if gpu { "gpu" } else { "cpu" }),
            gpu,
            start: Instant::now(),
        }
    }
}

fn process_start(pid: u32) -> Option<u64> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let pid = Pid::from_u32(pid);
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing(),
    );
    sys.process(pid).map(|p| p.start_time()).filter(|&v| v != 0)
}
fn same_process(pid: u32, born: Option<u64>) -> bool {
    born.is_some() && process_start(pid) == born
}
pub fn sample_processes() {
    let Ok(active) = ACTIVE.lock().map(|a| a.clone()) else {
        return;
    };
    if !active.values().any(|v| v.gpu) {
        return;
    }
    let usage = crate::vram_monitor::process_memory();
    for (id, v) in active {
        if !v.gpu {
            continue;
        }
        let Some(bytes) = usage.get(&v.pid) else {
            continue;
        };
        if !same_process(v.pid, v.born) || !ACTIVE.lock().is_ok_and(|a| a.get(&id) == Some(&v)) {
            continue;
        }
        let mb = bytes.div_ceil(MIB);
        if mb == 0 || mb <= history(&v.key).peak_mb {
            continue;
        }
        update(&v.key, |s| {
            if s.ready_mb == 0 {
                s.ready_mb = mb;
            }
            s.peak_mb = s.peak_mb.max(mb);
        });
    }
}

pub struct Meter {
    born: Option<u64>,
    pid: u32,
    key: String,
    gpu: bool,
    start: Instant,
}
impl Meter {
    pub fn unregister(&self, id: &str) {
        release(id, self.pid);
    }
    pub fn register(&self, id: &str, expert: u64, pid: u32) {
        if let Ok(mut a) = ACTIVE.lock() {
            a.insert(
                id.to_string(),
                Resident {
                    born: self.born,
                    key: self.key.clone(),
                    pid,
                    gpu: self.gpu,
                },
            );
        }
        update(&self.key, |s| s.expert_mb = expert);
    }
    fn current_mb(&self) -> u64 {
        if !self.gpu || !same_process(self.pid, self.born) {
            return 0;
        }
        crate::vram_monitor::process_memory()
            .get(&self.pid)
            .copied()
            .unwrap_or_default()
            .div_ceil(MIB)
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

    pub fn ready(&mut self, pid: u32) {
        self.pid = pid;
        self.born = process_start(pid);
        let elapsed = self.start.elapsed().as_millis() as u64;
        let delta = self.current_mb();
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
    }
    pub fn call(&self, start: Instant, units: usize) {
        let elapsed = start.elapsed();
        update(&self.key, |s| {
            s.calls = s.calls.saturating_add(1);
            s.last_ms = elapsed.as_millis() as u64;
            s.last_units = units as u64;
            if units > 0 {
                s.unit_us = smooth(s.unit_us, elapsed.as_micros() as u64 / units as u64);
            }
        });
    }
}

pub fn release(id: &str, pid: u32) {
    let Some(resident) = ACTIVE.lock().ok().and_then(|mut a| {
        if a.get(id)?.pid != pid {
            return None;
        }
        a.remove(id)
    }) else {
        return;
    };
    if matches!(id, "asr" | "tts") {
        gpu_flag(id).store(false, Ordering::SeqCst);
    }
    if resident.gpu && same_process(pid, resident.born) {
        if let Some(bytes) = crate::vram_monitor::process_memory().get(&pid) {
            update(&resident.key, |s| {
                s.reclaimed_mb = smooth(s.reclaimed_mb, bytes.div_ceil(MIB))
            });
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

/// CPU-resident voice engines (mili-tts): no GPU capacity check and no VRAM reservation.
pub fn tts_local<T>(
    dir: &std::path::Path,
    quant: &str,
    start: impl FnOnce() -> Result<(T, u32), String>,
) -> Result<(T, Meter), String> {
    let profile = voice_profile("tts", dir, quant);
    let mut meter = Snapshot::read().begin(&profile, false);
    let (engine, pid) = start()?;
    meter.ready(pid);
    Ok((engine, meter))
}

/// CPU-resident ASR engines (TinyASR): no GPU capacity check and no VRAM reservation.
pub fn asr_local<T>(
    dir: &std::path::Path,
    start: impl FnOnce() -> Result<(T, u32), String>,
) -> Result<(T, Meter), String> {
    let profile = voice_profile("asr", dir, "cpu");
    let mut meter = Snapshot::read().begin(&profile, false);
    let (engine, pid) = start()?;
    meter.ready(pid);
    ASR_GPU.store(false, Ordering::SeqCst);
    Ok((engine, meter))
}

// The TTS launcher deliberately has no device argument or fallback.
pub fn tts<T>(
    dir: &std::path::Path,
    quant: &str,
    start: impl FnOnce() -> Result<(T, u32), String>,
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
    let mut meter = Snapshot::read().begin(&profile, true);
    let (engine, pid) = start()?;
    meter.ready(pid);
    meter.register("tts", 0, pid);
    TTS_GPU.store(true, Ordering::SeqCst);
    Ok((engine, meter))
}

pub fn asr<T>(
    dir: &std::path::Path,
    allow_gpu: bool,
    mut start: impl FnMut(bool) -> Result<(T, u32), String>,
) -> Result<(T, Meter), String> {
    let id = "asr";
    let profile = voice_profile(id, dir, "");
    let snapshot = Snapshot::read();
    let gpu = allow_gpu
        && snapshot.asr_fits(on_gpu("tts"))
        && voice_cost(&snapshot.hardware, id).retry_after <= now();
    let mut meter = snapshot.begin(&profile, gpu);
    let (engine, pid) = match start(gpu) {
        Ok(e) => e,
        Err(e) if gpu => {
            log::warn!("[planner] {id} GPU load failed: {e}, retry on CPU");
            meter.failed();
            meter = Snapshot::read().begin(&profile, false);
            start(false)?
        }
        Err(e) => return Err(e),
    };
    meter.ready(pid);
    meter.register(id, 0, pid);
    gpu_flag(id).store(meter.gpu, Ordering::SeqCst);
    Ok((engine, meter))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    #[serde(skip)]
    comparison: Option<String>,
    pub mode: Mode,
    pub testing: bool,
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
    let learned = past.ready_mb > 0;
    let base = if !learned {
        base
    } else if moe {
        past.ready_mb
            .saturating_mul(MIB)
            .saturating_sub(past.expert_mb.saturating_mul(MIB))
            .max(weight / 8)
    } else {
        past.ready_mb
            .saturating_mul(MIB)
            .max(weight.saturating_add(projector))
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
    let mut result = Plan {
        comparison: None,
        mode: Mode::Plain,
        testing: false,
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
    };
    if gpu && custom.is_none() && projector == 0 && meta.architecture != "rwkv7" {
        let key = format!(
            "{}/compare/{}/{context}/{}",
            snapshot.hardware,
            result.profile,
            expert_mb / 512
        );
        result.tune(
            key,
            meta.has_mtp && meta.architecture != "spark2_5",
            context > 32768,
        );
    }
    result
}
impl Plan {
    pub fn reset_tuning(&mut self) {
        if self.mode != Mode::Plain {
            self.profile
                .truncate(self.profile.rfind('-').unwrap_or(self.profile.len()));
        }
        self.mode = Mode::Plain;
        self.testing = false;
        self.comparison = None;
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
    fn reused_or_unknown_pid_is_rejected() {
        let pid = std::process::id();
        let born = process_start(pid);
        assert!(same_process(pid, born));
        assert!(!same_process(pid, None));
        assert!(!same_process(pid, Some(1)));
    }
    #[test]
    fn missing_counter_keeps_estimate() {
        let sample = Sample {
            loads: 1,
            ..Default::default()
        };
        assert_eq!(sample.footprint(ASR), ASR);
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
