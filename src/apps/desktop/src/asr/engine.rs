use super::native::NativeAsr;
use crate::asr::audio::{load_audio, resample};
use std::path::Path;

/// ASR engine facade: runs Qwen3-ASR exclusively through the native pure-Rust `ai00-engine asr` sidecar.
pub struct AsrEngine {
    native: NativeAsr,
    meter: crate::vram_planner::Meter,
}

impl AsrEngine {
    pub fn load(model_dir: &Path, use_gpu: bool) -> Result<Self, String> {
        let _guard = crate::vram_planner::VOICE_LOAD.blocking_lock();
        let (native, meter) = crate::vram_planner::asr(model_dir, use_gpu, |gpu| {
            NativeAsr::load(model_dir, gpu).map(|engine| {
                let pid = engine.pid();
                (engine, pid)
            })
        })?;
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
