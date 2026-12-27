//! 灵动岛助手回复情绪：RWKV-7 0.1B mean-hidden + 冻结线性头。
//!
//! 与文字意图共用骨干，但使用独立的提示词与头文件（8 类）：
//! neutral / happy / excited / curious / thinking / concerned / sad / surprised。
//! 训练脚本见 `client/scripts/jev/train_rwkv_emotion_head.py`。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::engine;

const LABELS: [&str; 8] = [
    "neutral",
    "happy",
    "excited",
    "curious",
    "thinking",
    "concerned",
    "sad",
    "surprised",
];
const MAX_PAYLOAD_BYTES: usize = 16_384;
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmotionGuess {
    pub label: String,
    pub probabilities: BTreeMap<String, f32>,
    pub latency_ms: u64,
    pub text_tokens: usize,
}

use super::Head;

static HEAD: Mutex<Option<std::sync::Arc<Head>>> = Mutex::new(None);

fn head_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("AI00_X_ISLAND_EMOTION_HEAD") {
        let path = PathBuf::from(path);
        return path.is_file().then_some(path);
    }
    let path = crate::runtime::get_models_dir()
        .join("jev")
        .join("emotion-head.json");
    path.is_file().then_some(path)
}

pub fn configured() -> bool {
    engine::configured() && head_path().is_some()
}

fn load_head() -> Result<std::sync::Arc<Head>, String> {
    let mut slot = HEAD.lock().map_err(|_| "情绪头锁已损坏")?;
    if let Some(head) = &*slot {
        return Ok(head.clone());
    }
    let path = head_path().ok_or("灵动岛情绪头未安装")?;
    let bytes = std::fs::read(&path).map_err(|e| format!("读取情绪头失败: {e}"))?;
    let head = std::sync::Arc::new(super::parse_head(&bytes, &LABELS, false)?);
    *slot = Some(head.clone());
    Ok(head)
}

fn validate_payload(payload: &str) -> Result<(), String> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err("情绪输入过长".to_string());
    }
    let value: serde_json::Value =
        serde_json::from_str(payload).map_err(|e| format!("情绪输入不是合法 JSON: {e}"))?;
    let text = value
        .get("text")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if text.trim().is_empty() {
        return Err("情绪输入缺少 text".to_string());
    }
    Ok(())
}

/// 对助手回复文本做 8 类情绪分类。模型未加载时返回错误，由前端保持原表情。
pub async fn classify_reply(payload: &str) -> Result<EmotionGuess, String> {
    validate_payload(payload)?;
    let head = load_head()?;
    if !engine::configured() {
        return Err("JEV 0.1B 情绪模型未安装".to_string());
    }
    let started = Instant::now();
    let mut body = engine::infer(
        "emotion",
        payload,
        &[("emotion", Some(head.as_ref()))],
        false,
    )
    .await?;
    body["latency_ms"] = serde_json::json!(started.elapsed().as_millis() as u64);
    let guess: EmotionGuess =
        serde_json::from_value(body).map_err(|e| format!("JEV 情绪响应异常: {e}"))?;
    log::info!(
        "[jev] emotion={} confidence={:.3} text_tokens={} latency={}ms",
        guess.label,
        guess
            .probabilities
            .get(&guess.label)
            .copied()
            .unwrap_or(0.0),
        guess.text_tokens,
        guess.latency_ms
    );
    Ok(guess)
}
