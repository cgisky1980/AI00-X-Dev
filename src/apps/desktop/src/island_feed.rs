//! 灵动岛外部消息源 feed 通道。
//!
//! 为后续消息源（微信 / QQ / 邮件等，参考 fly-island 的聚合思路）预留统一入口：
//! 外部模块或插件调用 `island_feed_push` 推入一条消息，Rust 侧转发为 `island_feed`
//! 事件；overlay 窗口里的灵动岛把它转成 islandNoticeStore 通知（进入待办行与通知列表）。

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// 外部消息源推入的 feed 项。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandFeedRequest {
    /// 来源标识（如 wechat / qq / mail）。
    pub source: String,
    pub title: String,
    pub message: String,
    /// info | warning | error，缺省 info。
    #[serde(default)]
    pub tone: Option<String>,
    /// 自动消失秒数，缺省 8 秒；0 表示常驻。
    #[serde(default)]
    pub duration_secs: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IslandFeedEvent {
    source: String,
    title: String,
    message: String,
    tone: String,
    duration_secs: u32,
}

#[tauri::command]
pub fn island_feed_push(app: AppHandle, request: IslandFeedRequest) -> Result<(), String> {
    let title = request.title.trim();
    let message = request.message.trim();
    if title.is_empty() && message.is_empty() {
        return Err("island feed title and message are both empty".into());
    }
    let tone = match request.tone.as_deref() {
        Some("warning") => "warning",
        Some("error") => "error",
        _ => "info",
    };
    let event = IslandFeedEvent {
        source: request.source.trim().to_string(),
        title: title.to_string(),
        message: message.to_string(),
        tone: tone.to_string(),
        duration_secs: request.duration_secs.unwrap_or(8),
    };
    app.emit("island_feed", &event)
        .map_err(|error| format!("emit island_feed failed: {error}"))
}
