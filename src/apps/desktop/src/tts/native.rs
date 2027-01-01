//! Native TTS via the `ai00-engine tts` sidecar (the only TTS engine). Keeps the public `TtsEngine` API used by
//! `model_init` / `tts_queue`.

use super::types::{normalize_text, AudioSample, SamplerConfig, SpeakerInfo};
use super::voice_file::VoiceFile;
use serde_json::{json, Value as Json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const MILI_DESC: &str = "mili-tts 双语音色 · Apache-2.0";
const DEFAULT_SPEAKER_ID: &str = "female_youth/0024";
const MILI_DEFAULT_UI_ID: &str = "female_youth/suqing";

/// `<model_dir>/mili/` with a trunk GGUF switches TTS to the mili-tts engine (CPU, bilingual trunk + FiLM voices).
pub fn mili_present(model_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(model_dir.join("mili")) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        path.is_file() && name.ends_with(".gguf") && name.contains("trunk")
    })
}

/// Legacy Qwen3-TTS models kept for old installs (`<model_dir>/gguf_*/qwen3_tts_talker.gguf`).
pub fn legacy_qwen_present(model_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(model_dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        path.is_dir() && path.join("qwen3_tts_talker.gguf").is_file()
    })
}

/// UI id (gender_age/stem, consumed by the voice picker), display name, gender, age, description.
fn mili_voice_meta(
    id: &str,
) -> Option<(
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
)> {
    match id {
        "suqing" => Some(("female_youth/suqing", "苏晴", "female", "youth", MILI_DESC)),
        "linxi" => Some(("female_youth/linxi", "林溪", "female", "youth", MILI_DESC)),
        "luchuan" => Some(("male_youth/luchuan", "陆川", "male", "youth", MILI_DESC)),
        "yun_jingshu" => Some((
            "female_youth/yun_jingshu",
            "云静姝",
            "female",
            "youth",
            "女声·青少年，音色柔和细腻 · Qwen3-TTS 教师克隆双语音色 · Apache-2.0",
        )),
        _ => None,
    }
}

/// Cloned FiLM voices discovered offline (engine `/v1/voices` still reports the full set after init).
const MILI_EXTRA_VOICES: &[&str] = &["yun_jingshu"];

fn mili_speakers_for_ids(ids: &[&str]) -> Vec<SpeakerInfo> {
    ids.iter()
        .filter_map(|id| {
            let (ui_id, name, gender, age, description) = mili_voice_meta(id)?;
            Some(SpeakerInfo {
                id: ui_id.to_string(),
                name: Some(name.to_string()),
                gender: Some(gender.to_string()),
                age: Some(age.to_string()),
                description: Some(description.to_string()),
            })
        })
        .collect()
}

/// Speaker list for the selected engine before the engine is lazily initialized.
pub fn speakers_for_engine(model_dir: &Path, engine: &str) -> Vec<SpeakerInfo> {
    if engine.trim().eq_ignore_ascii_case("qwen") {
        super::types::scan_preset_speakers(model_dir.join("preset_speakers"))
    } else if mili_present(model_dir) {
        let mut speakers = mili_speakers();
        if let Ok(entries) = std::fs::read_dir(model_dir.join("mili")) {
            let names: Vec<String> = entries
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_ascii_lowercase())
                .filter(|name| name.ends_with(".film.gguf"))
                .collect();
            for extra in MILI_EXTRA_VOICES {
                if names.iter().any(|name| name.contains(extra)) {
                    speakers.extend(mili_speakers_for_ids(&[extra]));
                }
            }
        }
        speakers
    } else {
        super::types::scan_preset_speakers(model_dir.join("preset_speakers"))
    }
}

/// Static three-voice list used before the engine is lazily initialized (settings page / picker).
pub fn mili_speakers() -> Vec<SpeakerInfo> {
    mili_speakers_for_ids(&["suqing", "linxi", "luchuan"])
}

fn fetch_voices(port: u16) -> Result<Vec<Json>, String> {
    let mut sock = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_secs(3),
    )
    .map_err(|e| format!("connect mili voices: {e}"))?;
    let _ = sock.set_read_timeout(Some(Duration::from_secs(5)));
    let req =
        format!("GET /v1/voices HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    sock.write_all(req.as_bytes())
        .map_err(|e| format!("mili voices request: {e}"))?;
    let mut buf = Vec::new();
    sock.read_to_end(&mut buf)
        .map_err(|e| format!("mili voices response: {e}"))?;
    let text = String::from_utf8_lossy(&buf);
    let body = text
        .split_once("\r\n\r\n")
        .map(|(_, body)| body)
        .unwrap_or(text.as_ref());
    let value: Json =
        serde_json::from_str(body).map_err(|e| format!("parse mili /v1/voices: {e}"))?;
    let voices = value
        .get("voices")
        .and_then(Json::as_array)
        .cloned()
        .unwrap_or_default();
    if voices.is_empty() {
        return Err("mili-tts returned no voices".to_string());
    }
    Ok(voices)
}

// The engine can silently fall back even with --gpu. Health alone only
// indicates the HTTP server is ready, so require both placement reports.
fn gpu_ready(reader: impl BufRead) -> bool {
    let mut models = false;
    let mut decoder = false;
    for line in reader.lines().map_while(Result::ok) {
        if line.contains("TTS talker/predictor loaded") {
            if !line.contains("gpu=true/true") {
                return false;
            }
            models = true;
        }
        if line.contains("TTS on-GPU code2wav:") {
            if !line.contains("code2wav: true") {
                return false;
            }
            decoder = true;
        }
        if models && decoder {
            return true;
        }
    }
    false
}

struct NativeTts {
    child: Child,
    port: u16,
}

fn pick_port() -> Result<u16, String> {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("cannot bind a local port: {e}"))?
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| format!("local_addr: {e}"))
}

fn health(port: u16) -> bool {
    let Ok(mut s) = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(500),
    ) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let req =
        format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    if s.read_to_end(&mut buf).is_err() {
        return false;
    }
    buf.windows(2).any(|w| w == b"ok")
}

fn parse_pcm(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

impl NativeTts {
    fn start(model_dir: &Path, quant: &str, mili: bool) -> Result<Self, String> {
        let exe = crate::llama_server_manager::find_engine_exe()
            .ok_or_else(|| "ai00-engine executable not found".to_string())?;
        let port = pick_port()?;
        let quant_dir = match quant {
            "q4km" => "q4_k_m",
            "q5km" => "q5_k_m",
            other => other,
        };
        if mili {
            log::info!(
                "[TTS] starting native ai00-engine: {} tts --model-dir {} (mili-tts, CPU)",
                exe.display(),
                model_dir.display()
            );
        } else {
            log::info!(
                "[TTS] starting native ai00-engine: {} tts --model-dir {} --quant {} (GPU only)",
                exe.display(),
                model_dir.display(),
                quant_dir
            );
        }
        let mut cmd = Command::new(&exe);
        cmd.arg("tts")
            .arg("--model-dir")
            .arg(model_dir)
            .arg("--addr")
            .arg(format!("127.0.0.1:{port}"));
        if !mili {
            cmd.arg("--quant").arg(quant_dir);
            cmd.arg("--gpu");
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("spawn ai00-engine tts: {e}"))?;
        crate::llama_server_manager::bind_std_child_to_kill_on_close_job(&child);
        let (tx, rx) = std::sync::mpsc::channel();
        let stderr = child.stderr.take().expect("piped TTS stderr");
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            if mili {
                let _ = tx.send(true);
            } else {
                let _ = tx.send(gpu_ready(&mut reader));
            }
            // Drain remaining diagnostics so the engine never blocks on a full pipe.
            let _ = std::io::copy(&mut reader, &mut std::io::sink());
        });
        let deadline = Instant::now() + Duration::from_secs(240);
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                return Err(format!("ai00-engine tts exited early: {status}"));
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err("ai00-engine tts not ready after 240s".to_string());
            }
            if health(port) {
                if !mili && rx.recv_timeout(Duration::from_secs(2)) != Ok(true) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("TTS requires GPU for talker, predictor and code2wav. GPU placement not confirmed.".into());
                }
                log::info!("[TTS] native engine ready on 127.0.0.1:{port}");
                return Ok(Self { child, port });
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    /// POST `/v1/tts`; when `stream` is true the chunked response is parsed incrementally and every f32 chunk is
    /// forwarded to `on_chunk`. Returns the concatenated samples.
    fn synthesize(
        &mut self,
        req: &serde_json::Value,
        stream: bool,
        mut on_chunk: Option<&mut dyn FnMut(Vec<f32>)>,
    ) -> Result<Vec<f32>, String> {
        let body = req.to_string();
        let mut stream_sock = TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", self.port).parse().unwrap(),
            Duration::from_secs(3),
        )
        .map_err(|e| format!("connect TTS engine: {e}"))?;
        let _ = stream_sock.set_write_timeout(Some(Duration::from_secs(30)));
        let _ = stream_sock.set_read_timeout(None);
        let head = format!(
            "POST /v1/tts HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            self.port,
            body.len()
        );
        stream_sock
            .write_all(head.as_bytes())
            .map_err(|e| format!("TTS request write: {e}"))?;
        stream_sock
            .write_all(body.as_bytes())
            .map_err(|e| format!("TTS request body: {e}"))?;
        stream_sock.flush().ok();
        let mut reader = BufReader::new(stream_sock);
        let mut status_line = String::new();
        reader
            .read_line(&mut status_line)
            .map_err(|e| format!("TTS response read: {e}"))?;
        let status: u16 = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let mut chunked = false;
        loop {
            let mut line = String::new();
            if reader
                .read_line(&mut line)
                .map_err(|e| format!("TTS headers: {e}"))?
                == 0
            {
                break;
            }
            let l = line.trim_end_matches(['\r', '\n']);
            if l.is_empty() {
                break;
            }
            if l.to_ascii_lowercase().starts_with("transfer-encoding:")
                && l.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
        }
        if status != 200 {
            let mut rest = Vec::new();
            let _ = reader.read_to_end(&mut rest);
            let msg = serde_json::from_slice::<serde_json::Value>(&rest)
                .ok()
                .and_then(|v| v["error"].as_str().map(str::to_string))
                .unwrap_or_else(|| String::from_utf8_lossy(&rest).into_owned());
            return Err(format!("TTS engine error {status}: {msg}"));
        }
        let mut full: Vec<f32> = Vec::new();
        if stream && chunked {
            loop {
                let mut line = String::new();
                let n = reader
                    .read_line(&mut line)
                    .map_err(|e| format!("TTS chunk header: {e}"))?;
                if n == 0 {
                    break;
                }
                let hex = line.trim();
                if hex.is_empty() {
                    continue;
                }
                let size = usize::from_str_radix(hex, 16)
                    .map_err(|_| format!("bad chunk size {hex:?}"))?;
                if size == 0 {
                    let mut tail = [0u8; 2];
                    let _ = reader.read_exact(&mut tail);
                    break;
                }
                let mut buf = vec![0u8; size];
                reader
                    .read_exact(&mut buf)
                    .map_err(|e| format!("TTS chunk body: {e}"))?;
                let mut crlf = [0u8; 2];
                let _ = reader.read_exact(&mut crlf);
                let samples = parse_pcm(&buf);
                if let Some(cb) = on_chunk.as_deref_mut() {
                    cb(samples.clone());
                }
                full.extend_from_slice(&samples);
            }
        } else {
            let mut rest = Vec::new();
            reader
                .read_to_end(&mut rest)
                .map_err(|e| format!("TTS response body: {e}"))?;
            full = parse_pcm(&rest);
        }
        Ok(full)
    }
}

impl Drop for NativeTts {
    fn drop(&mut self) {
        crate::vram_planner::release("tts", self.child.id());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct TtsEngine {
    speakers: HashMap<String, VoiceFile>,
    default_voice_id: String,
    mili: bool,
    model_dir: PathBuf,
    max_steps: usize,
    sampler_config: SamplerConfig,
    native: NativeTts,
    meter: crate::vram_planner::Meter,
}

pub(crate) async fn ensure_presets(model_dir: &Path) -> Result<(), String> {
    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = INSTALL.lock().await;
    let dest = model_dir.join("preset_speakers");
    if VoiceFile::load(dest.join("female_youth/0024.json")).is_ok()
        || !super::scan_preset_speakers(&dest).is_empty()
    {
        return Ok(());
    }
    std::fs::create_dir_all(model_dir).map_err(|e| e.to_string())?;
    log::info!("[TTS] No local voices, installing preset_speakers.zip");
    const FILE: &str = "tts/Qwen3-TTS-1.7B/shared/preset_speakers.zip";
    let tmp = tempfile::tempdir_in(model_dir).map_err(|e| e.to_string())?;
    let archive = tmp.path().join("voices.zip");
    let urls = ["hf-mirror.com", "huggingface.co"]
        .map(|host| format!("https://{host}/cgisky/ai00-x-gguf/resolve/main/{FILE}"));
    crate::channels::download_urls(
        &urls,
        "preset_speakers.zip",
        15_213_698,
        "59048cbbb5a2c0388856a6013adf2c5bef36cbcb951fcf28a0395749043326a5",
        &archive,
        |_| {},
    )
    .await?;
    crate::components::unpack(&archive, tmp.path()).map_err(|e| e.to_string())?;
    let source = tmp.path().join("preset_speakers");
    VoiceFile::load(source.join("female_youth/0024.json"))?;
    if !dest.exists() || std::fs::read_dir(&dest).is_ok_and(|mut entries| entries.next().is_none())
    {
        if dest.exists() {
            std::fs::remove_dir(&dest).map_err(|e| e.to_string())?;
        }
        return std::fs::rename(source, dest).map_err(|e| e.to_string());
    }
    // 保留已有目录中的自定义文件，只补一个可用的默认音色。
    let default = source.join("female_youth/0024.json");
    let mut output = tempfile::NamedTempFile::new_in(&dest).map_err(|e| e.to_string())?;
    let mut input = std::fs::File::open(default).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
    output
        .persist_noclobber(dest.join("ai00-default.json"))
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn select_voice<'a>(
    voices: &'a HashMap<String, VoiceFile>,
    id: &str,
    default_id: &str,
) -> Result<&'a VoiceFile, String> {
    voices
        .get(id)
        .or_else(|| voices.values().find(|v| v.name.as_deref() == Some(id)))
        .or_else(|| voices.get(default_id))
        .or_else(|| voices.values().next())
        .ok_or_else(|| "TTS: no usable voice (mili preset_speakers missing?)".to_string())
}

#[cfg(test)]
#[path = "../../test/tts_speakers.rs"]
mod speaker_tests;

impl TtsEngine {
    pub async fn new(
        model_dir: impl AsRef<Path>,
        quant: &str,
        engine_pref: Option<&str>,
    ) -> Result<Self, String> {
        let model_dir = model_dir.as_ref();
        let pref = engine_pref
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty());
        let mili = match pref.as_deref() {
            Some("mili") => {
                if !mili_present(model_dir) {
                    return Err(
                        "mili-tts 模型未下载（缺少 tts/mili 主干），请先在 设置 → 语音模型 中下载"
                            .to_string(),
                    );
                }
                true
            }
            Some("qwen") => {
                if !legacy_qwen_present(model_dir) {
                    return Err(
                        "Qwen3-TTS 模型未下载，请先在 设置 → 语音模型 中下载 Qwen3-TTS 模型"
                            .to_string(),
                    );
                }
                false
            }
            Some(other) => return Err(format!("未知 TTS 引擎: {other}")),
            // 自动模式：优先 mili，旧安装只有 Qwen 模型时沿用 Qwen。
            None => mili_present(model_dir),
        };
        let _guard = crate::vram_planner::VOICE_LOAD.lock().await;
        let (native, meter) = if mili {
            crate::vram_planner::tts_local(model_dir, "mili", || {
                NativeTts::start(model_dir, "mili", true).map(|engine| {
                    let pid = engine.child.id();
                    (engine, pid)
                })
            })
            .map_err(|e| {
                log::error!("[TTS] mili-tts sidecar unavailable: {e}");
                format!("mili-tts sidecar unavailable: {e}")
            })?
        } else {
            crate::vram_planner::tts(model_dir, quant, || {
                NativeTts::start(model_dir, quant, false).map(|engine| {
                    let pid = engine.child.id();
                    (engine, pid)
                })
            })
            .map_err(|e| {
                log::error!("[TTS] native ai00-engine TTS unavailable: {e}");
                format!("native ai00-engine TTS unavailable: {e}")
            })?
        };
        drop(_guard);
        let mut engine = Self {
            speakers: HashMap::new(),
            default_voice_id: DEFAULT_SPEAKER_ID.to_string(),
            mili,
            model_dir: model_dir.to_path_buf(),
            max_steps: 512,
            sampler_config: SamplerConfig::default(),
            native,
            meter,
        };
        if mili {
            for raw in fetch_voices(engine.native.port)? {
                let real_id = raw["id"].as_str().unwrap_or("").trim().to_ascii_lowercase();
                if real_id.is_empty() {
                    continue;
                }
                let engine_name = raw["name"]
                    .as_str()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .map(str::to_string);
                let (ui_id, meta_name, gender, age, description) = match mili_voice_meta(&real_id) {
                    Some((ui_id, name, gender, age, description)) => (
                        ui_id.to_string(),
                        Some(name.to_string()),
                        Some(gender.to_string()),
                        Some(age.to_string()),
                        Some(description.to_string()),
                    ),
                    None => (
                        real_id.clone(),
                        None,
                        None,
                        None,
                        Some(MILI_DESC.to_string()),
                    ),
                };
                let mut voice = VoiceFile::new(String::new(), Vec::new(), Vec::new());
                voice.id = Some(real_id.clone());
                voice.name = Some(meta_name.or(engine_name).unwrap_or_else(|| real_id.clone()));
                voice.gender = gender;
                voice.age = age;
                voice.description = description;
                if raw["default"].as_bool() == Some(true) || ui_id == MILI_DEFAULT_UI_ID {
                    engine.default_voice_id = ui_id.clone();
                }
                engine.speakers.insert(ui_id, voice);
            }
            if engine.speakers.is_empty() {
                return Err("mili-tts returned no voices".to_string());
            }
            if !engine.speakers.contains_key(&engine.default_voice_id) {
                engine.default_voice_id =
                    engine.speakers.keys().next().cloned().unwrap_or_default();
            }
            return Ok(engine);
        }
        let speakers_dir = model_dir.join("preset_speakers");
        let speakers_dir = if speakers_dir.exists() {
            speakers_dir
        } else {
            PathBuf::from("speakers")
        };
        if speakers_dir.exists() {
            engine.load_speakers(&speakers_dir)?;
        }
        if engine.speakers.is_empty() {
            ensure_presets(model_dir).await?;
            engine.load_speakers(model_dir.join("preset_speakers"))?;
            engine.get_speaker("female_youth/0024")?;
        }
        Ok(engine)
    }

    pub fn set_max_steps(&mut self, steps: usize) {
        self.max_steps = steps;
    }

    pub fn set_sampler_config(&mut self, config: SamplerConfig) {
        self.sampler_config = config;
    }

    pub fn get_sampler_config(&self) -> &SamplerConfig {
        &self.sampler_config
    }

    pub fn get_sampler_config_mut(&mut self) -> &mut SamplerConfig {
        &mut self.sampler_config
    }

    pub fn get_speakers_map(&self) -> &HashMap<String, VoiceFile> {
        &self.speakers
    }

    pub fn get_speakers_list(&self) -> Vec<SpeakerInfo> {
        self.speakers
            .iter()
            .map(|(id, v)| SpeakerInfo {
                id: id.clone(),
                name: v.name.clone(),
                gender: v.gender.clone(),
                age: v.age.clone(),
                description: v.description.clone(),
            })
            .collect()
    }

    pub fn delete_speaker(&mut self, speaker_id: &str) -> Result<(), String> {
        if self.mili {
            return Err("mili-tts 内置音色不支持删除".to_string());
        }
        let speakers_dir = self.model_dir.join("preset_speakers");
        let path = if speaker_id.contains('/') {
            let parts: Vec<&str> = speaker_id.splitn(2, '/').collect();
            speakers_dir
                .join(parts[0])
                .join(format!("{}.json", parts[1]))
        } else {
            speakers_dir.join(format!("{}.json", speaker_id))
        };
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        self.speakers.remove(speaker_id);
        Ok(())
    }

    pub fn update_speaker_meta(
        &mut self,
        speaker_id: &str,
        name: Option<String>,
        gender: Option<String>,
        age: Option<String>,
    ) -> Result<String, String> {
        if self.mili {
            return Err("mili-tts 内置音色不支持修改".to_string());
        }
        let speakers_dir = self.model_dir.join("preset_speakers");
        let voice = self
            .speakers
            .get_mut(speaker_id)
            .ok_or_else(|| format!("Speaker not found: {}", speaker_id))?;
        if let Some(n) = name {
            voice.name = Some(n);
        }
        if let Some(a) = age {
            voice.age = Some(a);
        }
        let new_gender = gender.as_deref();
        let needs_move = new_gender.is_some() && speaker_id.contains('/');
        let old_dir = if speaker_id.contains('/') {
            speaker_id.split('/').next().unwrap_or("")
        } else {
            ""
        };
        let new_dir = new_gender.unwrap_or(old_dir);
        if needs_move && old_dir != new_dir {
            let stem = speaker_id
                .split_once('/')
                .map(|x| x.1)
                .unwrap_or(speaker_id);
            let old_path = speakers_dir.join(old_dir).join(format!("{}.json", stem));
            let new_dir_path = speakers_dir.join(new_dir);
            std::fs::create_dir_all(&new_dir_path).map_err(|e| e.to_string())?;
            let new_path = new_dir_path.join(format!("{}.json", stem));
            if old_path.exists() {
                std::fs::rename(&old_path, &new_path).map_err(|e| e.to_string())?;
            }
            voice.gender = Some(new_dir.to_string());
            let new_id = format!("{}/{}", new_dir, stem);
            let removed = self.speakers.remove(speaker_id);
            if let Some(v) = removed {
                self.speakers.insert(new_id.clone(), v);
            }
            let voice = self.speakers.get_mut(&new_id).unwrap();
            voice.save(&new_path)?;
            Ok(new_id)
        } else {
            if let Some(g) = gender {
                voice.gender = Some(g);
            }
            let path = if speaker_id.contains('/') {
                let parts: Vec<&str> = speaker_id.splitn(2, '/').collect();
                speakers_dir
                    .join(parts[0])
                    .join(format!("{}.json", parts[1]))
            } else {
                speakers_dir.join(format!("{}.json", speaker_id))
            };
            voice.save(&path)?;
            Ok(speaker_id.to_string())
        }
    }

    pub fn load_speakers(&mut self, speakers_dir: impl AsRef<Path>) -> Result<(), String> {
        let speakers_dir = speakers_dir.as_ref();
        let entries = std::fs::read_dir(speakers_dir).map_err(|e| e.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.is_dir() {
                let dir_name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("unknown");
                let sub_entries = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
                for sub_entry in sub_entries {
                    let sub_entry = sub_entry.map_err(|e| e.to_string())?;
                    let sub_path = sub_entry.path();
                    if sub_path.extension().and_then(|s| s.to_str()) == Some("json") {
                        if let Ok(mut voice) = VoiceFile::load(&sub_path) {
                            let stem = sub_path
                                .file_stem()
                                .and_then(|s| s.to_str())
                                .unwrap_or("unknown");
                            let id = format!("{}/{}", dir_name, stem);
                            voice.id = Some(id.clone());
                            self.speakers.insert(id, voice);
                        }
                    }
                }
            } else if path.extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(mut voice) = VoiceFile::load(&path) {
                    let id = path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("unknown")
                        .to_string();
                    voice.id = Some(id.clone());
                    self.speakers.insert(id, voice);
                }
            }
        }
        Ok(())
    }

    pub fn get_speaker(&self, id_or_name: &str) -> Result<&VoiceFile, String> {
        select_voice(&self.speakers, id_or_name, &self.default_voice_id)
    }

    pub fn generate_with_voice(
        &mut self,
        text: &str,
        voice: &VoiceFile,
        instruct: Option<&str>,
    ) -> Result<AudioSample, String> {
        self.generate_with_voice_streaming(text, voice, instruct, None)
    }

    pub fn generate_with_voice_streaming(
        &mut self,
        text: &str,
        voice: &VoiceFile,
        instruct: Option<&str>,
        stream_tx: Option<std::sync::mpsc::Sender<Vec<f32>>>,
    ) -> Result<AudioSample, String> {
        let normalized = normalize_text(text);
        if normalized.is_empty() || !normalized.chars().any(|c| c.is_alphanumeric()) {
            return Err("Text is empty or contains only punctuation".to_string());
        }
        let cfg = &self.sampler_config;
        let req = if self.mili {
            let speaker = voice
                .id
                .as_deref()
                .ok_or_else(|| "mili voice id missing".to_string())?;
            json!({
                "text": normalized,
                "speaker": speaker,
                "stream": stream_tx.is_some(),
            })
        } else {
            json!({
                "text": normalized,
                "instruct": instruct,
                "voice": {
                    "ref_text": voice.ref_text,
                    "audio_codes": voice.audio_codes,
                    "speaker_embedding": voice.speaker_embedding,
                },
                "seed": cfg.seed,
                "sub_seed": cfg.sub_seed,
                "temperature": cfg.temperature,
                "top_k": cfg.top_k.max(0) as usize,
                "top_p": cfg.top_p,
                "min_p": cfg.min_p,
                "repeat_penalty": cfg.repeat_penalty,
                "frequency_penalty": cfg.frequency_penalty,
                "presence_penalty": cfg.presence_penalty,
                "penalty_last_n": cfg.penalty_last_n as i32,
                "stream": stream_tx.is_some(),
            })
        };
        let mut cb = |samples: Vec<f32>| {
            if let Some(tx) = &stream_tx {
                let _ = tx.send(samples);
            }
        };
        let start = Instant::now();
        let samples = self
            .native
            .synthesize(&req, stream_tx.is_some(), Some(&mut cb))?;
        self.meter.call(start, samples.len());
        Ok(AudioSample {
            samples,
            sample_rate: 24000,
            channels: 1,
        })
    }
}

#[cfg(test)]
mod gpu_tests {
    #[test]
    fn rejects_cpu_fallback_or_unconfirmed_placement() {
        let ready = |models: &str, decoder: &str| {
            super::gpu_ready(format!("[00:01] TTS talker/predictor loaded (gpu={models}, sampling=gpu/gpu)\nTTS on-GPU code2wav: {decoder}\n").as_bytes())
        };
        assert!(ready("true/true", "true"));
        assert!(!ready("true/false", "true"));
        assert!(!ready("false/true", "true"));
        assert!(!ready("true/true", "false"));
        assert!(!super::gpu_ready(&b"ok\n"[..]));
    }
}
