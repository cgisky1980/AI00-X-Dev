//! Windows Dock 底栏后端（仅 Windows 生效）。
//!
//! 参考 LucDock 的 DockWindow 能力，用 Rust + Win32 原生实现客户端 overlay 层 Dock 所需的
//! 后端接口：运行中顶层窗口枚举（按应用聚合由前端完成）、按窗口激活/最小化/关闭、
//! 应用图标提取、前台全屏/最大化判定（自动隐身用）以及开始菜单应用目录。
//!
//! 非 Windows 平台命令返回空列表 / 错误，前端按平台门控不渲染 Dock。

use serde::{Deserialize, Serialize};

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
    /// 窗口 AppUserModelID（UWP / 商店应用按它区分；普通 Win32 可为空）。
    pub app_id: Option<String>,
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

/// overlay 窗口所在显示器的几何信息（物理像素），供 Dock 计算避让任务栏的底部偏移。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockOverlayMonitor {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: i32,
    pub work_height: i32,
    pub scale_factor: f64,
}

/// 系统状态水滴（输入法 / 网络 / 音量 / 电池）快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockStatusSnapshot {
    /// 当前输入法名称，无法读取文本服务时回退到语言代码。
    pub ime: String,
    /// 系统音量 0..=100；不可用时为 None。
    pub volume: Option<f32>,
    pub muted: Option<bool>,
    pub wifi_supported: bool,
    pub wifi_connected: Option<bool>,
    pub battery_percent: Option<u8>,
    pub battery_charging: Option<bool>,
}

// ---------------------------------------------------------------------------
// 系统栏 / 显示区域（M1 v1 接口）
// ---------------------------------------------------------------------------

/// 物理像素矩形（Windows 虚拟屏坐标，副屏可为负）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// 物理像素四边占位（系统栏）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalInsets {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// overlay 局部逻辑坐标矩形（CSS px）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// overlay 局部逻辑坐标四边占位（CSS px）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LogicalInsets {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// 侧栏停靠边。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DockEdgeValue {
    Left,
    Right,
}

/// 常驻预留（物理像素）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockReservation {
    pub edge: DockEdgeValue,
    pub width: i32,
}

/// 常驻预留（overlay 局部逻辑 px）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DockReservationLocal {
    pub edge: DockEdgeValue,
    pub width: f64,
}

/// 前台窗口占用状态（前端传值；常驻全屏仍保持预留）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ForegroundValue {
    #[default]
    Normal,
    Maximized,
    Fullscreen,
}

/// 常驻预留请求。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReserveRequest {
    pub edge: DockEdgeValue,
    pub width_logical: f64,
}

/// 系统栏应用请求。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemBarsRequest {
    pub takeover: bool,
    #[serde(default)]
    pub reserve: Option<ReserveRequest>,
    #[serde(default)]
    pub monitor_id: Option<String>,
    #[serde(default)]
    pub foreground: ForegroundValue,
}

/// 显示区域（全部针对 overlay 所在目标显示器）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRegion {
    pub monitor_id: String,
    pub primary: bool,
    pub revision: u64,
    pub scale_factor: f64,
    pub bounds: PhysicalRect,
    pub reserved_edges: PhysicalInsets,
    pub usable: PhysicalRect,
    pub dock_reservation: Option<DockReservation>,
    pub content: PhysicalRect,
    pub bounds_local: LogicalRect,
    pub usable_local: LogicalRect,
    pub reserved_edges_local: LogicalInsets,
    pub dock_reservation_local: Option<DockReservationLocal>,
    pub content_local: LogicalRect,
}

/// 系统栏应用结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SystemBarsState {
    pub takeover_requested: bool,
    pub takeover_active: bool,
    pub original_mode: Option<u32>,
    pub failure: Option<String>,
    pub revision: u64,
    pub region: DisplayRegion,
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
/// `toggle=true` 时：若该窗口当前就是前台且未最小化，则改为最小化（Dock 图标点击语义）。
#[tauri::command]
pub async fn dock_activate_window(hwnd: String, toggle: Option<bool>) -> Result<(), String> {
    let toggle = toggle.unwrap_or(false);
    tokio::task::spawn_blocking(move || activate_window(&hwnd, toggle))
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

/// 抓取窗口实时缩略图（`data:image/png;base64,...`）；最小化/无法截图时返回 None。
#[tauri::command]
pub async fn dock_window_thumbnail(
    hwnd: String,
    max_width: Option<u32>,
    max_height: Option<u32>,
) -> Result<Option<String>, String> {
    let max_width = max_width.unwrap_or(320).clamp(64, 1280);
    let max_height = max_height.unwrap_or(200).clamp(48, 960);
    tokio::task::spawn_blocking(move || window_thumbnail(&hwnd, max_width, max_height))
        .await
        .map_err(|error| format!("dock thumbnail task failed: {error}"))
}

/// overlay 窗口所在显示器的几何信息（含工作区），供 Dock 计算底部偏移。
#[tauri::command]
pub async fn dock_overlay_monitor(
    app: tauri::AppHandle,
) -> Result<Option<DockOverlayMonitor>, String> {
    tokio::task::spawn_blocking(move || overlay_monitor(&app))
        .await
        .map_err(|error| format!("dock overlay monitor task failed: {error}"))
}

/// 解析 `.lnk` 快捷方式的目标 exe 路径（用于固定应用与运行中窗口匹配）。
#[tauri::command]
pub async fn dock_resolve_shortcut(path: String) -> Option<String> {
    tokio::task::spawn_blocking(move || resolve_shortcut(&path))
        .await
        .unwrap_or(None)
}

/// 系统状态水滴快照：输入法语言 / 音量 / Wi-Fi / 电池。
#[tauri::command]
pub async fn dock_status_snapshot() -> Result<DockStatusSnapshot, String> {
    Ok(status_snapshot().await)
}

/// 打开系统开始菜单（模拟 Win 键）。
#[tauri::command]
pub async fn dock_open_start() -> Result<(), String> {
    open_start()
}

/// 打开任务视图 / 虚拟桌面（Win+Tab）。
#[tauri::command]
pub async fn dock_open_task_view() -> Result<(), String> {
    open_task_view()
}

/// 打开系统通知中心（Win+N）。
#[tauri::command]
pub async fn dock_open_notifications() -> Result<(), String> {
    open_notifications()
}

/// 显示 / 恢复桌面（Win+D）。
#[tauri::command]
pub async fn dock_show_desktop() -> Result<(), String> {
    show_desktop()
}

/// 切换输入法（Win+Space）。
#[tauri::command]
pub async fn dock_toggle_ime() -> Result<(), String> {
    tokio::task::spawn_blocking(toggle_ime)
        .await
        .map_err(|error| error.to_string())?
}

/// 打开任务管理器。
#[tauri::command]
pub async fn dock_open_task_manager() -> Result<(), String> {
    open_task_manager()
}

/// 应用系统栏接管 / 常驻预留，返回最新状态与显示区域（M1 v1 接口）。
#[tauri::command]
pub async fn dock_apply_system_bars(
    app: tauri::AppHandle,
    request: SystemBarsRequest,
) -> Result<SystemBarsState, String> {
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(move || imp::apply_system_bars(&app, request))
            .await
            .map_err(|error| format!("dock apply system bars task failed: {error}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&app, &request);
        Err("Dock 仅支持 Windows".to_string())
    }
}

/// 读取 overlay 所在显示器的当前显示区域（M1 v1 接口）。
#[tauri::command]
pub async fn dock_display_region(app: tauri::AppHandle) -> Result<DisplayRegion, String> {
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(move || imp::display_region(&app))
            .await
            .map_err(|error| format!("dock display region task failed: {error}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = &app;
        Err("Dock 仅支持 Windows".to_string())
    }
}

/// 旧 Dock 兼容命令被调用即视为回到 legacy 布局，停止 side 布局的显示区域轮询。
pub(crate) fn note_legacy_dock_mode() {
    #[cfg(target_os = "windows")]
    imp::note_legacy_dock_mode();
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod imp {
    use std::collections::HashMap;
    use std::ffi::{c_void, OsString};
    use std::io::Cursor;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};

    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use image::{ImageBuffer, Rgba};
    use tauri::{Emitter, Manager};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, EnumDisplayMonitors,
        GetDC, GetDIBits, GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, ReleaseDC,
        SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
        HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PROPVARIANT};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::Shell::PropertiesSystem::{
        IPropertyStore, SHGetPropertyStoreForWindow,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumChildWindows, GetClassNameW, GetForegroundWindow, GetTopWindow,
        GetWindow, GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, IsZoomed, PostMessageW,
        SetForegroundWindow, ShowWindow, ShowWindowAsync, SwitchToThisWindow, GWL_EXSTYLE,
        GW_HWNDNEXT, GW_OWNER, MONITORINFOF_PRIMARY, SC_RESTORE, SW_MINIMIZE, SW_RESTORE, SW_SHOW,
        WM_CLOSE, WM_SYSCOMMAND, WS_EX_TOOLWINDOW,
    };

    use crate::dock_geometry::{self, DockEdge, ForegroundKind, InsetsI, RectI, RegionInput};

    use super::{
        DisplayRegion, DockEdgeValue, DockOverlayMonitor, DockReservation, DockReservationLocal,
        DockScreenState, DockStatusSnapshot, DockWindowItem, ForegroundValue, LogicalInsets,
        LogicalRect, PhysicalInsets, PhysicalRect, SystemBarsRequest, SystemBarsState,
    };

    /// Dock 最多保留的窗口数（同应用多窗口都保留，供聚合与预览）。
    const MAX_DOCK_WINDOWS: usize = 80;
    /// Z 序遍历上限，避免异常桌面环境死循环。
    const MAX_SCAN_WINDOWS: usize = 4000;
    /// 全屏/最大化几何比较容差（物理像素）。
    const RECT_TOLERANCE: i32 = 2;
    /// 缩略图缓存：最多条目数 / 有效期（毫秒）。
    const THUMB_CACHE_MAX: usize = 48;
    const THUMB_TTL_MS: u64 = 3000;
    /// `PW_RENDERFULLCONTENT`：让 DWM 合成（GPU 渲染）窗口也能被 PrintWindow 抓取。
    const PW_RENDER_FULL_CONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(0x0000_0002);
    /// PKEY_AppUserModel_ID（{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, pid 5）。
    const PKEY_APP_USER_MODEL_ID: windows::Win32::Foundation::PROPERTYKEY =
        windows::Win32::Foundation::PROPERTYKEY {
            fmtid: windows::core::GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
            pid: 5,
        };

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

    // ---- 有效前台窗口（overlay 自身抢到前台时回退到上一个外部前台窗口） ----

    fn last_external_foreground() -> &'static Mutex<Option<isize>> {
        static CELL: OnceLock<Mutex<Option<isize>>> = OnceLock::new();
        CELL.get_or_init(|| Mutex::new(None))
    }

    fn cached_foreground() -> Option<HWND> {
        let raw = last_external_foreground()
            .lock()
            .ok()
            .and_then(|slot| *slot)?;
        let hwnd = HWND(raw as *mut c_void);
        // SAFETY: 仅校验句柄是否仍为有效窗口。
        unsafe {
            if IsWindow(Some(hwnd)).as_bool() {
                Some(hwnd)
            } else {
                None
            }
        }
    }

    /// 读取当前有效的「外部前台窗口」：若前台是本进程（overlay），回退到缓存的上一个外部前台窗口。
    /// 这样点击 Dock 时 overlay 即使拿到前台，也不会丢失「刚才活跃的是哪个应用」。
    fn effective_foreground() -> HWND {
        // SAFETY: 只读窗口句柄与所属进程 ID。
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_invalid() {
                return cached_foreground().unwrap_or(fg);
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            if pid == std::process::id() {
                return cached_foreground().unwrap_or(fg);
            }
            if let Ok(mut slot) = last_external_foreground().lock() {
                *slot = Some(fg.0 as isize);
            }
            fg
        }
    }

    // ---- AppUserModelID（UWP 窗口按 AUMID 分组 / 识别） ----

    fn aumid_cache() -> &'static Mutex<HashMap<isize, Option<String>>> {
        static CACHE: OnceLock<Mutex<HashMap<isize, Option<String>>>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    unsafe fn read_prop_string(prop: &PROPVARIANT) -> Option<String> {
        let inner = &*prop.Anonymous.Anonymous;
        if inner.vt != VT_LPWSTR {
            return None;
        }
        let pw = inner.Anonymous.pwszVal;
        if pw.is_null() {
            return None;
        }
        let text = pw.to_string().ok()?;
        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }

    unsafe fn query_aumid(hwnd: HWND) -> Option<String> {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd).ok()?;
        let mut prop = store.GetValue(&PKEY_APP_USER_MODEL_ID).ok()?;
        let value = read_prop_string(&prop);
        let _ = PropVariantClear(&mut prop);
        value
    }

    unsafe fn window_app_id(hwnd: HWND) -> Option<String> {
        let key = hwnd.0 as isize;
        if let Ok(cache) = aumid_cache().lock() {
            if let Some(value) = cache.get(&key) {
                return value.clone();
            }
        }
        let value = query_aumid(hwnd);
        if let Ok(mut cache) = aumid_cache().lock() {
            if cache.len() > 256 {
                cache.clear();
            }
            cache.insert(key, value.clone());
        }
        value
    }

    // ---- UWP（ApplicationFrameWindow）真实进程：宿主窗口的子 CoreWindow 才属于 UWP 应用 ----

    unsafe fn uwp_child_pid(hwnd: HWND) -> Option<u32> {
        struct Search {
            pid: Option<u32>,
        }
        unsafe extern "system" fn callback(child: HWND, lparam: LPARAM) -> windows::core::BOOL {
            let search = unsafe { &mut *(lparam.0 as *mut Search) };
            let mut buffer = [0u16; 128];
            let len = unsafe { GetClassNameW(child, &mut buffer) };
            if len > 0 {
                let class = String::from_utf16_lossy(&buffer[..len as usize]);
                if class == "Windows.UI.Core.CoreWindow"
                    || class == "ApplicationFrameInputSinkWindow"
                {
                    let mut child_pid = 0u32;
                    unsafe { GetWindowThreadProcessId(child, Some(&mut child_pid)) };
                    if child_pid != 0 && child_pid != std::process::id() {
                        search.pid = Some(child_pid);
                        return false.into();
                    }
                }
            }
            true.into()
        }
        let mut search = Search { pid: None };
        // SAFETY: 只读遍历子窗口并写入栈上 search，回调返回 false 即提前结束。
        let _ = unsafe {
            EnumChildWindows(
                Some(hwnd),
                Some(callback),
                LPARAM((&mut search as *mut Search) as isize),
            )
        };
        search.pid
    }

    /// 从 AUMID（如 `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`）提取可读应用名。
    fn friendly_name_from_aumid(app_id: &str) -> Option<String> {
        let package = app_id.split('!').next()?.trim();
        let family = package.split('_').next()?.trim();
        let segment = family.rsplit('.').next()?.trim();
        if segment.is_empty() {
            None
        } else {
            Some(segment.to_string())
        }
    }

    // ---- 窗口缩略图（PrintWindow → PNG base64，带短期缓存） ----

    struct ThumbCacheEntry {
        cached_at_ms: u64,
        value: Option<String>,
    }

    fn thumb_cache() -> &'static Mutex<HashMap<String, ThumbCacheEntry>> {
        static CACHE: OnceLock<Mutex<HashMap<String, ThumbCacheEntry>>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn now_ms() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or_default()
    }

    fn thumb_cache_read(key: &str) -> Option<Option<String>> {
        let cache = thumb_cache().lock().ok()?;
        let entry = cache.get(key)?;
        if now_ms().saturating_sub(entry.cached_at_ms) <= THUMB_TTL_MS {
            Some(entry.value.clone())
        } else {
            None
        }
    }

    fn thumb_cache_write(key: String, value: Option<String>) {
        if let Ok(mut cache) = thumb_cache().lock() {
            if cache.len() >= THUMB_CACHE_MAX && !cache.contains_key(&key) {
                if let Some(oldest) = cache
                    .iter()
                    .min_by_key(|(_, entry)| entry.cached_at_ms)
                    .map(|(k, _)| k.clone())
                {
                    cache.remove(&oldest);
                }
            }
            cache.insert(
                key,
                ThumbCacheEntry {
                    cached_at_ms: now_ms(),
                    value,
                },
            );
        }
    }

    /// GDI / DC 句柄 RAII（与 usage_stats 图标模块的守卫同思路，局部最小实现）。
    struct ScreenDcGuard(HDC);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            // SAFETY: ReleaseDC 与 GetDC(None) 配对。
            unsafe {
                let _ = ReleaseDC(None, self.0);
            }
        }
    }

    struct MemDcGuard(HDC);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            // SAFETY: DeleteDC 与 CreateCompatibleDC 配对。
            unsafe {
                let _ = DeleteDC(self.0);
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            // SAFETY: DeleteObject 释放本守卫创建的位图。
            unsafe {
                let _ = DeleteObject(HGDIOBJ(self.0 .0));
            }
        }
    }

    /// 抓取窗口当前画面并编码为 PNG data URL；最小化或抓取失败返回 None。
    fn capture_window_png(hwnd: HWND, max_width: u32, max_height: u32) -> Option<String> {
        // SAFETY: 只读窗口状态并用 PrintWindow/GetDIBits 读取画面；GDI 句柄都由守卫释放。
        unsafe {
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() || IsIconic(hwnd).as_bool() {
                return None;
            }
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return None;
            }
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            // 超大窗口跳过（避免瞬时分配几十 MB 位图），前端回退到图标占位。
            if width <= 0 || height <= 0 || width > 6000 || height > 4000 {
                return None;
            }

            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return None;
            }
            let _screen_guard = ScreenDcGuard(screen_dc);
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                return None;
            }
            let _mem_guard = MemDcGuard(mem_dc);
            let bitmap = CreateCompatibleBitmap(screen_dc, width, height);
            if bitmap.is_invalid() {
                return None;
            }
            let _bitmap_guard = BitmapGuard(bitmap);

            let old = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
            let printed = PrintWindow(hwnd, mem_dc, PW_RENDER_FULL_CONTENT).as_bool();
            let _ = SelectObject(mem_dc, old);
            if !printed {
                return None;
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..std::mem::zeroed()
                },
                ..std::mem::zeroed()
            };
            let mut pixels = vec![0u8; width as usize * height as usize * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                height as u32,
                Some(pixels.as_mut_ptr() as *mut _),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            if lines == 0 {
                return None;
            }

            // GetDIBits 输出 BGRA，换成 RGBA 交给 image crate。
            for chunk in pixels.chunks_exact_mut(4) {
                chunk.swap(0, 2);
            }
            let img = ImageBuffer::<Rgba<u8>, _>::from_raw(width as u32, height as u32, pixels)?;
            let resized = image::imageops::thumbnail(&img, max_width.max(1), max_height.max(1));
            let mut png_bytes = Cursor::new(Vec::new());
            resized
                .write_to(&mut png_bytes, image::ImageFormat::Png)
                .ok()?;
            Some(format!(
                "data:image/png;base64,{}",
                STANDARD.encode(png_bytes.into_inner())
            ))
        }
    }

    pub(super) fn window_thumbnail(
        window_id: &str,
        max_width: u32,
        max_height: u32,
    ) -> Option<String> {
        let key = format!("{window_id}:{max_width}x{max_height}");
        if let Some(cached) = thumb_cache_read(&key) {
            return cached;
        }
        let hwnd = parse_hwnd(window_id).ok()?;
        let value = capture_window_png(hwnd, max_width, max_height);
        thumb_cache_write(key, value.clone());
        value
    }

    pub(super) fn overlay_monitor(app: &tauri::AppHandle) -> Option<DockOverlayMonitor> {
        let win = app.get_webview_window("overlay")?;
        let monitor = win.current_monitor().ok().flatten()?;
        let pos = monitor.position();
        let size = monitor.size();
        let (x, y) = (pos.x, pos.y);
        let (width, height) = (size.width as i32, size.height as i32);
        if width <= 0 || height <= 0 {
            return None;
        }
        // SAFETY: 只读显示器信息；以 overlay 中心点反查 monitor 拿到工作区。
        unsafe {
            let center = POINT {
                x: x + width / 2,
                y: y + height / 2,
            };
            let mon = MonitorFromPoint(center, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                rcMonitor: RECT::default(),
                rcWork: RECT::default(),
                dwFlags: 0,
            };
            if !GetMonitorInfoW(mon, &mut info).as_bool() {
                return Some(DockOverlayMonitor {
                    x,
                    y,
                    width,
                    height,
                    work_x: x,
                    work_y: y,
                    work_width: width,
                    work_height: height,
                    scale_factor: monitor.scale_factor(),
                });
            }
            Some(DockOverlayMonitor {
                x,
                y,
                width,
                height,
                work_x: info.rcWork.left,
                work_y: info.rcWork.top,
                work_width: info.rcWork.right - info.rcWork.left,
                work_height: info.rcWork.bottom - info.rcWork.top,
                scale_factor: monitor.scale_factor(),
            })
        }
    }

    pub(super) fn resolve_shortcut(path: &str) -> Option<String> {
        let trimmed = path.trim();
        if trimmed.is_empty() || !trimmed.to_ascii_lowercase().ends_with(".lnk") {
            return None;
        }
        crate::island_launch::catalog::resolve_shortcut_target(trimmed)
            .map(|target| target.to_string_lossy().to_string())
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

    pub(crate) fn process_path(pid: u32) -> Option<String> {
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
        if !iconic
            && (GetWindowRect(hwnd, &mut rect).is_err()
                || rect.right <= rect.left
                || rect.bottom <= rect.top)
        {
            return None;
        }
        let app_id = window_app_id(hwnd);
        // UWP 宿主窗口（ApplicationFrameWindow）属于 ApplicationFrameHost.exe，
        // 真实应用进程在内嵌的 CoreWindow 里；优先用子窗口 PID 取图标/友好名。
        let mut effective_pid = pid;
        if class_name == "ApplicationFrameWindow" {
            if let Some(child_pid) = uwp_child_pid(hwnd) {
                effective_pid = child_pid;
            }
        }
        let exe_path = process_path(effective_pid);
        let process_name = exe_path
            .as_deref()
            .and_then(|path| Path::new(path).file_name())
            .map(OsString::from)
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown".to_string());
        let mut display_name = crate::usage_stats::platform::windows::resolve_display_name(
            &process_name,
            exe_path.as_deref(),
        );
        if class_name == "ApplicationFrameWindow"
            && process_name.eq_ignore_ascii_case("ApplicationFrameHost.exe")
        {
            if let Some(friendly) = app_id.as_deref().and_then(friendly_name_from_aumid) {
                display_name = friendly;
            }
        }
        Some(DockWindowItem {
            hwnd: format!("0x{:X}", hwnd.0 as usize),
            pid: effective_pid,
            process_name,
            exe_path,
            display_name,
            title,
            class_name,
            app_id,
            is_minimized: iconic,
            is_foreground: !iconic && hwnd == foreground,
        })
    }

    pub(super) fn list_windows() -> Vec<DockWindowItem> {
        let mut items = Vec::new();
        // SAFETY: 只读枚举顶层窗口并读取标题/类名/矩形/进程路径，不改动任何窗口状态。
        unsafe {
            let foreground = effective_foreground();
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

    pub(super) fn activate_window(window_id: &str, toggle: bool) -> Result<(), String> {
        let hwnd = parse_hwnd(window_id)?;
        // SAFETY: hwnd 由调用方从 dock_list_windows 取得；先校验有效性再切换窗口状态。
        unsafe {
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() {
                return Err("窗口已关闭".to_string());
            }
            // 点击 Dock 图标语义：窗口已是有效前台且未最小化时改为最小化；
            // 用 effective_foreground 避免 overlay 自己拿到前台后误判。
            if toggle && hwnd == effective_foreground() && !IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_MINIMIZE);
                return Ok(());
            }
            if IsIconic(hwnd).as_bool() {
                // 让目标窗口的消息线程执行还原，确认状态后再请求前台。
                if GetWindowThreadProcessId(hwnd, None)
                    == windows::Win32::System::Threading::GetCurrentThreadId()
                {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                } else {
                    let _ = ShowWindowAsync(hwnd, SW_RESTORE);
                }
                for tick in 0..40 {
                    if !IsWindow(Some(hwnd)).as_bool() {
                        return Err("窗口已关闭".to_string());
                    }
                    if !IsIconic(hwnd).as_bool() {
                        break;
                    }
                    if tick == 12 {
                        let _ = PostMessageW(
                            Some(hwnd),
                            WM_SYSCOMMAND,
                            WPARAM(SC_RESTORE as usize),
                            LPARAM(0),
                        );
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                if IsIconic(hwnd).as_bool() {
                    return Err("窗口未响应还原请求".to_string());
                }
            } else {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
            if !SetForegroundWindow(hwnd).as_bool() || GetForegroundWindow() != hwnd {
                // 前台锁可能拒绝 SetForegroundWindow；再走一次 shell 级切换。
                let _ = BringWindowToTop(hwnd);
                SwitchToThisWindow(hwnd, true);
            }
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn restore_minimized_dock_window() {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WS_OVERLAPPEDWINDOW,
        };
        // SAFETY: 创建和销毁的都是当前测试线程拥有的临时窗口。
        unsafe {
            let hwnd = CreateWindowExW(
                Default::default(),
                w!("STATIC"),
                w!("Ai00-X Dock test"),
                WS_OVERLAPPEDWINDOW,
                40,
                40,
                240,
                120,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let id = format!("0x{:X}", hwnd.0 as usize);
            let _ = ShowWindow(hwnd, SW_SHOW);
            minimize_window(&id).unwrap();
            assert!(IsIconic(hwnd).as_bool());
            let target = id.clone();
            let worker = std::thread::spawn(move || activate_window(&target, true));
            use windows::Win32::UI::WindowsAndMessaging::{
                DispatchMessageW, PeekMessageW, MSG, PM_REMOVE,
            };
            while !worker.is_finished() {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&msg);
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            let result = worker.join().unwrap();
            let restored = !IsIconic(hwnd).as_bool();
            let _ = DestroyWindow(hwnd);
            result.unwrap();
            assert!(restored);
            assert!(activate_window(&id, false).is_err());
        }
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

    // ── 水滴任务栏：系统入口与状态 ─────────────────────────────────────

    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, GetKeyboardLayout, KEYEVENTF_KEYUP, VK_LWIN, VK_N,
    };

    fn send_lwin() {
        // SAFETY: 向系统发送 Win 键按下/抬起，打开开始菜单。
        unsafe {
            keybd_event(VK_LWIN.0 as u8, 0, Default::default(), 0);
            std::thread::sleep(std::time::Duration::from_millis(25));
            keybd_event(VK_LWIN.0 as u8, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    fn send_win_combo(vk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY) {
        // SAFETY: 发送 Win + vk 组合键（按下 → 抬起，最后释放 Win 防止粘连）。
        unsafe {
            keybd_event(VK_LWIN.0 as u8, 0, Default::default(), 0);
            std::thread::sleep(std::time::Duration::from_millis(12));
            keybd_event(vk.0 as u8, 0, Default::default(), 0);
            std::thread::sleep(std::time::Duration::from_millis(18));
            keybd_event(vk.0 as u8, 0, KEYEVENTF_KEYUP, 0);
            keybd_event(VK_LWIN.0 as u8, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    pub(super) fn open_start() -> Result<(), String> {
        send_lwin();
        Ok(())
    }

    pub(super) fn open_task_view() -> Result<(), String> {
        send_win_combo(windows::Win32::UI::Input::KeyboardAndMouse::VK_TAB);
        Ok(())
    }

    pub(super) fn open_notifications() -> Result<(), String> {
        send_win_combo(VK_N);
        Ok(())
    }

    pub(super) fn show_desktop() -> Result<(), String> {
        if crate::taskbar::standalone() {
            // 只恢复本次显示桌面时最小化的窗口，跳过关闭或已被复用的句柄。
            static PREVIOUS: std::sync::Mutex<Vec<(String, u32)>> =
                std::sync::Mutex::new(Vec::new());
            let mut previous = PREVIOUS.lock().map_err(|e| e.to_string())?;
            let windows = list_windows();
            if previous.is_empty() {
                for item in windows.iter().filter(|item| !item.is_minimized) {
                    let hwnd = parse_hwnd(&item.hwnd)?;
                    if unsafe { ShowWindowAsync(hwnd, SW_MINIMIZE) }.as_bool() {
                        previous.push((item.hwnd.clone(), item.pid));
                    }
                }
            } else {
                for (id, pid) in previous.drain(..).rev() {
                    if windows
                        .iter()
                        .any(|w| w.hwnd == id && w.pid == pid && w.is_minimized)
                    {
                        let _ = unsafe { ShowWindowAsync(parse_hwnd(&id)?, SW_RESTORE) };
                    }
                }
            }
            return Ok(());
        }
        send_win_combo(windows::Win32::UI::Input::KeyboardAndMouse::VK_D);
        Ok(())
    }

    // 同一 HKL 可以对应多个中文输入法，必须按 TSF 配置标识区分。
    fn input_profile(advance: bool) -> windows::core::Result<Option<String>> {
        use windows::core::Interface;
        use windows::Win32::System::Com::*;
        use windows::Win32::UI::TextServices::*;

        struct Apartment(bool);
        impl Drop for Apartment {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }
        // COM 对象和初始化计数均限于当前工作线程。
        unsafe {
            let _apartment = Apartment(CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok());
            let manager: ITfInputProcessorProfileMgr =
                CoCreateInstance(&CLSID_TF_InputProcessorProfiles, None, CLSCTX_INPROC_SERVER)?;
            let mut active = TF_INPUTPROCESSORPROFILE::default();
            manager.GetActiveProfile(&GUID_TFCAT_TIP_KEYBOARD, &mut active)?;
            if advance {
                let list = manager.EnumProfiles(0)?;
                let mut row = [TF_INPUTPROCESSORPROFILE::default()];
                let mut count = 0;
                let mut choices = Vec::new();
                while list.Next(&mut row, &mut count).is_ok() && count == 1 {
                    let profile = row[0];
                    if profile.dwFlags & TF_IPP_FLAG_ENABLED != 0
                        && (profile.dwProfileType == TF_PROFILETYPE_KEYBOARDLAYOUT
                            || profile.catid == GUID_TFCAT_TIP_KEYBOARD)
                    {
                        choices.push(profile);
                    }
                }
                if let Some(index) = choices
                    .iter()
                    .position(|p| {
                        p.langid == active.langid
                            && p.clsid == active.clsid
                            && p.guidProfile == active.guidProfile
                            && (p.dwProfileType != TF_PROFILETYPE_KEYBOARDLAYOUT
                                || p.hkl == active.hkl)
                    })
                    .filter(|_| choices.len() > 1)
                {
                    let next = choices[(index + 1) % choices.len()];
                    manager.ActivateProfile(
                        next.dwProfileType,
                        next.langid,
                        &next.clsid,
                        &next.guidProfile,
                        next.hkl,
                        TF_IPPMF_FORSESSION | TF_IPPMF_DONTCARECURRENTINPUTLANGUAGE,
                    )?;
                    return Ok(Some(String::new()));
                }
                return Ok(None);
            }
            if active.dwProfileType != TF_PROFILETYPE_INPUTPROCESSOR {
                return Ok(None);
            }
            let profiles = manager.cast::<ITfInputProcessorProfiles>()?;
            Ok(Some(
                profiles
                    .GetLanguageProfileDescription(
                        &active.clsid,
                        active.langid,
                        &active.guidProfile,
                    )?
                    .to_string(),
            ))
        }
    }

    pub(super) fn toggle_ime() -> Result<(), String> {
        if matches!(input_profile(true), Ok(Some(_))) {
            return Ok(());
        }
        send_win_combo(windows::Win32::UI::Input::KeyboardAndMouse::VK_SPACE);
        Ok(())
    }

    pub(super) fn open_task_manager() -> Result<(), String> {
        std::process::Command::new("taskmgr.exe")
            .spawn()
            .map_err(|error| format!("打开任务管理器失败：{error}"))?;
        Ok(())
    }

    fn ime_language() -> String {
        if let Ok(Some(name)) = input_profile(false) {
            if !name.is_empty() {
                return name;
            }
        }
        // SAFETY: 只读前台窗口线程的键盘布局。
        unsafe {
            let fg = effective_foreground();
            let tid = if fg.is_invalid() {
                0
            } else {
                GetWindowThreadProcessId(fg, None)
            };
            let hkl = GetKeyboardLayout(tid);
            if hkl.is_invalid() {
                return "en".to_string();
            }
            let lang_id = (hkl.0 as usize & 0xFFFF) as u16;
            match lang_id & 0x3FF {
                0x04 => "zh".to_string(),
                0x11 => "ja".to_string(),
                0x12 => "ko".to_string(),
                _ => "en".to_string(),
            }
        }
    }

    fn battery_status() -> (Option<u8>, Option<bool>) {
        // SAFETY: 只读系统电源状态。
        unsafe {
            let mut status = SYSTEM_POWER_STATUS::default();
            if GetSystemPowerStatus(&mut status).is_err() {
                return (None, None);
            }
            // BatteryFlag = 128 表示无电池；BatteryLifePercent = 255 表示未知。
            if status.BatteryFlag == 128 || status.BatteryLifePercent == 255 {
                return (None, None);
            }
            (
                Some(status.BatteryLifePercent.min(100)),
                Some(status.BatteryFlag & 8 != 0),
            )
        }
    }

    pub(super) async fn status_snapshot() -> DockStatusSnapshot {
        let (volume, muted, wifi_supported, wifi_connected) =
            match crate::control_center::control_center_snapshot().await {
                Ok(snapshot) => (
                    snapshot.volume,
                    snapshot.muted,
                    snapshot.wifi_supported,
                    snapshot.wifi_connected,
                ),
                Err(_) => (None, None, false, None),
            };
        let (battery_percent, battery_charging) = tokio::task::spawn_blocking(battery_status)
            .await
            .unwrap_or((None, None));
        let ime = tokio::task::spawn_blocking(ime_language)
            .await
            .unwrap_or_else(|_| "en".to_string());
        DockStatusSnapshot {
            ime,
            volume,
            muted,
            wifi_supported,
            wifi_connected,
            battery_percent,
            battery_charging,
        }
    }

    // ---- 系统栏 / 显示区域（M1 v1） ----

    static REGION_REVISION: AtomicU64 = AtomicU64::new(0);
    static REGION_WATCHER_STARTED: AtomicBool = AtomicBool::new(false);
    /// 最近一次系统栏请求来自 side 布局（含未接管的 T=0 / 无预留场景）。
    static SIDE_LAYOUT_ACTIVE: AtomicBool = AtomicBool::new(false);

    pub(super) fn note_legacy_dock_mode() {
        SIDE_LAYOUT_ACTIVE.store(false, Ordering::SeqCst);
    }

    #[derive(Clone)]
    struct MonitorEntry {
        device: String,
        bounds: RECT,
        work: RECT,
        primary: bool,
        scale: f64,
    }

    fn region_cell() -> &'static Mutex<Option<DisplayRegion>> {
        static CELL: OnceLock<Mutex<Option<DisplayRegion>>> = OnceLock::new();
        CELL.get_or_init(|| Mutex::new(None))
    }

    unsafe fn monitor_entry(hmon: HMONITOR) -> Option<MonitorEntry> {
        let mut info = MONITORINFOEXW {
            monitorInfo: MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32,
                rcMonitor: RECT::default(),
                rcWork: RECT::default(),
                dwFlags: 0,
            },
            szDevice: [0u16; 32],
        };
        if !GetMonitorInfoW(hmon, &mut info.monitorInfo).as_bool() {
            return None;
        }
        let device = String::from_utf16_lossy(&info.szDevice)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        let scale = match GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) {
            Ok(()) if dpi_x > 0 => f64::from(dpi_x) / 96.0,
            _ => 1.0,
        };
        Some(MonitorEntry {
            device,
            bounds: info.monitorInfo.rcMonitor,
            work: info.monitorInfo.rcWork,
            primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
            scale,
        })
    }

    fn enumerate_monitors() -> Vec<MonitorEntry> {
        struct Ctx {
            list: Vec<MonitorEntry>,
        }
        unsafe extern "system" fn callback(
            hmon: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> windows::core::BOOL {
            let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
            if let Some(entry) = unsafe { monitor_entry(hmon) } {
                ctx.list.push(entry);
            }
            windows::core::BOOL(1)
        }
        let mut ctx = Ctx { list: Vec::new() };
        // SAFETY: 仅枚举显示器并写入栈上 ctx，回调期间 ctx 有效。
        unsafe {
            let _ = EnumDisplayMonitors(
                None,
                None,
                Some(callback),
                LPARAM((&mut ctx as *mut Ctx) as isize),
            );
        }
        ctx.list
    }

    fn overlay_monitor_entry(app: &tauri::AppHandle) -> Option<MonitorEntry> {
        let win = app.get_webview_window("overlay")?;
        let monitor = win.current_monitor().ok().flatten()?;
        let pos = monitor.position();
        let size = monitor.size();
        let center = POINT {
            x: pos.x + size.width as i32 / 2,
            y: pos.y + size.height as i32 / 2,
        };
        // SAFETY: 只读显示器信息。
        let hmon = unsafe { MonitorFromPoint(center, MONITOR_DEFAULTTONEAREST) };
        unsafe { monitor_entry(hmon) }
    }

    fn primary_monitor_entry() -> Option<MonitorEntry> {
        // SAFETY: 只读主屏显示器信息。
        let hmon = unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
        unsafe { monitor_entry(hmon) }
    }

    fn physical_rect(rect: RectI) -> PhysicalRect {
        PhysicalRect {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }
    }

    fn physical_insets(insets: InsetsI) -> PhysicalInsets {
        PhysicalInsets {
            left: insets.left,
            top: insets.top,
            right: insets.right,
            bottom: insets.bottom,
        }
    }

    fn logical_rect(rect: dock_geometry::RectF) -> LogicalRect {
        LogicalRect {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }
    }

    fn logical_insets(insets: dock_geometry::InsetsF) -> LogicalInsets {
        LogicalInsets {
            left: insets.left,
            top: insets.top,
            right: insets.right,
            bottom: insets.bottom,
        }
    }

    fn edge_value(edge: DockEdge) -> DockEdgeValue {
        match edge {
            DockEdge::Left => DockEdgeValue::Left,
            DockEdge::Right => DockEdgeValue::Right,
        }
    }

    fn edge_from_value(edge: DockEdgeValue) -> DockEdge {
        match edge {
            DockEdgeValue::Left => DockEdge::Left,
            DockEdgeValue::Right => DockEdge::Right,
        }
    }

    fn foreground_from_value(value: ForegroundValue) -> ForegroundKind {
        match value {
            ForegroundValue::Normal => ForegroundKind::Normal,
            ForegroundValue::Maximized => ForegroundKind::Maximized,
            ForegroundValue::Fullscreen => ForegroundKind::Fullscreen,
        }
    }

    fn rect_i(rect: RECT) -> RectI {
        RectI {
            x: rect.left,
            y: rect.top,
            width: (rect.right - rect.left).max(0),
            height: (rect.bottom - rect.top).max(0),
        }
    }

    fn compute_region(app: &tauri::AppHandle) -> Result<DisplayRegion, String> {
        let snapshot = crate::taskbar::bars_snapshot();
        let monitor = overlay_monitor_entry(app)
            .or_else(primary_monitor_entry)
            .ok_or_else(|| "无法读取显示器信息".to_string())?;
        let bounds = rect_i(monitor.bounds);
        let scale = if monitor.scale.is_finite() && monitor.scale > 0.0 {
            monitor.scale
        } else {
            1.0
        };
        let reserved_edges = if monitor.primary && snapshot.takeover_active {
            snapshot.other_insets.unwrap_or_default()
        } else {
            dock_geometry::insets_from_rects(bounds, rect_i(monitor.work))
        };
        let (edge, side_width_logical) = snapshot.reserve.unwrap_or((DockEdge::Left, 0.0));
        let input = RegionInput {
            bounds,
            scale_factor: scale,
            reserved_edges,
            takeover_active: snapshot.takeover_active,
            reserve_allowed: monitor.primary
                && snapshot.target_primary
                && snapshot.reserve.is_some(),
            mode: if snapshot.reserve.is_some() {
                dock_geometry::DockMode::Always
            } else {
                dock_geometry::DockMode::Smart
            },
            edge,
            side_width_logical,
            foreground: snapshot.foreground,
        };
        let output = dock_geometry::compute_display_region(&input);
        Ok(DisplayRegion {
            monitor_id: monitor.device,
            primary: monitor.primary,
            revision: 0,
            scale_factor: scale,
            bounds: physical_rect(output.bounds),
            reserved_edges: physical_insets(output.reserved_edges),
            usable: physical_rect(output.usable),
            dock_reservation: output.dock_reservation.map(|reservation| DockReservation {
                edge: edge_value(reservation.edge),
                width: reservation.width,
            }),
            content: physical_rect(output.content),
            bounds_local: logical_rect(output.bounds_local),
            usable_local: logical_rect(output.usable_local),
            reserved_edges_local: logical_insets(output.reserved_edges_local),
            dock_reservation_local: output.dock_reservation_local.map(|reservation| {
                DockReservationLocal {
                    edge: edge_value(reservation.edge),
                    width: reservation.width,
                }
            }),
            content_local: logical_rect(output.content_local),
        })
    }

    fn publish_region(app: &tauri::AppHandle, mut region: DisplayRegion) -> DisplayRegion {
        let mut guard = match region_cell().lock() {
            Ok(guard) => guard,
            Err(_) => return region,
        };
        if let Some(last) = guard.as_ref() {
            let mut probe = region.clone();
            probe.revision = last.revision;
            if *last == probe {
                return last.clone();
            }
        }
        let revision = REGION_REVISION.fetch_add(1, Ordering::SeqCst) + 1;
        region.revision = revision;
        *guard = Some(region.clone());
        drop(guard);
        let _ = app.emit("dock-display-region-changed", &region);
        region
    }

    /// 仅 side 布局（调用过 dock_apply_system_bars）或接管/预留期间运行的变化监听；
    /// 原布局（只走旧命令）不启动轮询，换屏/DPI 变化时 side 布局仍能更新 revision。
    fn ensure_region_watcher(app: &tauri::AppHandle) {
        if REGION_WATCHER_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        let handle = app.clone();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(std::time::Duration::from_millis(800));
                if crate::shutdown::is_shutting_down() {
                    break;
                }
                if !SIDE_LAYOUT_ACTIVE.load(Ordering::SeqCst) {
                    break;
                }
                if let Ok(region) = compute_region(&handle) {
                    let _ = publish_region(&handle, region);
                }
            }
            REGION_WATCHER_STARTED.store(false, Ordering::SeqCst);
        });
    }

    pub(super) fn apply_system_bars(
        app: &tauri::AppHandle,
        request: SystemBarsRequest,
    ) -> Result<SystemBarsState, String> {
        SIDE_LAYOUT_ACTIVE.store(true, Ordering::SeqCst);
        ensure_region_watcher(app);
        let target_primary = match request.monitor_id.as_deref().map(str::trim) {
            None | Some("") => true,
            Some(id) => match enumerate_monitors()
                .into_iter()
                .find(|monitor| monitor.device.eq_ignore_ascii_case(id))
            {
                Some(monitor) => monitor.primary,
                None => true,
            },
        };
        let reserve = request.reserve.as_ref().map(|reserve| {
            let width = if reserve.width_logical.is_finite() && reserve.width_logical > 0.0 {
                reserve.width_logical
            } else {
                dock_geometry::DEFAULT_SIDE_WIDTH_LOGICAL
            };
            (edge_from_value(reserve.edge), width)
        });
        let bars = crate::taskbar::BarsRequest {
            takeover: request.takeover,
            reserve,
            target_primary,
            foreground: foreground_from_value(request.foreground),
        };
        let snapshot = crate::taskbar::apply_bars(bars);
        let region = publish_region(app, compute_region(app)?);
        Ok(SystemBarsState {
            takeover_requested: snapshot.takeover_requested,
            takeover_active: snapshot.takeover_active,
            original_mode: snapshot.original_mode,
            failure: snapshot.failure,
            revision: region.revision,
            region,
        })
    }

    pub(super) fn display_region(app: &tauri::AppHandle) -> Result<DisplayRegion, String> {
        let region = compute_region(app)?;
        Ok(publish_region(app, region))
    }
}

#[cfg(target_os = "windows")]
pub(crate) use imp::process_path;
#[cfg(target_os = "windows")]
use imp::{
    activate_window, app_icon, close_window, list_windows, minimize_window, open_notifications,
    open_start, open_task_manager, open_task_view, overlay_monitor, resolve_shortcut, screen_state,
    show_desktop, status_snapshot, toggle_ime, window_thumbnail,
};

// ---------------------------------------------------------------------------
// Non-Windows stubs (Dock 仅 Windows 生效)
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "windows"))]
fn list_windows() -> Vec<DockWindowItem> {
    Vec::new()
}

#[cfg(not(target_os = "windows"))]
fn activate_window(_window_id: &str, _toggle: bool) -> Result<(), String> {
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

#[cfg(not(target_os = "windows"))]
fn window_thumbnail(_window_id: &str, _max_width: u32, _max_height: u32) -> Option<String> {
    None
}

#[cfg(not(target_os = "windows"))]
fn overlay_monitor(_app: &tauri::AppHandle) -> Option<DockOverlayMonitor> {
    None
}

#[cfg(not(target_os = "windows"))]
fn resolve_shortcut(_path: &str) -> Option<String> {
    None
}

#[cfg(not(target_os = "windows"))]
fn open_start() -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn open_task_view() -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn open_notifications() -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn show_desktop() -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn toggle_ime() -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
fn open_task_manager() -> Result<(), String> {
    Err("Dock 仅支持 Windows".to_string())
}

#[cfg(not(target_os = "windows"))]
async fn status_snapshot() -> DockStatusSnapshot {
    DockStatusSnapshot {
        ime: "en".to_string(),
        volume: None,
        muted: None,
        wifi_supported: false,
        wifi_connected: None,
        battery_percent: None,
        battery_charging: None,
    }
}
