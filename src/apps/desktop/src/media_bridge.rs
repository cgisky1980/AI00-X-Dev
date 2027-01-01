//! 音乐生态：系统媒体会话（SMTC）与 WASAPI loopback 实时频谱。
//!
//! - `media_bridge_snapshot`：读取当前系统媒体会话（来源应用 / 曲目 / 歌手 / 专辑 /
//!   播放状态 / 进度 / 封面 base64），结果按曲目缓存封面。
//! - `media_bridge_control`：play / pause / toggle / next / prev。
//! - `spawn_media_watcher`：2s 轮询快照并 emit `desktop://media-state`（overlay 控制中心、
//!   灵动岛与 underlay 音乐组件订阅）。
//! - `spawn_spectrum_thread`：WASAPI loopback 采集系统输出 → rustfft 32 段频谱 →
//!   约 30fps emit `desktop://media-spectrum`（外部播放器也能驱动频谱条）。
//!
//! 非 Windows 环境：快照为空、控制返回错误、频谱线程不启动。

use base64::Engine;
use serde::Serialize;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static COVER_CACHE: Mutex<Option<(String, String)>> = Mutex::new(None);

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSnapshot {
    pub available: bool,
    pub source_app: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    /// playing | paused | stopped | closed | opened | changing | unknown
    pub status: Option<String>,
    pub position_secs: Option<f64>,
    pub duration_secs: Option<f64>,
    pub can_play_pause: bool,
    pub can_next: bool,
    pub can_prev: bool,
    /// 封面 data URL（image/png 或 image/jpeg base64）
    pub cover: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumFrame {
    pub bands: Vec<f32>,
    pub level: f32,
}

// ============ SMTC ============

#[cfg(target_os = "windows")]
fn get_cover(
    props: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
    track_key: &str,
) -> Option<String> {
    use windows::core::Interface;
    use windows::Storage::Streams::{DataReader, IInputStream};
    if let Ok(cache) = COVER_CACHE.lock() {
        if let Some((key, data)) = cache.as_ref() {
            if key == track_key {
                return Some(data.clone());
            }
        }
    }
    let thumbnail = props.Thumbnail().ok()?;
    let stream = thumbnail.OpenReadAsync().ok()?.join().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > 4_000_000 {
        return None;
    }
    let input: IInputStream = stream.cast().ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    reader.LoadAsync(size as u32).ok()?.join().ok()?;
    let mut bytes = vec![0u8; size as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xff, 0xd8]) {
        "image/jpeg"
    } else {
        "image/png"
    };
    let data = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    if let Ok(mut cache) = COVER_CACHE.lock() {
        *cache = Some((track_key.to_string(), data.clone()));
    }
    Some(data)
}

#[cfg(target_os = "windows")]
fn smtc_snapshot() -> MediaSnapshot {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
    unsafe {
        let initialized = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let result = (|| -> Result<MediaSnapshot, String> {
            let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                .map_err(|e| format!("smtc manager: {e}"))?
                .join()
                .map_err(|e| format!("smtc request: {e}"))?;
            let session = manager
                .GetCurrentSession()
                .map_err(|e| format!("no session: {e}"))?;
            let source_app = session
                .SourceAppUserModelId()
                .ok()
                .map(|value| value.to_string());
            let props = session
                .TryGetMediaPropertiesAsync()
                .map_err(|e| format!("props: {e}"))?
                .join()
                .map_err(|e| format!("props join: {e}"))?;
            let title = props.Title().ok().map(|value| value.to_string());
            let artist = props.Artist().ok().map(|value| value.to_string());
            let album = props.AlbumTitle().ok().map(|value| value.to_string());
            let status = session
                .GetPlaybackInfo()
                .ok()
                .and_then(|info| info.PlaybackStatus().ok())
                .map(|status| match status {
                    Status::Playing => "playing",
                    Status::Paused => "paused",
                    Status::Stopped => "stopped",
                    Status::Closed => "closed",
                    Status::Opened => "opened",
                    Status::Changing => "changing",
                    _ => "unknown",
                })
                .map(str::to_string);
            let (position_secs, duration_secs) = session
                .GetTimelineProperties()
                .ok()
                .map(|timeline| {
                    let start = timeline
                        .StartTime()
                        .ok()
                        .map(|value| value.Duration as f64 / 10_000_000.0)
                        .unwrap_or(0.0);
                    let position = timeline
                        .Position()
                        .ok()
                        .map(|value| (value.Duration as f64 / 10_000_000.0 - start).max(0.0));
                    let duration = timeline
                        .EndTime()
                        .ok()
                        .map(|value| (value.Duration as f64 / 10_000_000.0 - start).max(0.0));
                    (position, duration)
                })
                .unwrap_or((None, None));
            let track_key = format!(
                "{}|{}|{}",
                title.clone().unwrap_or_default(),
                artist.clone().unwrap_or_default(),
                album.clone().unwrap_or_default()
            );
            let cover = if title.is_some() || artist.is_some() {
                get_cover(&props, &track_key)
            } else {
                None
            };
            Ok(MediaSnapshot {
                available: true,
                source_app,
                title,
                artist,
                album,
                status,
                position_secs,
                duration_secs,
                can_play_pause: true,
                can_next: true,
                can_prev: true,
                cover,
            })
        })();
        if initialized {
            CoUninitialize();
        }
        result.unwrap_or_default()
    }
}

#[cfg(not(target_os = "windows"))]
fn smtc_snapshot() -> MediaSnapshot {
    MediaSnapshot::default()
}

#[cfg(target_os = "windows")]
fn smtc_control(action: &str) -> Result<(), String> {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
    unsafe {
        let initialized = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let result = (|| -> Result<(), String> {
            let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                .map_err(|e| format!("smtc manager: {e}"))?
                .join()
                .map_err(|e| format!("smtc request: {e}"))?;
            let session = manager
                .GetCurrentSession()
                .map_err(|e| format!("无活动媒体会话：{e}"))?;
            match action {
                "play" => {
                    session
                        .TryPlayAsync()
                        .map_err(|e| format!("play: {e}"))?
                        .join()
                        .map_err(|e| format!("play join: {e}"))?;
                }
                "pause" => {
                    session
                        .TryPauseAsync()
                        .map_err(|e| format!("pause: {e}"))?
                        .join()
                        .map_err(|e| format!("pause join: {e}"))?;
                }
                "toggle" => {
                    let playing = session
                        .GetPlaybackInfo()
                        .ok()
                        .and_then(|info| info.PlaybackStatus().ok())
                        .map(|status| status == Status::Playing)
                        .unwrap_or(false);
                    if playing {
                        session
                            .TryPauseAsync()
                            .map_err(|e| format!("pause: {e}"))?
                            .join()
                            .map_err(|e| format!("pause join: {e}"))?;
                    } else {
                        session
                            .TryPlayAsync()
                            .map_err(|e| format!("play: {e}"))?
                            .join()
                            .map_err(|e| format!("play join: {e}"))?;
                    }
                }
                "next" => {
                    session
                        .TrySkipNextAsync()
                        .map_err(|e| format!("next: {e}"))?
                        .join()
                        .map_err(|e| format!("next join: {e}"))?;
                }
                "prev" => {
                    session
                        .TrySkipPreviousAsync()
                        .map_err(|e| format!("prev: {e}"))?
                        .join()
                        .map_err(|e| format!("prev join: {e}"))?;
                }
                _ => return Err(format!("未知媒体控制动作：{action}")),
            }
            Ok(())
        })();
        if initialized {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(target_os = "windows"))]
fn smtc_control(_action: &str) -> Result<(), String> {
    Err("仅 Windows 支持系统媒体控制".into())
}

/// 读取当前系统媒体会话快照。
#[tauri::command]
pub async fn media_bridge_snapshot() -> Result<MediaSnapshot, String> {
    Ok(tokio::task::spawn_blocking(smtc_snapshot)
        .await
        .unwrap_or_default())
}

/// 系统媒体控制：play / pause / toggle / next / prev。
#[tauri::command]
pub async fn media_bridge_control(action: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || smtc_control(&action))
        .await
        .map_err(|error| format!("media control task failed: {error}"))?
}

/// 每 2 秒轮询 SMTC 快照并广播 `desktop://media-state`。
pub fn spawn_media_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let snapshot = tokio::task::spawn_blocking(smtc_snapshot)
                .await
                .unwrap_or_default();
            let _ = app.emit("desktop://media-state", &snapshot);
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

// ============ WASAPI loopback 频谱 ============

/// 启动 WASAPI loopback 实时频谱线程（emit `desktop://media-spectrum`）。
pub fn spawn_spectrum_thread(app: AppHandle) {
    #[cfg(target_os = "windows")]
    spectrum::spawn(app);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
}

#[cfg(target_os = "windows")]
mod spectrum {
    use super::{Duration, Emitter, SpectrumFrame};
    use rustfft::num_complex::Complex;
    use rustfft::{Fft, FftPlanner};
    use std::sync::Arc;
    use tauri::AppHandle;
    use wasapi::*;

    const FFT_SIZE: usize = 1024;
    const BANDS: usize = 32;

    fn compute_bands(samples: &[f32], fft: &Arc<dyn Fft<f32>>) -> SpectrumFrame {
        let mut buffer: Vec<Complex<f32>> = Vec::with_capacity(FFT_SIZE);
        let offset = samples.len().saturating_sub(FFT_SIZE);
        for index in 0..FFT_SIZE {
            let sample = samples.get(offset + index).copied().unwrap_or(0.0);
            buffer.push(Complex::new(sample, 0.0));
        }
        fft.process(&mut buffer);
        let bins = FFT_SIZE / 2;
        let mut bands = vec![0f32; BANDS];
        for (band, slot) in bands.iter_mut().enumerate() {
            let start = (((band as f32 / BANDS as f32).powf(1.8)) * bins as f32) as usize;
            let end =
                ((((band + 1) as f32 / BANDS as f32).powf(1.8)) * bins as f32).ceil() as usize;
            let end = end.max(start + 1).min(bins);
            let mut peak = 0f32;
            for bin in buffer.iter().take(end).skip(start) {
                let magnitude = bin.norm();
                if magnitude > peak {
                    peak = magnitude;
                }
            }
            // 对数压缩：1024 点 FFT 的峰值幅度约 0~512，按 ~32 作参考缩放并 ln 压缩，
            // 使正常音乐响度下频谱条有 0.2~0.9 的可见动态范围。
            *slot = ((peak / 32.0).max(0.0).ln_1p() / 3.6).clamp(0.0, 1.0);
        }
        let tail = &samples[samples.len().saturating_sub(FFT_SIZE)..];
        let rms = if tail.is_empty() {
            0.0
        } else {
            (tail.iter().map(|sample| sample * sample).sum::<f32>() / tail.len() as f32).sqrt()
        };
        SpectrumFrame {
            bands,
            level: (rms * 8.0).clamp(0.0, 1.0),
        }
    }

    pub fn spawn(app: AppHandle) {
        std::thread::spawn(move || {
            let fft = FftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
            loop {
                let outcome = run_capture(&app, &fft);
                if let Err(error) = outcome {
                    log::debug!("[media_bridge] loopback spectrum unavailable: {error}");
                    std::thread::sleep(Duration::from_secs(3));
                } else {
                    std::thread::sleep(Duration::from_secs(1));
                }
            }
        });
    }

    fn run_capture(app: &AppHandle, fft: &Arc<dyn Fft<f32>>) -> Result<(), String> {
        initialize_mta()
            .ok()
            .map_err(|error| format!("mta: {error}"))?;
        let enumerator = DeviceEnumerator::new().map_err(|error| format!("enumerator: {error}"))?;
        let device = enumerator
            .get_default_device(&Direction::Render)
            .map_err(|error| format!("device: {error}"))?;
        let mut audio_client = device
            .get_iaudioclient()
            .map_err(|error| format!("client: {error}"))?;
        let format = audio_client
            .get_mixformat()
            .map_err(|error| format!("format: {error}"))?;
        let channels = format.get_nchannels().max(1) as usize;
        let bits = format.get_bitspersample() as usize;
        // 事件驱动共享模式（EventsShared）才允许 set_get_eventhandle；此前用
        // PollingShared 调 set_get_eventhandle 会被 WASAPI 拒绝（0x88890011）。
        let (_, min_period) = audio_client.get_device_period().unwrap_or((0, 0));
        audio_client
            .initialize_client(
                &format,
                &Direction::Capture,
                &StreamMode::EventsShared {
                    autoconvert: true,
                    buffer_duration_hns: min_period,
                },
            )
            .map_err(|error| format!("init loopback: {error}"))?;
        let event = audio_client
            .set_get_eventhandle()
            .map_err(|error| format!("event: {error}"))?;
        let capture = audio_client
            .get_audiocaptureclient()
            .map_err(|error| format!("capture: {error}"))?;
        audio_client
            .start_stream()
            .map_err(|error| format!("start: {error}"))?;

        let mut samples: Vec<f32> = Vec::new();
        let mut raw: Vec<u8> = Vec::new();
        loop {
            let _ = event.wait_for_event(1000);
            let mut received_any = false;
            loop {
                let frames = match capture.get_next_packet_size() {
                    Ok(Some(frames)) if frames > 0 => frames as usize,
                    _ => break,
                };
                let bytes_per_sample = (bits / 8).max(2);
                let block_align = channels * bytes_per_sample;
                raw.resize(frames * block_align, 0);
                let (frames_read, _info) = match capture.read_from_device(&mut raw) {
                    Ok(value) => value,
                    Err(_) => break,
                };
                if frames_read > 0 {
                    received_any = true;
                }
                let length = (frames_read as usize * block_align).min(raw.len());
                let data = &raw[..length];
                match bits {
                    32 => {
                        for frame in data.chunks_exact(block_align) {
                            let chunk = &frame[..4];
                            let value =
                                f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                            samples.push(value);
                        }
                    }
                    16 => {
                        for frame in data.chunks_exact(block_align) {
                            let value = i16::from_le_bytes([frame[0], frame[1]]) as f32 / 32768.0;
                            samples.push(value);
                        }
                    }
                    _ => {
                        for frame in data.chunks_exact(block_align) {
                            let value = (frame[0] as f32 - 128.0) / 128.0;
                            samples.push(value);
                        }
                    }
                }
                if samples.len() > FFT_SIZE * 4 {
                    let cut = samples.len() - FFT_SIZE * 2;
                    samples.drain(0..cut);
                }
            }
            if !received_any {
                // 静音时补零，让频谱自然衰减而不是停在最后一帧
                samples.resize(samples.len() + FFT_SIZE / 2, 0.0);
                if samples.len() > FFT_SIZE * 4 {
                    let cut = samples.len() - FFT_SIZE * 2;
                    samples.drain(0..cut);
                }
            }
            if samples.len() >= FFT_SIZE / 2 {
                let frame = compute_bands(&samples, fft);
                let _ = app.emit("desktop://media-spectrum", frame);
            }
            std::thread::sleep(Duration::from_millis(33));
        }
    }
}
