//! 软件管理（pkgmgr）共享数据类型。

use serde::{Deserialize, Serialize};

/// 一个软件源后端的可用性信息。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendInfo {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub version: Option<String>,
    pub detail: Option<String>,
}

/// 已安装软件条目（注册表与包管理器合并后的统一模型）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPackage {
    /// 稳定主键：`reg:<scope>:<arch>:<子键名>` 或 `winget:<包 id>`。
    pub id: String,
    pub name: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub install_date: Option<String>,
    pub size_bytes: Option<u64>,
    /// registry | winget
    pub source: String,
    /// machine | user | unknown
    pub scope: String,
    pub install_location: Option<String>,
    /// 图标来源路径（exe 走图标提取；.ico/.png 等直接读取）。
    pub icon_path: Option<String>,
    pub winget_id: Option<String>,
    pub available_version: Option<String>,
    /// winget | registry-quiet | registry | none
    pub uninstall_kind: String,
    /// 卸载命令预览（确认弹窗展示用）。
    pub uninstall_preview: Option<String>,
    pub can_uninstall: bool,
    /// 系统组件或 Ai00-X 自身：禁止卸载。
    pub protected: bool,
    /// 注册表残留：卸载程序文件已不存在（可清理注册表项）。
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledListResponse {
    pub packages: Vec<InstalledPackage>,
    pub backends: Vec<BackendInfo>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ListInstalledRequest {
    /// true 时忽略缓存重新枚举。
    pub refresh: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallRequest {
    pub package_ids: Vec<String>,
    /// `silent`（默认，静默优先）| `interactive`（交互式）
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallStartResponse {
    pub op_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelOperationRequest {
    pub op_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupRegistryRequest {
    pub package_id: String,
}

/// 卸载操作事件（`pkgmgr://operation`）：`phase` 为 queued / running / succeeded /
/// failed / cancelled / finished（finished 为整批操作结束信号）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationEvent {
    pub op_id: String,
    pub package_id: String,
    pub package_name: String,
    pub phase: String,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub command_preview: Option<String>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationRecord {
    pub op_id: String,
    pub package_id: String,
    pub package_name: String,
    pub phase: String,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub command_preview: Option<String>,
    pub started_at_ms: u64,
    pub finished_at_ms: Option<u64>,
}
