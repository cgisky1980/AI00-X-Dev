//! Windows Dock 底栏后端（仅 Windows 生效）。
//!
//! 参考 LucDock 的 DockWindow 能力，用 Rust + Win32 原生实现客户端 overlay 层 Dock 所需的
//! 后端接口：运行中顶层窗口枚举（按应用聚合由前端完成）、按窗口激活/最小化/关闭、
//! 应用图标提取、前台全屏/最大化判定（自动隐身用）以及开始菜单应用目录。
//!
//! 非 Windows 平台命令返回空列表 / 错误，前端按平台门控不渲染 Dock。

use serde::Serialize;

/// 一个可进入 Dock 的运行中顶层窗口。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockWindowItem {
    /// 十六进制 HWND（如 "0x1A2B"）。
    pub hwnd: String,
    pub pid: u32,
    /// 进程可执行文件名（如 `chrome.exe`）。
    pub process_name: String,
    /// 进程完整路径；读取失败时为 None。
    pub exe_path: Option<String>,
    /// 版本资源解析出的友好应用名（FileDescription / ProductName 回退）。
    pub display_name: String,
    pub title: String,
    pub class_name: String,
    pub is_minimized: bool,
    pub is_foreground: bool,
}

/// 前台窗口占用屏幕的状态（Dock 自动隐身判定）。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockScreenState {
    /// 前台窗口铺满整个显示器（全屏游戏/视频）。
    pub fullscreen: bool,
    /// 前台窗口最大化占满工作区（最大化窗口，Dock 贴底唤出）。
    pub maximized: bool,
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// 列出当前可进入 Dock 的运行中顶层窗口（按 Z 序从前往后）。
#[tauri::command]
pub async fn dock_list_windows() -> Result<Vec<DockWindowItem>, String> {
    tokio::task::spawn_blocking(list_windows)
        .await
        .map_err(|error| format!("dock list windows task failed: {error}"))
}

/// 激活（切换到前台）指定窗口；最小化则先还原。
#[tauri::command]
pub async fn dock_activate_window(hwnd: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || activate_window(&hwnd))
        .await
        .map_err(|error| format!("dock activate task failed: {error}"))?
}

/// 最小化指定窗口。
#[tauri::command]
pub async fn dock_minimize_window(hwnd: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || minimize_window(&hwnd))
        .await
        .map_err(|error| format!("dock minimize task failed: {error}"))?
}

/// 关闭指定窗口（发送 WM_CLOSE，不强制杀进程）。
#[tauri::command]
pub async fn dock_close_window(hwnd: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || close_window(&hwnd))
        .await
        .map_err(|error| format!("dock close task failed: {error}"))?
}

/// 提取应用图标（`data:image/png;base64,...`）；`.lnk` 会先解析目标 exe。
#[tauri::command]
pub async fn dock_app_icon(path: String) -> Option<String> {
    tokio::task::spawn_blocking(move || app_icon(&path))
        .await
        .unwrap_or(None)
}

/// 前台窗口是否全屏 / 最大化（Dock 自动隐身判定）。
#[tauri::command]
pub async fn dock_screen_state() -> Result<DockScreenState, String> {
    tokio::task::spawn_blocking(screen_state)
        .await
        .map_err(|error| format!("dock screen state task failed: {error}"))
}

/// 开始菜单 + 桌面快捷方式应用目录（供 Dock 应用启动面板与固定项使用）。
#[tauri::command]
pub async fn dock_list_apps() -> Result<Vec<crate::island_launch::LaunchTarget>, String> {
    tokio::task::spawn_blocking(crate::island_launch::catalog::start_menu_apps)
        .await
        .map_err(|error| format!("dock list apps task failed: {error}"))
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::{c_void, OsString};
    use std::path::Path;

    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetClassNameW, GetForegroundWindow, GetTopWindow, GetWindow,
        GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, IsZoomed, PostMessageW,
        SetForegroundWindow, ShowWindow, SwitchToThisWindow, GWL_EXSTYLE, GW_HWNDNEXT, GW_OWNER,
        SW_MINIMIZE, SW_RESTORE, SW_SHOW, WM_CLOSE, WS_EX_TOOLWINDOW,
    };

    use super::{DockScreenState, DockWindowItem};

    /// Dock 最多保留的窗口数（同应用多窗口都保留，供聚合与预览）。
    const MAX_DOCK_WINDOWS: usize = 80;
    /// Z 序遍历上限，避免异常桌面环境死循环。
    const MAX_SCAN_WINDOWS: usize = 4000;
    /// 全屏/最大化几何比较容差（物理像素）。
    const RECT_TOLERANCE: i32 = 2;

    /// 非普通应用窗口的壳层类名，不进 Dock。
    const SHELL_CLASSES: &[&str] = &[
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "Progman",
        "WorkerW",
        "Windows.UI.Core.CoreWindow",
        "ApplicationManager_DesktopShellWindow",
    ];

    pub(super) fn parse_hwnd(window_id: &str) -> Result<HWND, String> {
        let trimmed = window_id
            .trim()
            .trim_start_matches("0x")
            .trim_start_matches("0X");
        let raw = usize::from_str_radix(trimmed, 16)
            .map_err(|_| format!("窗口 ID 格式不正确：{window_id}"))?;
        if raw == 0 {
            return Err("窗口 ID 为空".to_string());
        }
        Ok(HWND(raw as *mut c_void))
    }

    fn is_shell_class(class_name: &str) -> bool {
        SHELL_CLASSES.contains(&class_name)
    }

    unsafe fn window_text(hwnd: HWND) -> String {
        let length = GetWindowTextLengthW(hwnd);
        if length <= 0 {
            return String::new();
        }
        let mut buffer = vec![0u16; length as usize + 1];
        let copied = GetWindowTextW(hwnd, &mut buffer);
        if copied <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buffer[..copied as usize])
    }

    unsafe fn window_class(hwnd: HWND) -> String {
        let mut buffer = [0u16; 256];
        let copied = GetClassNameW(hwnd, &mut buffer);
        if copied <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buffer[..copied as usize])
    }

    fn process_path(pid: u32) -> Option<String> {
        // SAFETY: 只查询目标进程映像路径并立即关闭句柄。
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buffer = [0u16; 1024];
            let mut size = buffer.len() as u32;
            let result = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buffer.as_mut_ptr()),
                &mut size,
            );
            let _ = CloseHandle(handle);
            result.ok()?;
            Some(String::from_utf16_lossy(&buffer[..size as usize]))
        }
    }

    /// DWM 隐身窗口（挂起的 UWP 应用等）不可见，不进 Dock。
    unsafe fn is_cloaked(hwnd: HWND) -> bool {
        let mut cloaked: u32 = 0;
        let result = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            std::mem::size_of::<u32>() as u32,
        );
        result.is_ok() && cloaked != 0
    }

    unsafe fn inspect_window(hwnd: HWND, foreground: HWND) -> Option<DockWindowItem> {
        if !IsWindowVisible(hwnd).as_bool() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        if is_cloaked(hwnd) {
            return None;
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        if ex_style & (WS_EX_TOOLWINDOW.0 as i32) != 0 {
            return None;
        }
        let class_name = window_class(hwnd);
        if is_shell_class(&class_name) {
            return None;
        }
        let iconic = IsIconic(hwnd).as_bool();
        // 最小化的 Chromium 辅助窗口（Chrome_WidgetWin_0）不是主窗口。
        if iconic && class_name.starts_with("Chrome_WidgetWin_0") {
            return None;
        }
        // 只收无 owner 的顶层主窗口，跳过对话框/弹出层。
        if let Ok(owner) = GetWindow(hwnd, GW_OWNER) {
            if !owner.is_invalid() {
                return None;
            }
        }
        let title = window_text(hwnd);
        if title.trim().is_empty() {
            return None;
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return None;
        }
        if rect.right <= rect.left || rect.bottom <= rect.top {
            return None;
        }
        let exe_path = process_path(pid);
        let process_name = exe_path
            .as_deref()
            .and_then(|path| Path::new(path).file_name())
            .map(OsString::from)
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown".to_string());
        let display_name = crate::usage_stats::platform::windows::resolve_display_name(
            &process_name,
            exe_path.as_deref(),
        );
        Some(DockWindowItem {
            hwnd: format!("0x{:X}", hwnd.0 as usize),
            pid,
            process_name,
            exe_path,
            display_name,
            title,
            class_name,
            is_minimized: iconic,
            is_foreground: hwnd == foreground,
        })
    }

    pub(super) fn list_windows() -> Vec<DockWindowItem> {
        let mut items = Vec::new();
        // SAFETY: 只读枚举顶层窗口并读取标题/类名/矩形/进程路径，不改动任何窗口状态。
        unsafe {
            let foreground = GetForegroundWindow();
            let Ok(mut current) = GetTopWindow(None) else {
                return items;
            };
            let mut visited = 0usize;
            while !current.is_invalid() && visited < MAX_SCAN_WINDOWS {
                visited += 1;
                if let Some(item) = inspect_window(current, foreground) {
                    items.push(item);
                    if items.len() >= MAX_DOCK_WINDOWS {
                        break;
                    }
                }
                current = match GetWindow(current, GW_HWNDNEXT) {
                    Ok(next) if !next.is_invalid() => next,
                    _ => break,
                };
            }
        }
        items
    }

    pub(super) fn activate_window(window_id: &str) -> Result<(), String> {
        let hwnd = parse_hwnd(window_id)?;
        // SAFETY: hwnd 由调用方从 dock_list_windows 取得；先校验有效性再切换窗口状态。
        unsafe {
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() {
                return Err("窗口已关闭".to_string());
            }
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            } else {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
            if !SetForegroundWindow(hwnd).as_bool() {
                // 前台锁可能拒绝 SetForegroundWindow；再走一次 shell 级切换。
                let _ = BringWindowToTop(hwnd);
                SwitchToThisWindow(hwnd, true);
            }
        }
        Ok(())
    }

    pub(super) fn minimize_window(window_id: &str) -> Result<(), String> {
        let hwnd = parse_hwnd(window_id)?;
        // SAFETY: 校验句柄后最小化目标窗口。
        unsafe {
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() {
                return Err("窗口已关闭".to_string());
            }
            let _ = ShowWindow(hwnd, SW_MINIMIZE);
        }
        Ok(())
    }

    pub(super) fn close_window(window_id: &str) -> Result<(), String> {
        let hwnd = parse_hwnd(window_id)?;
        // SAFETY: 校验句柄后向其投递 WM_CLOSE（不强制结束进程）。
        unsafe {
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() {
                return Err("窗口已关闭".to_string());
            }
            PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0))
                .map_err(|error| format!("发送关闭消息失败：{error}"))?;
        }
        Ok(())
    }

    pub(super) fn app_icon(path: &str) -> Option<String> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return None;
        }
        let target = if trimmed.to_ascii_lowercase().ends_with(".lnk") {
            crate::island_launch::catalog::resolve_shortcut_target(trimmed)
                .map(|resolved| resolved.to_string_lossy().to_string())
                .unwrap_or_else(|| trimmed.to_string())
        } else {
            trimmed.to_string()
        };
        crate::usage_stats::platform::windows::icon::get_icon_base64(&target)
    }

    fn rect_covers(inner: &RECT, outer: &RECT, tolerance: i32) -> bool {
        (inner.left - outer.left).abs() <= tolerance
            && (inner.top - outer.top).abs() <= tolerance
            && (inner.right - outer.right).abs() <= tolerance
            && (inner.bottom - outer.bottom).abs() <= tolerance
            && inner.right > inner.left
            && inner.bottom > inner.top
    }

    pub(super) fn screen_state() -> DockScreenState {
        let none = DockScreenState {
            fullscreen: false,
            maximized: false,
        };
        // SAFETY: 只读前台窗口状态、矩形与所在显示器信息，不改动任何窗口。
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_invalid() {
                return none;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            if pid == 0 || pid == std::process::id() {
                return none;
            }
            if IsIconic(fg).as_bool() || !IsWindowVisible(fg).as_bool() {
                return none;
            }
            let class_name = window_class(fg);
            if is_shell_class(&class_name) || class_name.starts_with("Chrome_WidgetWin_0") {
                return none;
            }
            let mut rect = RECT::default();
            if GetWindowRect(fg, &mut rect).is_err() {
                return none;
            }
            let monitor = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                rcMonitor: RECT::default(),
                rcWork: RECT::default(),
                dwFlags: 0,
            };
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return none;
            }
            let fullscreen = rect_covers(&rect, &info.rcMonitor, RECT_TOLERANCE);
            let maximized = !fullscreen
                && rect_covers(&rect, &info.rcWork, RECT_TOLERANCE)
                && IsZoomed(fg).as_bool();
            DockScreenState {
                fullscreen,
                maximized,
            }
        }
    }
}

#[cfg(target_os = "windows")]
use imp::{activate_window, app_icon, close_window, list_windows, minimize_window, screen_state};

// ---------------------------------------------------------------------------
// Non-Windows stubs (Dock 仅 Windows 生效)
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "windows"))]
fn list_windows() -> Vec<DockWindowItem> {
    Vec::new()
}

#[cfg(not(target_os = "windows"))]
fn activate_window(_window_id: &str) -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn minimize_window(_window_id: &str) -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn close_window(_window_id: &str) -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn app_icon(_path: &str) -> Option<String> {
    None
}

#[cfg(not(target_os = "windows"))]
fn screen_state() -> DockScreenState {
    DockScreenState {
        fullscreen: false,
        maximized: false,
    }
}
