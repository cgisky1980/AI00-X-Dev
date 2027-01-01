//! Native ASR via the `ai00-engine asr` sidecar: TinyASR (CPU, default when a `.tzf` language pack is
//! installed under `models/asr`) or legacy Qwen3-ASR GGUF.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub struct NativeAsr {
    child: Child,
    port: u16,
}

/// TinyASR language packs present under `model_dir`: top-level `*.tzf` / `*.tzf.gz` file stems, sorted
/// (e.g. `zh`, `en-es-it-pt`). Mirrors the engine's TinyASR detection.
pub fn tinyasr_packs(model_dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(model_dir) else {
        return Vec::new();
    };
    let mut packs: Vec<String> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter_map(|p| {
            let name = p.file_name()?.to_str()?.to_ascii_lowercase();
            let stem = name
                .strip_suffix(".tzf.gz")
                .or_else(|| name.strip_suffix(".tzf"))?;
            (!stem.is_empty()).then(|| stem.to_string())
        })
        .collect();
    packs.sort();
    packs.dedup();
    packs
}

/// Whether `model_dir` holds a TinyASR pack: the engine then runs the CPU TinyASR backend (`--gpu` ignored,
/// no VRAM reserved).
pub fn tinyasr_present(model_dir: &Path) -> bool {
    !tinyasr_packs(model_dir).is_empty()
}

/// Whether TinyASR can actually run from `model_dir`: at least one language pack plus the Silero VAD ONNX the
/// recognizer requires (`silero_vad.onnx` / `silero_vad.onnx.gz`).
pub fn tinyasr_ready(model_dir: &Path) -> bool {
    if !tinyasr_present(model_dir) {
        return false;
    }
    let Ok(entries) = std::fs::read_dir(model_dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        if !path.is_file() {
            return false;
        }
        let Some(name) = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_ascii_lowercase)
        else {
            return false;
        };
        name.starts_with("silero") && (name.ends_with(".onnx") || name.ends_with(".onnx.gz"))
    })
}

/// Whether `model_dir` holds a legacy Qwen3-ASR GGUF (`Qwen3-ASR-*.gguf` + its `mmproj-*.gguf`).
pub fn qwen_present(model_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(model_dir) else {
        return false;
    };
    let names: Vec<String> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter_map(|p| p.file_name()?.to_str().map(str::to_ascii_lowercase))
        .collect();
    let text = names
        .iter()
        .any(|n| n.ends_with(".gguf") && !n.starts_with("mmproj") && n.contains("qwen3-asr"));
    let mmproj = names
        .iter()
        .any(|n| n.ends_with(".gguf") && n.starts_with("mmproj") && n.contains("qwen3-asr"));
    text && mmproj
}

fn pick_port() -> Result<u16, String> {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("cannot bind a local port: {e}"))?
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| format!("local_addr: {e}"))
}

fn http(
    port: u16,
    method: &str,
    path: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(u16, Vec<u8>), String> {
    let mut stream = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}")
            .parse()
            .map_err(|e| format!("addr: {e}"))?,
        Duration::from_secs(2),
    )
    .map_err(|e| format!("connect ASR engine: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(600)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(head.as_bytes())
        .map_err(|e| format!("ASR request write: {e}"))?;
    stream
        .write_all(body)
        .map_err(|e| format!("ASR request body: {e}"))?;
    stream.flush().ok();
    let mut resp = Vec::new();
    stream
        .read_to_end(&mut resp)
        .map_err(|e| format!("ASR response read: {e}"))?;
    let split = resp
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "malformed ASR response".to_string())?;
    let head_txt = String::from_utf8_lossy(&resp[..split]);
    let status = head_txt
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    Ok((status, resp[split + 4..].to_vec()))
}

impl NativeAsr {
    pub(super) fn pid(&self) -> u32 {
        self.child.id()
    }
    /// `engine` is the selected backend (`tinyasr` / `qwen`), passed to the sidecar as `AI00_ASR_ENGINE`.
    pub fn load(model_dir: &Path, use_gpu: bool, engine: &str) -> Result<Self, String> {
        let exe = crate::llama_server_manager::find_engine_exe()
            .ok_or_else(|| "ai00-engine executable not found".to_string())?;
        let port = pick_port()?;
        log::info!(
            "[ASR] starting native ai00-engine: {} asr --model-dir {} (engine={}, gpu={})",
            exe.display(),
            model_dir.display(),
            engine,
            use_gpu
        );
        let mut cmd = Command::new(&exe);
        cmd.arg("asr")
            .arg("--model-dir")
            .arg(model_dir)
            .arg("--addr")
            .arg(format!("127.0.0.1:{port}"));
        cmd.env("AI00_ASR_ENGINE", engine);
        if use_gpu {
            cmd.arg("--gpu");
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("spawn ai00-engine asr: {e}"))?;
        crate::llama_server_manager::bind_std_child_to_kill_on_close_job(&child);
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                return Err(format!("ai00-engine asr exited early: {status}"));
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err("ai00-engine asr not ready after 180s".to_string());
            }
            if let Ok((200, body)) = http(port, "GET", "/health", "application/json", &[]) {
                if body.windows(2).any(|w| w == b"ok") {
                    log::info!("[ASR] native engine ready on 127.0.0.1:{port}");
                    return Ok(Self { child, port });
                }
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    pub fn decode(&mut self, audio_16k: &[f32], language: Option<&str>) -> Result<String, String> {
        if audio_16k.is_empty() {
            return Err("empty audio".to_string());
        }
        let mut body = Vec::with_capacity(audio_16k.len() * 4);
        for &s in audio_16k {
            body.extend_from_slice(&s.to_le_bytes());
        }
        let q = language
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|l| format!("?language={}", url_encode(l)))
            .unwrap_or_default();
        let (status, resp) = http(
            self.port,
            "POST",
            &format!("/v1/asr{q}"),
            "application/octet-stream",
            &body,
        )?;
        let v: serde_json::Value = serde_json::from_slice(&resp)
            .map_err(|e| format!("ASR response JSON: {e}: {}", String::from_utf8_lossy(&resp)))?;
        if status != 200 {
            return Err(format!(
                "ASR engine error {status}: {}",
                v["error"].as_str().unwrap_or("unknown")
            ));
        }
        Ok(v["text"].as_str().unwrap_or("").to_string())
    }
}

impl Drop for NativeAsr {
    fn drop(&mut self) {
        crate::vram_planner::release("asr", self.child.id());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ai00-x-asr-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn detects_tinyasr_packs_and_legacy_qwen() {
        let dir = temp_dir("detect");
        assert!(!tinyasr_present(&dir));
        assert!(tinyasr_packs(&dir).is_empty());
        std::fs::write(dir.join("zh.tzf.gz"), b"z").unwrap();
        std::fs::write(dir.join("en-es-it-pt.tzf"), b"e").unwrap();
        std::fs::write(dir.join("silero_vad.onnx.gz"), b"v").unwrap();
        assert!(tinyasr_present(&dir));
        assert_eq!(
            tinyasr_packs(&dir),
            vec!["en-es-it-pt".to_string(), "zh".to_string()]
        );
        assert!(!qwen_present(&dir));
        std::fs::write(dir.join("Qwen3-ASR-0.6B-Q8_0.gguf"), b"q").unwrap();
        assert!(!qwen_present(&dir), "needs the mmproj too");
        std::fs::write(dir.join("mmproj-Qwen3-ASR-0.6B-Q8_0.gguf"), b"m").unwrap();
        assert!(qwen_present(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tinyasr_detection_is_case_insensitive() {
        let dir = temp_dir("case");
        std::fs::write(dir.join("ZH.TZF.GZ"), b"z").unwrap();
        assert_eq!(tinyasr_packs(&dir), vec!["zh".to_string()]);
        assert!(!tinyasr_ready(&dir), "needs the Silero VAD too");
        std::fs::write(dir.join("silero_vad.onnx.gz"), b"v").unwrap();
        assert!(tinyasr_ready(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
