use super::native::{qwen_present, tinyasr_present, NativeAsr};
use crate::asr::audio::{load_audio, resample};
use std::path::Path;

/// ASR engine facade: runs the pure-Rust `ai00-engine asr` sidecar — TinyASR (CPU, default) or optional
/// Qwen3-ASR, selected by the user's `asr.engine` preference.
pub struct AsrEngine {
    native: NativeAsr,
    meter: crate::vram_planner::Meter,
}

impl AsrEngine {
    /// `engine_pref` is `tinyasr` / `qwen` (user selection); `None` keeps the legacy auto rule — TinyASR
    /// when a `.tzf` language pack exists, else Qwen3-ASR.
    pub fn load(
        model_dir: &Path,
        use_gpu: bool,
        engine_pref: Option<&str>,
    ) -> Result<Self, String> {
        let pref = engine_pref
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty());
        let tinyasr = match pref.as_deref() {
            Some("tinyasr") | Some("tiny") => {
                if !tinyasr_present(model_dir) {
                    return Err(
                        "TinyASR 语言包未下载（缺少 models/asr/*.tzf.gz），请先在 设置 → 语音与音频模型 中下载"
                            .to_string(),
                    );
                }
                true
            }
            Some("qwen") | Some("qwen3") | Some("qwen3-asr") => {
                if !qwen_present(model_dir) {
                    return Err(
                        "Qwen3-ASR 模型未下载，请先在 设置 → 语音与音频模型 中下载 Qwen3-ASR 模型"
                            .to_string(),
                    );
                }
                false
            }
            Some(other) => return Err(format!("未知 ASR 引擎: {other}")),
            // 未配置时沿用兼容规则：有 TinyASR 语言包用 TinyASR，旧安装只有 Qwen 模型时用 Qwen。
            None => tinyasr_present(model_dir),
        };
        let _guard = crate::vram_planner::VOICE_LOAD.blocking_lock();
        let (native, meter) = if tinyasr {
            // TinyASR is CPU-only: no GPU placement check and no VRAM reservation.
            crate::vram_planner::asr_local(model_dir, || {
                NativeAsr::load(model_dir, false, "tinyasr").map(|engine| {
                    let pid = engine.pid();
                    (engine, pid)
                })
            })?
        } else {
            crate::vram_planner::asr(model_dir, use_gpu, |gpu| {
                NativeAsr::load(model_dir, gpu, "qwen").map(|engine| {
                    let pid = engine.pid();
                    (engine, pid)
                })
            })?
        };
        Ok(Self { native, meter })
    }

    pub fn transcribe(
        &mut self,
        audio_path: &Path,
        language: Option<&str>,
    ) -> Result<String, String> {
        let (audio, sample_rate) = load_audio(audio_path)?;
        let audio_16k = if sample_rate != 16000 {
            resample(&audio, sample_rate, 16000)
        } else {
            audio
        };
        self.decode(&audio_16k, language)
    }

    pub fn decode(&mut self, audio_16k: &[f32], language: Option<&str>) -> Result<String, String> {
        let start = std::time::Instant::now();
        let result = self.native.decode(audio_16k, language)?;
        self.meter.call(start, audio_16k.len());
        Ok(result)
    }
}
