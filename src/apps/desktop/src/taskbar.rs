//! 自研 Windows 任务栏接管（仅 Windows 生效；参考 WinRust topbar 的 `taskbar.rs` /
//! `taskbar_rehide.rs` 与 ReShell 看门狗思路，独立实现）。
//!
//! 解决的问题：Ai00-X Dock / 侧边任务栏贴底或贴边替代任务栏时，不能只是把任务栏藏起来——
//! 还要正确处理「原任务栏」的状态保存/恢复、Explorer 反显、工作区释放/预留，以及客户端
//! 崩溃/被强杀后的兜底。
//!
//! 机制：
//! 1. **只接管主屏任务栏**：仅操作 Explorer 的主屏 `Shell_TrayWnd`（经
//!    `dock_tray_host::explorer()` 排除本进程托盘宿主）；`Shell_SecondaryTrayWnd`（副屏任务栏）
//!    一律不隐藏、不改状态、不写其工作区，保留其他系统栏占位。
//! 2. **保存原状态**：隐藏前通过 `ABM_GETSTATE` 记住原任务栏模式（`ABS_ALWAYSONTOP` /
//!    `ABS_AUTOHIDE`）、主屏显示器矩形与主屏工作区，写入 `<数据目录>/dock-taskbar-state.txt`
//!    （带版本号；已存在状态文件时以文件为准，崩溃残留保护；兼容读取旧版两行格式）。
//! 3. **隐藏**：对主屏任务栏 `ABM_SETSTATE` 切到自动隐藏（释放 Windows 预留的 48px 工作区），
//!    再 `ShowWindowAsync(SW_HIDE)` 非阻塞隐藏；主屏工作区用 `SPI_SETWORKAREA` 设为
//!    `dock_geometry` 计算出的目标矩形（扣除其他 AppBar 占位；常驻模式再扣除侧栏条带）。
//! 4. **重隐**：`SetWinEventHook(EVENT_OBJECT_SHOW..EVENT_OBJECT_UNCLOAKED)` + 250ms 定时
//!    扫描，Explorer 悬停/重启把主屏任务栏反显时立刻 `ShowWindowAsync(SW_HIDE)`；带每窗口
//!    限流（1s 最多 16 次）、8ms 去重、失败退避（50/200/500/1000ms）与模式复核。
//! 5. **恢复**：`ABM_SETSTATE` 还回原模式 + `ShowWindow(SW_SHOWNA)` + 拓扑一致时恢复保存的
//!    工作区（拓扑变化不写回失效矩形），删除状态文件。
//! 6. **崩溃兜底**：隐藏期间拉起同 exe 的守护进程 `--taskbar-guardian`（stdin 管道与父进程
//!    相连）；父进程正常退出、崩溃或被强杀导致管道 EOF 时，守护进程读取状态文件恢复任务栏。
//!    守护进程拉起失败则回滚接管，避免崩溃后无任务栏可用。
//! 7. **共存保护**：检测到 WinRust `topbar` 窗口在运行时拒绝接管，保留系统入口。
//! 8. **独立外壳**：`--desktop-shell` 强制接管（无 Explorer 任务栏），退出/崩溃由守护进程恢复
//!    Explorer 桌面。

use crate::dock_geometry::{DockEdge, ForegroundKind, InsetsI};

/// 守护进程命令行参数。
const GUARDIAN_ARG: &str = "--taskbar-guardian";

/// 系统栏应用请求（由 dock.rs 的 `dock_apply_system_bars` 转换传入）。
pub(crate) struct BarsRequest {
    /// 是否请求接管隐藏主屏任务栏。
    pub takeover: bool,
    /// 常驻预留：`Some((停靠边, 侧栏逻辑宽度))`；`None` 表示不预留。
    pub reserve: Option<(DockEdge, f64)>,
    /// 目标显示器是否主屏（仅主屏允许预留；SPI_SETWORKAREA 只作用于主屏）。
    pub target_primary: bool,
    /// 前台窗口状态（记录用；常驻全屏仍保持预留）。
    pub foreground: ForegroundKind,
}

/// 系统栏当前状态快照（供 dock.rs 组装 `SystemBarsState` 与显示区域）。
#[derive(Clone)]
pub(crate) struct BarsSnapshot {
    pub takeover_requested: bool,
    pub takeover_active: bool,
    pub original_mode: Option<u32>,
    pub failure: Option<String>,
    pub reserve: Option<(DockEdge, f64)>,
    pub target_primary: bool,
    pub foreground: ForegroundKind,
    /// 接管期间主屏上其他 AppBar 的占位（物理像素）；未接管时为 None。
    pub other_insets: Option<InsetsI>,
}

impl Default for BarsSnapshot {
    fn default() -> Self {
        Self {
            takeover_requested: false,
            takeover_active: false,
            original_mode: None,
            failure: None,
            reserve: None,
            target_primary: true,
            foreground: ForegroundKind::Normal,
            other_insets: None,
        }
    }
}

#[tauri::command]
pub fn desktop_shell_mode() -> bool {
    #[cfg(windows)]
    return standalone();
    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
pub fn standalone() -> bool {
    std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--desktop-shell"))
        || std::env::var("AI00_X_STANDALONE_DESKTOP").as_deref() == Ok("1")
}

#[cfg(windows)]
pub fn prepare_shell() -> Result<(), String> {
    if !standalone() {
        return Ok(());
    }
    if !unsafe { windows::Win32::UI::WindowsAndMessaging::GetShellWindow() }.is_invalid()
        || crate::dock_tray_host::explorer().is_some()
    {
        return Err("已有桌面外壳，取消独立启动".into());
    }
    imp::ensure_guardian()
}

/// 托盘桥接临时显示任务栏期间置位：重隐守护与 WinEvent 回调在此期间暂停。
static BRIDGE_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 由托盘桥接设置忙碌状态（跨平台安全；仅 Windows 桥接实际使用）。
pub(crate) fn set_bridge_busy(busy: bool) {
    BRIDGE_BUSY.store(busy, std::sync::atomic::Ordering::SeqCst);
}

fn bridge_busy() -> bool {
    BRIDGE_BUSY.load(std::sync::atomic::Ordering::SeqCst)
}

/// 若当前进程由 `--taskbar-guardian` 启动：阻塞等待父进程退出（stdin EOF），
/// 然后按状态文件恢复被隐藏的系统任务栏，并退出。
pub fn try_run_from_args() -> bool {
    if !std::env::args().any(|arg| arg == GUARDIAN_ARG) {
        return false;
    }
    use std::io::Read;
    let mut stdin = std::io::stdin();
    let mut buf = [0u8; 64];
    loop {
        match stdin.read(&mut buf) {
            Ok(0) => break,
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    #[cfg(target_os = "windows")]
    imp::recover_from_state_file();
    #[cfg(target_os = "windows")]
    if standalone()
        && unsafe { windows::Win32::UI::WindowsAndMessaging::GetShellWindow() }.is_invalid()
    {
        // 独立试用结束（包括主进程崩溃），让当前会话重新拥有 Windows 桌面。
        if let Some(root) = std::env::var_os("SystemRoot") {
            let _ = std::process::Command::new(std::path::PathBuf::from(root).join("explorer.exe"))
                .env_remove("AI00_X_STANDALONE_DESKTOP")
                .env_remove("AI00_X_NATIVE_TRAY")
                .spawn();
        }
    }
    true
}

/// 启动恢复：上次异常退出遗留了任务栏隐藏状态文件时，先把系统任务栏恢复。
pub fn recover_if_marked() {
    #[cfg(target_os = "windows")]
    imp::recover_from_state_file();
}

/// 退出清理：若仍处于接管状态则恢复系统任务栏。
pub fn restore_on_exit() {
    #[cfg(target_os = "windows")]
    imp::restore_on_exit();
}

/// 隐藏 / 恢复系统任务栏（旧 Dock 兼容命令；映射到不预留的系统栏请求）。
/// 返回操作后是否处于「由本进程接管（任务栏已隐藏）」状态；检测到 WinRust topbar 等
/// 第三方接管时返回 `false`。
#[tauri::command]
pub async fn dock_set_taskbar_hidden(hidden: bool) -> Result<bool, String> {
    crate::dock::note_legacy_dock_mode();
    tokio::task::spawn_blocking(move || set_hidden(hidden))
        .await
        .map_err(|error| format!("dock taskbar task failed: {error}"))?
}

/// 应用系统栏接管/预留（M1 v1 接口实现入口）。
pub(crate) fn apply_bars(request: BarsRequest) -> BarsSnapshot {
    #[cfg(target_os = "windows")]
    {
        imp::apply_bars(request)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = request;
        BarsSnapshot::default()
    }
}

/// 读取系统栏当前状态快照。
pub(crate) fn bars_snapshot() -> BarsSnapshot {
    #[cfg(target_os = "windows")]
    {
        imp::bars_snapshot()
    }
    #[cfg(not(target_os = "windows"))]
    {
        BarsSnapshot::default()
    }
}

#[cfg(windows)]
pub(crate) use imp::active;
#[cfg(target_os = "windows")]
use imp::set_hidden;

#[cfg(not(target_os = "windows"))]
fn set_hidden(_hidden: bool) -> Result<bool, String> {
    Ok(false)
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod imp {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::{SystemTime, UNIX_EPOCH};

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::Shell::{
        SHAppBarMessage, ABM_GETSTATE, ABM_SETSTATE, ABS_ALWAYSONTOP, ABS_AUTOHIDE, APPBARDATA,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, FindWindowW, GetClassNameW, GetMessageW, GetWindowRect, IsWindow,
        IsWindowVisible, SetTimer, ShowWindow, ShowWindowAsync, SystemParametersInfoW,
        TranslateMessage, EVENT_OBJECT_SHOW, EVENT_OBJECT_UNCLOAKED, MSG, SPIF_SENDCHANGE,
        SPI_SETWORKAREA, SW_HIDE, SW_SHOWNA, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
        WM_TIMER,
    };

    use super::{BarsRequest, BarsSnapshot};
    use crate::dock_geometry::{
        compute_display_region, insets_from_rects, saved_work_area_applicable, DockEdge, DockMode,
        ForegroundKind, InsetsI, RectI, RegionInput,
    };

    /// 隐藏期间的模式复核/重隐扫描周期。
    const SWEEP_INTERVAL_MS: u32 = 250;
    /// 每个任务栏窗口的重隐限流窗口（毫秒）与最大次数。
    const REHIDE_WINDOW_MS: u64 = 1000;
    const REHIDE_MAX_PER_WINDOW: u32 = 16;
    /// 8ms 去重（ShowWindowAsync 投递后的冷却时间）。
    const REHIDE_DEDUPE_MS: u64 = 8;
    /// 重隐后模式复核延迟。
    const REHIDE_RECHECK_MS: u64 = 50;
    /// 重隐失败退避序列（毫秒）。
    const REHIDE_BACKOFF_MS: [u64; 4] = [50, 200, 500, 1000];
    /// 隐藏期间请求原任务栏进入的模式：自动隐藏（释放工作区条带）+ 置顶。
    const WANTED_STATE: usize = (ABS_AUTOHIDE | ABS_ALWAYSONTOP) as usize;
    /// 工作区兜底修正节流（毫秒）。
    const WORKAREA_FIX_MIN_GAP_MS: u64 = 1000;

    const STATE_FILE_NAME: &str = "dock-taskbar-state.txt";
    const LEGACY_MARKER_NAME: &str = ".dock_taskbar_hidden";
    const STATE_FILE_VERSION: u32 = 2;

    static DESIRED_HIDDEN: AtomicBool = AtomicBool::new(false);
    static ENGINE_STARTED: AtomicBool = AtomicBool::new(false);
    static LAST_WORKAREA_FIX_MS: AtomicU64 = AtomicU64::new(0);

    fn slots() -> &'static Mutex<HashMap<isize, RehideSlot>> {
        static SLOTS: OnceLock<Mutex<HashMap<isize, RehideSlot>>> = OnceLock::new();
        SLOTS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn guardian_cell() -> &'static Mutex<Option<GuardianChild>> {
        static GUARDIAN: OnceLock<Mutex<Option<GuardianChild>>> = OnceLock::new();
        GUARDIAN.get_or_init(|| Mutex::new(None))
    }

    fn applied() -> &'static Mutex<AppliedState> {
        static APPLIED: OnceLock<Mutex<AppliedState>> = OnceLock::new();
        APPLIED.get_or_init(|| Mutex::new(AppliedState::default()))
    }

    /// 当前系统栏应用状态（进程内真值）。
    struct AppliedState {
        takeover_requested: bool,
        takeover_active: bool,
        reserve: Option<(DockEdge, f64)>,
        target_primary: bool,
        foreground: ForegroundKind,
        failure: Option<String>,
        original_mode: Option<u32>,
        other_insets: Option<InsetsI>,
    }

    impl Default for AppliedState {
        fn default() -> Self {
            Self {
                takeover_requested: false,
                takeover_active: false,
                reserve: None,
                target_primary: true,
                foreground: ForegroundKind::Normal,
                failure: None,
                original_mode: None,
                other_insets: None,
            }
        }
    }

    fn snapshot_from(state: &AppliedState) -> BarsSnapshot {
        BarsSnapshot {
            takeover_requested: state.takeover_requested,
            takeover_active: state.takeover_active,
            original_mode: state.original_mode,
            failure: state.failure.clone(),
            reserve: state.reserve,
            target_primary: state.target_primary,
            foreground: state.foreground,
            other_insets: state.other_insets,
        }
    }

    pub(super) fn bars_snapshot() -> BarsSnapshot {
        match applied().lock() {
            Ok(state) => snapshot_from(&state),
            Err(_) => BarsSnapshot::default(),
        }
    }

    /// 隐藏前保存的原任务栏状态（模式位 + 主屏显示器矩形 + 主屏工作区）。
    #[derive(Clone, Copy)]
    struct SavedTaskbarState {
        mode: usize,
        work: Option<RECT>,
        monitor: Option<RECT>,
    }

    /// 每个任务栏窗口的重隐状态（WinRust `RehideSlot` 精简版）。
    #[derive(Clone, Copy)]
    struct RehideSlot {
        window_start_ms: u64,
        count: u32,
        in_flight_until_ms: u64,
        retry_after_ms: u64,
        fail_count: u32,
        mode_recheck_due_ms: Option<u64>,
        asked_state: Option<usize>,
    }

    impl RehideSlot {
        fn new(now: u64) -> Self {
            Self {
                window_start_ms: now,
                count: 0,
                in_flight_until_ms: 0,
                retry_after_ms: 0,
                fail_count: 0,
                mode_recheck_due_ms: Some(now.saturating_add(REHIDE_RECHECK_MS)),
                asked_state: None,
            }
        }
    }

    struct GuardianChild {
        child: Child,
    }

    fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or_default()
    }

    fn state_dir() -> Option<PathBuf> {
        Some(ai00_x_core::infrastructure::get_path_manager_arc().user_data_dir())
    }

    fn state_file_path() -> Option<PathBuf> {
        Some(state_dir()?.join(STATE_FILE_NAME))
    }

    fn rect_to_csv(rect: RECT) -> String {
        format!("{},{},{},{}", rect.left, rect.top, rect.right, rect.bottom)
    }

    fn parse_rect_csv(text: &str) -> Option<RECT> {
        let parts: Vec<i32> = text
            .split(',')
            .filter_map(|part| part.trim().parse::<i32>().ok())
            .collect();
        if parts.len() != 4 {
            return None;
        }
        let rect = RECT {
            left: parts[0],
            top: parts[1],
            right: parts[2],
            bottom: parts[3],
        };
        if rect.right <= rect.left || rect.bottom <= rect.top {
            return None;
        }
        Some(rect)
    }

    fn read_saved_state() -> Option<SavedTaskbarState> {
        let path = state_file_path()?;
        let text = std::fs::read_to_string(path).ok()?;
        let mut lines = text.lines();
        let first = lines.next()?.trim();
        if let Some(rest) = first.strip_prefix("version=") {
            let _version: u32 = rest.trim().parse().ok()?;
            let mut mode = 0usize;
            let mut work = None;
            let mut monitor = None;
            for line in lines {
                let line = line.trim();
                let Some((key, value)) = line.split_once('=') else {
                    continue;
                };
                match key.trim() {
                    "mode" => mode = value.trim().parse().ok()?,
                    "work" => work = parse_rect_csv(value.trim()),
                    "monitor" => monitor = parse_rect_csv(value.trim()),
                    _ => {}
                }
            }
            return Some(SavedTaskbarState {
                mode,
                work,
                monitor,
            });
        }
        // 旧版 v1：首行模式位，次行工作区。
        let mode: usize = first.parse().ok()?;
        let work = lines.next().and_then(parse_rect_csv);
        Some(SavedTaskbarState {
            mode,
            work,
            monitor: None,
        })
    }

    fn write_state_file(state: SavedTaskbarState) {
        let Some(path) = state_file_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut text = format!("version={STATE_FILE_VERSION}\nmode={}\n", state.mode);
        if let Some(monitor) = state.monitor {
            text.push_str(&format!("monitor={}\n", rect_to_csv(monitor)));
        }
        if let Some(work) = state.work {
            text.push_str(&format!("work={}\n", rect_to_csv(work)));
        }
        let _ = std::fs::write(&path, text);
    }

    fn remove_state_file() {
        if let Some(dir) = state_dir() {
            let _ = std::fs::remove_file(dir.join(STATE_FILE_NAME));
            // 兼容旧版 Phase 1 的布尔标记文件
            let _ = std::fs::remove_file(dir.join(LEGACY_MARKER_NAME));
        }
    }

    fn mode_bits(state: usize) -> usize {
        state & (ABS_ALWAYSONTOP as usize | ABS_AUTOHIDE as usize)
    }

    fn rect_i(rect: RECT) -> RectI {
        RectI {
            x: rect.left,
            y: rect.top,
            width: (rect.right - rect.left).max(0),
            height: (rect.bottom - rect.top).max(0),
        }
    }

    fn rect_from_i(rect: RectI) -> RECT {
        RECT {
            left: rect.x,
            top: rect.y,
            right: rect.x.saturating_add(rect.width),
            bottom: rect.y.saturating_add(rect.height),
        }
    }

    // ---- Win32 基础操作 ----

    unsafe fn is_primary_taskbar(hwnd: HWND) -> bool {
        if crate::dock_tray_host::is_host(hwnd) {
            return false;
        }
        let mut buffer = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buffer);
        if len <= 0 {
            return false;
        }
        let class = String::from_utf16_lossy(&buffer[..len as usize]);
        class == "Shell_TrayWnd"
    }

    /// Explorer 的主屏任务栏窗口（排除本进程托盘宿主；不含 `Shell_SecondaryTrayWnd`）。
    unsafe fn primary_taskbar() -> Option<HWND> {
        crate::dock_tray_host::explorer()
            .filter(|hwnd| !hwnd.is_invalid() && IsWindow(Some(*hwnd)).as_bool())
    }

    unsafe fn get_state(hwnd: HWND) -> usize {
        let mut abd = APPBARDATA {
            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
            hWnd: hwnd,
            uCallbackMessage: 0,
            uEdge: 0,
            rc: RECT::default(),
            lParam: LPARAM(0),
        };
        SHAppBarMessage(ABM_GETSTATE, &mut abd) as usize
    }

    unsafe fn set_state(hwnd: HWND, state: usize) {
        let mut abd = APPBARDATA {
            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
            hWnd: hwnd,
            uCallbackMessage: 0,
            uEdge: 0,
            rc: RECT::default(),
            lParam: LPARAM(state as isize),
        };
        let _ = SHAppBarMessage(ABM_SETSTATE, &mut abd);
    }

    /// 主屏显示器矩形与工作区（物理像素）。
    unsafe fn primary_monitor_rects() -> Option<(RECT, RECT)> {
        let monitor = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT::default(),
            rcWork: RECT::default(),
            dwFlags: 0,
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return None;
        }
        Some((info.rcMonitor, info.rcWork))
    }

    /// 主屏 DPI 缩放（1.0 / 1.25 / 1.5 / 1.75 / 2.0）。
    unsafe fn primary_scale() -> f64 {
        let hmon = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        match GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) {
            Ok(()) if dpi_x > 0 => f64::from(dpi_x) / 96.0,
            _ => 1.0,
        }
    }

    fn set_work_area(rect: RECT) {
        let mut value = rect;
        // SAFETY: 将主屏工作区设置为给定矩形；指针仅在调用期间有效。
        unsafe {
            let _ = SystemParametersInfoW(
                SPI_SETWORKAREA,
                0,
                Some((&mut value as *mut RECT).cast::<c_void>()),
                SPIF_SENDCHANGE,
            );
        }
    }

    /// 任务栏在显示器边界上占用的条带厚度（物理像素）。
    unsafe fn taskbar_insets(tray: Option<HWND>, monitor: RECT) -> InsetsI {
        let Some(tray) = tray else {
            return InsetsI::default();
        };
        let mut rect = RECT::default();
        if GetWindowRect(tray, &mut rect).is_err() {
            return InsetsI::default();
        }
        let clipped = RECT {
            left: rect.left.max(monitor.left),
            top: rect.top.max(monitor.top),
            right: rect.right.min(monitor.right),
            bottom: rect.bottom.min(monitor.bottom),
        };
        if clipped.right <= clipped.left || clipped.bottom <= clipped.top {
            return InsetsI::default();
        }
        if clipped.left <= monitor.left {
            InsetsI::new(clipped.right - monitor.left, 0, 0, 0)
        } else if clipped.right >= monitor.right {
            InsetsI::new(0, 0, monitor.right - clipped.left, 0)
        } else if clipped.top <= monitor.top {
            InsetsI::new(0, clipped.bottom - monitor.top, 0, 0)
        } else if clipped.bottom >= monitor.bottom {
            InsetsI::new(0, 0, 0, monitor.bottom - clipped.top)
        } else {
            InsetsI::default()
        }
    }

    /// 扣除主屏任务栏后的其他 AppBar 占位（物理像素）。
    fn other_appbar_insets(monitor: RECT, work: RECT, taskbar: InsetsI) -> InsetsI {
        let total = insets_from_rects(rect_i(monitor), rect_i(work));
        InsetsI {
            left: (total.left - taskbar.left).max(0),
            top: (total.top - taskbar.top).max(0),
            right: (total.right - taskbar.right).max(0),
            bottom: (total.bottom - taskbar.bottom).max(0),
        }
    }

    /// 按当前请求计算主屏应设置的工作区（扣除其他 AppBar 占位；常驻预留再扣除侧栏条带）。
    fn desired_work_area(
        reserve: Option<(DockEdge, f64)>,
        target_primary: bool,
        other: InsetsI,
    ) -> Option<RECT> {
        let (monitor, _) = unsafe { primary_monitor_rects() }?;
        let scale = unsafe { primary_scale() };
        let (edge, width_logical) = reserve.unwrap_or((DockEdge::Left, 0.0));
        let input = RegionInput {
            bounds: rect_i(monitor),
            scale_factor: scale,
            reserved_edges: other,
            takeover_active: true,
            reserve_allowed: target_primary && reserve.is_some(),
            mode: if reserve.is_some() {
                DockMode::Always
            } else {
                DockMode::Smart
            },
            edge,
            side_width_logical: width_logical,
            foreground: ForegroundKind::Normal,
        };
        let region = compute_display_region(&input);
        Some(rect_from_i(region.content))
    }

    unsafe fn apply_work_area(
        reserve: Option<(DockEdge, f64)>,
        target_primary: bool,
        other: InsetsI,
    ) {
        if let Some(rect) = desired_work_area(reserve, target_primary, other) {
            LAST_WORKAREA_FIX_MS.store(now_ms(), Ordering::SeqCst);
            set_work_area(rect);
        }
    }

    /// 隐藏期间保持主屏工作区等于目标矩形（被 Explorer/其他程序还原时兜底修正，1s 节流）。
    unsafe fn ensure_work_area() {
        if super::bridge_busy() || !DESIRED_HIDDEN.load(Ordering::SeqCst) {
            return;
        }
        let (reserve, target_primary, other) = match applied().lock() {
            Ok(state) => (
                state.reserve,
                state.target_primary,
                state.other_insets.unwrap_or_default(),
            ),
            Err(_) => return,
        };
        let Some(expected) = desired_work_area(reserve, target_primary, other) else {
            return;
        };
        let Some((_, work)) = primary_monitor_rects() else {
            return;
        };
        if work.left == expected.left
            && work.top == expected.top
            && work.right == expected.right
            && work.bottom == expected.bottom
        {
            return;
        }
        let now = now_ms();
        let last = LAST_WORKAREA_FIX_MS.load(Ordering::SeqCst);
        if now.saturating_sub(last) < WORKAREA_FIX_MIN_GAP_MS {
            return;
        }
        LAST_WORKAREA_FIX_MS.store(now, Ordering::SeqCst);
        set_work_area(expected);
    }

    /// WinRust topbar 的窗口类名就是 `topbar`；它接管任务栏时我们不再抢。
    fn winrust_topbar_present() -> bool {
        // SAFETY: 只查询是否存在该类名窗口。
        unsafe { FindWindowW(w!("topbar"), PCWSTR::null()).is_ok() }
    }

    // ---- 重隐（ShowWindowAsync + 限流/去重/退避） ----

    unsafe fn submit_rehide(hwnd: HWND) {
        let now = now_ms();
        let key = hwnd.0 as isize;
        let should_submit = match slots().lock() {
            Ok(mut map) => {
                let slot = map.entry(key).or_insert_with(|| RehideSlot::new(now));
                if now.saturating_sub(slot.window_start_ms) >= REHIDE_WINDOW_MS {
                    slot.window_start_ms = now;
                    slot.count = 0;
                }
                if now < slot.retry_after_ms
                    || now < slot.in_flight_until_ms
                    || slot.count >= REHIDE_MAX_PER_WINDOW
                {
                    false
                } else {
                    slot.count = slot.count.saturating_add(1);
                    slot.in_flight_until_ms = now.saturating_add(REHIDE_DEDUPE_MS);
                    true
                }
            }
            Err(_) => false,
        };
        if !should_submit {
            return;
        }
        // WinRust 用 ShowWindowAsync：只投递消息，不阻塞在 Explorer 的 UI 线程上。
        let ok = ShowWindowAsync(hwnd, SW_HIDE).as_bool();
        if let Ok(mut map) = slots().lock() {
            if let Some(slot) = map.get_mut(&key) {
                if ok {
                    slot.fail_count = 0;
                    slot.retry_after_ms = 0;
                    slot.mode_recheck_due_ms = Some(now.saturating_add(REHIDE_RECHECK_MS));
                } else {
                    slot.fail_count = slot.fail_count.saturating_add(1);
                    match REHIDE_BACKOFF_MS.get(slot.fail_count as usize).copied() {
                        Some(delay) => {
                            slot.retry_after_ms = now.saturating_add(delay);
                            slot.mode_recheck_due_ms = Some(slot.retry_after_ms);
                        }
                        None => {
                            slot.retry_after_ms = u64::MAX;
                            slot.mode_recheck_due_ms = None;
                        }
                    }
                }
            }
        }
    }

    /// WinEvent 回调：只关心主屏任务栏窗口的「显示/取消隐身」事件，命中即异步再隐藏。
    unsafe extern "system" fn win_event_callback(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _id_thread: u32,
        _time: u32,
    ) {
        if super::bridge_busy() {
            return;
        }
        if !DESIRED_HIDDEN.load(Ordering::SeqCst) || hwnd.is_invalid() {
            return;
        }
        if event != EVENT_OBJECT_SHOW && event != EVENT_OBJECT_UNCLOAKED {
            return;
        }
        if !unsafe { is_primary_taskbar(hwnd) } {
            return;
        }
        if unsafe { IsWindowVisible(hwnd).as_bool() } {
            unsafe { submit_rehide(hwnd) };
        }
    }

    /// 周期扫描：主屏任务栏可见则再隐藏；复核模式位是否仍为自动隐藏；兜底主屏工作区。
    unsafe fn sweep_rehide() {
        if super::bridge_busy() || !DESIRED_HIDDEN.load(Ordering::SeqCst) {
            return;
        }
        if let Some(tray) = primary_taskbar() {
            if IsWindowVisible(tray).as_bool() {
                submit_rehide(tray);
            }
        }
        // 清理已销毁窗口（Explorer 重启后旧任务栏句柄失效）
        if let Ok(mut map) = slots().lock() {
            map.retain(|key, _| unsafe {
                let hwnd = HWND(*key as *mut c_void);
                IsWindow(Some(hwnd)).as_bool()
            });
        }

        let now = now_ms();
        let pending: Vec<(isize, Option<usize>)> = match slots().lock() {
            Ok(map) => map
                .iter()
                .filter(|(_, slot)| slot.mode_recheck_due_ms.is_some_and(|due| now >= due))
                .map(|(key, slot)| (*key, slot.asked_state))
                .collect(),
            Err(_) => Vec::new(),
        };
        for (key, asked_state) in pending {
            let hwnd = HWND(key as *mut c_void);
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() {
                continue;
            }
            let current = get_state(hwnd);
            let accepted = mode_bits(current) == mode_bits(WANTED_STATE);
            let mut next_asked = asked_state;
            let mut next_due = None;
            if accepted {
                // Explorer 已接受自动隐藏：清除请求记录，后续可再次触发
            } else if asked_state != Some(WANTED_STATE) {
                // 只请求一次同一状态，避免和 Explorer 抢循环
                set_state(hwnd, WANTED_STATE);
                next_asked = Some(WANTED_STATE);
                next_due = Some(now.saturating_add(REHIDE_RECHECK_MS));
            }
            if let Ok(mut map) = slots().lock() {
                if let Some(slot) = map.get_mut(&key) {
                    slot.asked_state = next_asked;
                    slot.mode_recheck_due_ms = next_due;
                }
            }
        }

        ensure_work_area();
    }

    /// 启动常驻线程：WinEvent 钩子 + 线程消息循环 + 250ms 定时扫描。
    fn ensure_engine_started() {
        if ENGINE_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(|| {
            // SAFETY: 钩子与定时器都挂在本线程消息队列上；线程常驻到进程退出。
            unsafe {
                let hook = SetWinEventHook(
                    EVENT_OBJECT_SHOW,
                    EVENT_OBJECT_UNCLOAKED,
                    None,
                    Some(win_event_callback),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                );
                let _ = SetTimer(None, 0, SWEEP_INTERVAL_MS, None);
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    if msg.message == WM_TIMER {
                        sweep_rehide();
                    } else {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
                if !hook.is_invalid() {
                    let _ = UnhookWinEvent(hook);
                }
            }
        });
    }

    // ---- 守护进程（防止崩溃/强杀后桌面无任务栏） ----

    pub(super) fn ensure_guardian() -> Result<(), String> {
        let Ok(mut guard) = guardian_cell().lock() else {
            return Err("无法锁定桌面守护进程".into());
        };
        let alive = guard
            .as_mut()
            .is_some_and(|g| matches!(g.child.try_wait(), Ok(None)));
        if alive {
            return Ok(());
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut command = Command::new(exe);
        if super::standalone() {
            command.env("AI00_X_STANDALONE_DESKTOP", "1");
        }
        match command
            .arg(super::GUARDIAN_ARG)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(child) => {
                *guard = Some(GuardianChild { child });
                log::info!("[taskbar] guardian started");
                Ok(())
            }
            Err(error) => Err(format!("failed to spawn guardian: {error}")),
        }
    }

    /// 关闭 stdin 管道，通知守护进程退出（此时状态文件已删除，它只做无操作退出）。
    fn release_guardian() {
        if let Ok(mut guard) = guardian_cell().lock() {
            *guard = None;
        }
    }

    // ---- 接管 / 恢复主流程 ----

    fn mark_failure(request: &BarsRequest, failure: &str) {
        let mut state = applied().lock().unwrap_or_else(|e| e.into_inner());
        state.takeover_requested = true;
        state.takeover_active = false;
        state.reserve = None;
        state.target_primary = request.target_primary;
        state.foreground = request.foreground;
        state.failure = Some(failure.to_string());
        state.other_insets = None;
    }

    fn hide_impl(request: &BarsRequest) {
        if winrust_topbar_present() {
            log::info!("[taskbar] WinRust topbar is running; skip self taskbar takeover");
            if DESIRED_HIDDEN.load(Ordering::SeqCst) {
                show_impl();
            }
            mark_failure(request, "winrust-topbar");
            return;
        }
        let tray = unsafe { primary_taskbar() };
        let native_tray_env = std::env::var("AI00_X_NATIVE_TRAY").as_deref() == Ok("1");
        if tray.is_none() && !super::standalone() && !native_tray_env {
            log::info!("[taskbar] no primary taskbar window; skip takeover");
            if DESIRED_HIDDEN.load(Ordering::SeqCst) {
                show_impl();
            }
            mark_failure(request, "no-taskbar");
            return;
        }

        let already = DESIRED_HIDDEN.load(Ordering::SeqCst);
        if !already {
            // 先保存原任务栏模式与主屏显示器矩形/工作区（已有状态文件说明之前崩溃残留，优先保留）
            if read_saved_state().is_none() {
                let mode = tray.map_or(0, |tray| unsafe { get_state(tray) });
                if let Some((monitor, work)) = unsafe { primary_monitor_rects() } {
                    write_state_file(SavedTaskbarState {
                        mode,
                        work: Some(work),
                        monitor: Some(monitor),
                    });
                }
            }
            let original_mode = read_saved_state().map(|state| state.mode as u32);
            let other = unsafe {
                match primary_monitor_rects() {
                    Some((monitor, work)) => {
                        let taskbar = taskbar_insets(tray, monitor);
                        other_appbar_insets(monitor, work, taskbar)
                    }
                    None => InsetsI::default(),
                }
            };
            DESIRED_HIDDEN.store(true, Ordering::SeqCst);
            let now = now_ms();
            if let Ok(mut map) = slots().lock() {
                map.clear();
                if let Some(tray) = tray {
                    map.insert(tray.0 as isize, RehideSlot::new(now));
                }
            }
            // SAFETY: 只操作主屏任务栏窗口与主屏工作区。
            unsafe {
                if let Some(tray) = tray {
                    set_state(tray, WANTED_STATE);
                    let _ = ShowWindowAsync(tray, SW_HIDE);
                }
                apply_work_area(request.reserve, request.target_primary, other);
            }
            ensure_engine_started();
            if let Err(error) = ensure_guardian() {
                // 守护进程拉起失败：回滚接管，防止崩溃后两个任务栏都不可用。
                log::warn!("[taskbar] {error}; rolling back takeover");
                show_impl();
                {
                    let mut state = applied().lock().unwrap_or_else(|e| e.into_inner());
                    state.original_mode = original_mode;
                }
                mark_failure(request, "guardian-failed");
                return;
            }
            {
                let mut state = applied().lock().unwrap_or_else(|e| e.into_inner());
                state.takeover_requested = true;
                state.takeover_active = true;
                state.reserve = request.reserve;
                state.target_primary = request.target_primary;
                state.foreground = request.foreground;
                state.failure = None;
                state.original_mode = original_mode;
                state.other_insets = Some(other);
            }
            log::info!("[taskbar] takeover active (primary taskbar only)");
        } else {
            // 已接管：仅更新预留/前台并重算主屏工作区。
            let other = {
                let state = applied().lock().unwrap_or_else(|e| e.into_inner());
                state.other_insets.unwrap_or_default()
            };
            // SAFETY: 只写主屏工作区。
            unsafe { apply_work_area(request.reserve, request.target_primary, other) };
            let mut state = applied().lock().unwrap_or_else(|e| e.into_inner());
            state.takeover_requested = true;
            state.takeover_active = true;
            state.reserve = request.reserve;
            state.target_primary = request.target_primary;
            state.foreground = request.foreground;
            state.failure = None;
        }
    }

    fn show_impl() {
        crate::dock_tray_host::stop();
        let was_hidden = DESIRED_HIDDEN.swap(false, Ordering::SeqCst);
        let saved = read_saved_state();
        if !was_hidden && saved.is_none() {
            if let Ok(mut state) = applied().lock() {
                state.takeover_requested = false;
                state.takeover_active = false;
                state.reserve = None;
                state.failure = None;
                state.other_insets = None;
            }
            return;
        }
        // 还原托盘桥接裁剪过的任务栏/溢出窗口区域
        crate::tray_bridge::restore_all_regions();
        let tray = unsafe { primary_taskbar() };
        // SAFETY: 只还回主屏任务栏模式、显示与主屏工作区。
        unsafe {
            if let Some(tray) = tray {
                if let Some(state) = saved {
                    set_state(tray, state.mode);
                }
                let _ = ShowWindow(tray, SW_SHOWNA);
            }
            if let Some(state) = saved {
                if let Some(work) = state.work {
                    if let Some((monitor, _)) = primary_monitor_rects() {
                        let current = rect_i(monitor);
                        let saved_work = rect_i(work);
                        let topology_ok = match state.monitor {
                            Some(saved_monitor) => saved_work_area_applicable(
                                rect_i(saved_monitor),
                                saved_work,
                                current,
                            ),
                            None => saved_work_area_applicable(current, saved_work, current),
                        };
                        if topology_ok {
                            set_work_area(work);
                        }
                    }
                }
            }
        }
        remove_state_file();
        if let Ok(mut map) = slots().lock() {
            map.clear();
        }
        release_guardian();
        if let Ok(mut state) = applied().lock() {
            state.takeover_requested = false;
            state.takeover_active = false;
            state.reserve = None;
            state.failure = None;
            state.original_mode = None;
            state.other_insets = None;
        }
        log::info!("[taskbar] restored (was_hidden={was_hidden})");
    }

    pub(crate) fn active() -> bool {
        DESIRED_HIDDEN.load(Ordering::SeqCst) && !winrust_topbar_present()
    }

    pub(super) fn apply_bars(request: BarsRequest) -> BarsSnapshot {
        if request.takeover {
            hide_impl(&request);
        } else {
            show_impl();
        }
        bars_snapshot()
    }

    pub(super) fn set_hidden(hidden: bool) -> Result<bool, String> {
        // Dock 首帧、重载和卸载都会请求还原，独立外壳的生命周期由主进程管理。
        if hidden || super::standalone() {
            let request = BarsRequest {
                takeover: true,
                reserve: None,
                target_primary: true,
                foreground: ForegroundKind::Normal,
            };
            hide_impl(&request);
            Ok(DESIRED_HIDDEN.load(Ordering::SeqCst))
        } else {
            show_impl();
            Ok(false)
        }
    }

    pub(super) fn restore_on_exit() {
        if DESIRED_HIDDEN.load(Ordering::SeqCst) || read_saved_state().is_some() {
            show_impl();
        } else {
            release_guardian();
        }
    }

    /// 读取残留状态文件并恢复主屏任务栏（启动恢复 / 守护进程父进程消失时调用）。
    pub(super) fn recover_from_state_file() {
        crate::tray_bridge::restore_all_regions();
        let Some(saved) = read_saved_state() else {
            remove_state_file();
            return;
        };
        log::warn!("[taskbar] restoring taskbar from leftover state file");
        DESIRED_HIDDEN.store(false, Ordering::SeqCst);
        // SAFETY: 只恢复主屏任务栏显示、原模式与主屏工作区。
        unsafe {
            if let Some(tray) = primary_taskbar() {
                set_state(tray, saved.mode);
                let _ = ShowWindow(tray, SW_SHOWNA);
            }
            if let Some(work) = saved.work {
                if let Some((monitor, _)) = primary_monitor_rects() {
                    let current = rect_i(monitor);
                    let saved_work = rect_i(work);
                    let topology_ok = match saved.monitor {
                        Some(saved_monitor) => {
                            saved_work_area_applicable(rect_i(saved_monitor), saved_work, current)
                        }
                        None => saved_work_area_applicable(current, saved_work, current),
                    };
                    if topology_ok {
                        set_work_area(work);
                    }
                }
            }
        }
        remove_state_file();
        if let Ok(mut state) = applied().lock() {
            state.takeover_requested = false;
            state.takeover_active = false;
            state.reserve = None;
            state.failure = None;
            state.other_insets = None;
        }
    }
}
