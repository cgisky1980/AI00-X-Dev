use super::native::{tinyasr_present, NativeAsr};
use crate::asr::audio::{load_audio, resample};
use std::path::Path;

/// ASR engine facade: runs the pure-Rust `ai00-engine asr` sidecar — TinyASR (CPU, default when a `.tzf`
/// language pack is installed) or legacy Qwen3-ASR.
pub struct AsrEngine {
    native: NativeAsr,
    meter: crate::vram_planner::Meter,
}

impl AsrEngine {
    pub fn load(model_dir: &Path, use_gpu: bool) -> Result<Self, String> {
        let _guard = crate::vram_planner::VOICE_LOAD.blocking_lock();
        let (native, meter) = if tinyasr_present(model_dir) {
            // TinyASR is CPU-only: no GPU placement check and no VRAM reservation.
            crate::vram_planner::asr_local(model_dir, || {
                NativeAsr::load(model_dir, false).map(|engine| {
                    let pid = engine.pid();
                    (engine, pid)
                })
            })?
        } else {
            crate::vram_planner::asr(model_dir, use_gpu, |gpu| {
                NativeAsr::load(model_dir, gpu).map(|engine| {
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
