//! 非 Windows 平台占位（macOS / Linux 后端规划于 M4）。

use super::types::{BackendInfo, InstalledListResponse};

pub(crate) fn backends() -> Vec<BackendInfo> {
    Vec::new()
}

pub(crate) fn list_installed() -> InstalledListResponse {
    InstalledListResponse {
        packages: Vec::new(),
        backends: Vec::new(),
        warnings: vec!["当前平台尚未接入软件管理后端（macOS / Linux 适配规划于 M4）".to_string()],
    }
}
