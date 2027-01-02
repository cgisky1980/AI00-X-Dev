//! 自研 Windows 任务栏接管（仅 Windows 生效；参考 WinRust topbar 的 `taskbar.rs` /
//! `taskbar_rehide.rs` 与 ReShell 看门狗思路，独立实现）。
//!
//! 解决的问题：Ai00-X Dock 贴底替代任务栏时，不能只是把任务栏藏起来——还要正确处理
//! 「原任务栏」的状态保存/恢复、Explorer 反显、工作区释放，以及客户端崩溃/被强杀后的兜底。
//!
//! 机制：
//! 1. **保存原状态**：隐藏前通过 `ABM_GETSTATE` 记住原任务栏模式（`ABS_ALWAYSONTOP` /
//!    `ABS_AUTOHIDE`）与主屏工作区，写入 `<数据目录>/dock-taskbar-state.txt`；
//!    已存在状态文件时以文件为准（崩溃残留保护）。
//! 2. **隐藏**：对 `Shell_TrayWnd` 与所有 `Shell_SecondaryTrayWnd` 先 `ABM_SETSTATE`
//!    切到自动隐藏（释放 Windows 预留的 48px 工作区），再 `ShowWindowAsync(SW_HIDE)`
//!    非阻塞隐藏；`SPI_SETWORKAREA` 兜底把主屏工作区铺满（节流 1s）。
//! 3. **重隐**：`SetWinEventHook(EVENT_OBJECT_SHOW..EVENT_OBJECT_UNCLOAKED)` + 250ms 定时
//!    扫描，Explorer 悬停/重启把任务栏反显时立刻 `ShowWindowAsync(SW_HIDE)`；带每窗口
//!    限流（1s 最多 16 次）、8ms 去重、失败退避（50/200/500/1000ms）与模式复核。
//! 4. **恢复**：`ABM_SETSTATE` 还回原模式 + `ShowWindow(SW_SHOWNA)` + 恢复保存的工作区，
//!    删除状态文件。
//! 5. **崩溃兜底**：隐藏期间拉起同 exe 的守护进程 `--taskbar-guardian`（stdin 管道与父进程
//!    相连）；父进程正常退出、崩溃或被强杀导致管道 EOF 时，守护进程读取状态文件恢复任务栏。
//! 6. **共存保护**：检测到 WinRust `topbar` 窗口在运行时直接跳过接管，避免与它抢工作区。

/// 守护进程命令行参数。
const GUARDIAN_ARG: &str = "--taskbar-guardian";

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

/// 隐藏 / 恢复系统任务栏（Dock 贴底替代任务栏）。
/// 返回操作后是否处于「由本进程接管（任务栏已隐藏）」状态；检测到 WinRust topbar 等
/// 第三方接管时返回 `false`。
#[tauri::command]
pub async fn dock_set_taskbar_hidden(hidden: bool) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || set_hidden(hidden))
        .await
        .map_err(|error| format!("dock taskbar task failed: {error}"))?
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
    use windows::Win32::UI::Shell::{
        SHAppBarMessage, ABM_GETSTATE, ABM_SETSTATE, ABS_ALWAYSONTOP, ABS_AUTOHIDE, APPBARDATA,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, EnumWindows, FindWindowW, GetClassNameW, GetMessageW, IsWindow,
        IsWindowVisible, SetTimer, ShowWindow, ShowWindowAsync, SystemParametersInfoW,
        TranslateMessage, EVENT_OBJECT_SHOW, EVENT_OBJECT_UNCLOAKED, MSG, SPIF_SENDCHANGE,
        SPI_SETWORKAREA, SW_HIDE, SW_SHOWNA, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
        WM_TIMER,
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

    /// 隐藏前保存的原任务栏状态（模式位 + 主屏工作区）。
    #[derive(Clone, Copy)]
    struct SavedTaskbarState {
        mode: usize,
        work: Option<RECT>,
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

    fn read_saved_state() -> Option<SavedTaskbarState> {
        let path = state_file_path()?;
        let text = std::fs::read_to_string(path).ok()?;
        let mut lines = text.lines();
        let mode: usize = lines.next()?.trim().parse().ok()?;
        let work = lines.next().and_then(|line| {
            let parts: Vec<i32> = line
                .split(',')
                .filter_map(|part| part.trim().parse::<i32>().ok())
                .collect();
            if parts.len() == 4 {
                Some(RECT {
                    left: parts[0],
                    top: parts[1],
                    right: parts[2],
                    bottom: parts[3],
                })
            } else {
                None
            }
        });
        Some(SavedTaskbarState { mode, work })
    }

    fn write_state_file(state: SavedTaskbarState) {
        let Some(path) = state_file_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let work_line = state
            .work
            .map(|r| format!("{},{},{},{}", r.left, r.top, r.right, r.bottom))
            .unwrap_or_default();
        let _ = std::fs::write(&path, format!("{}\n{}\n", state.mode, work_line));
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

    // ---- Win32 基础操作 ----

    unsafe fn is_taskbar_class(hwnd: HWND) -> bool {
        if crate::dock_tray_host::is_host(hwnd) {
            return false;
        }
        let mut buffer = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buffer);
        if len <= 0 {
            return false;
        }
        let class = String::from_utf16_lossy(&buffer[..len as usize]);
        class == "Shell_TrayWnd" || class == "Shell_SecondaryTrayWnd"
    }

    /// 收集 Explorer 的主任务栏与所有副屏任务栏。
    unsafe fn taskbar_windows() -> Vec<HWND> {
        struct Search {
            trays: Vec<HWND>,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
            let search = unsafe { &mut *(lparam.0 as *mut Search) };
            if unsafe { is_taskbar_class(hwnd) } && !search.trays.contains(&hwnd) {
                search.trays.push(hwnd);
            }
            true.into()
        }
        let mut search = Search { trays: Vec::new() };
        let _ = unsafe {
            EnumWindows(
                Some(callback),
                LPARAM((&mut search as *mut Search) as isize),
            )
        };
        search.trays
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

    /// 隐藏期间保持主屏工作区铺满（避开任务栏预留条带），1s 节流。
    unsafe fn ensure_full_workarea() {
        let Some((monitor, work)) = primary_monitor_rects() else {
            return;
        };
        let full = work.left == monitor.left
            && work.top == monitor.top
            && work.right == monitor.right
            && work.bottom == monitor.bottom;
        if full {
            return;
        }
        let now = now_ms();
        let last = LAST_WORKAREA_FIX_MS.load(Ordering::SeqCst);
        if now.saturating_sub(last) < WORKAREA_FIX_MIN_GAP_MS {
            return;
        }
        LAST_WORKAREA_FIX_MS.store(now, Ordering::SeqCst);
        set_work_area(monitor);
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

    /// WinEvent 回调：只关心任务栏窗口的「显示/取消隐身」事件，命中即异步再隐藏。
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
        if !unsafe { is_taskbar_class(hwnd) } {
            return;
        }
        if unsafe { IsWindowVisible(hwnd).as_bool() } {
            unsafe { submit_rehide(hwnd) };
        }
    }

    /// 周期扫描：可见的任务栏再隐藏；复核模式位是否仍为自动隐藏；兜底铺满工作区。
    unsafe fn sweep_rehide() {
        if super::bridge_busy() || !DESIRED_HIDDEN.load(Ordering::SeqCst) {
            return;
        }
        for tray in taskbar_windows() {
            if IsWindowVisible(tray).as_bool() {
                submit_rehide(tray);
            }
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

        ensure_full_workarea();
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

    fn hide_impl() {
        if DESIRED_HIDDEN.load(Ordering::SeqCst) {
            return;
        }
        if winrust_topbar_present() {
            log::info!("[taskbar] WinRust topbar is running; skip self taskbar takeover");
            return;
        }
        // SAFETY: 仅读取/操作 Explorer 任务栏窗口状态与主屏工作区。
        let trays = unsafe { taskbar_windows() };
        if trays.is_empty()
            && !super::standalone()
            && std::env::var("AI00_X_NATIVE_TRAY").as_deref() != Ok("1")
        {
            return;
        }
        // 先保存原任务栏模式与主屏工作区（已有状态文件说明之前崩溃残留，优先保留）
        if read_saved_state().is_none() {
            let mode = trays.first().map_or(0, |tray| unsafe { get_state(*tray) });
            let work = unsafe { primary_monitor_rects().map(|(_, work)| work) };
            write_state_file(SavedTaskbarState { mode, work });
        }
        DESIRED_HIDDEN.store(true, Ordering::SeqCst);
        let now = now_ms();
        if let Ok(mut map) = slots().lock() {
            map.clear();
            for tray in &trays {
                map.insert(tray.0 as isize, RehideSlot::new(now));
            }
        }
        // SAFETY: 只操作任务栏窗口与主屏工作区。
        unsafe {
            for tray in &trays {
                set_state(*tray, WANTED_STATE);
                let _ = ShowWindowAsync(*tray, SW_HIDE);
            }
            if let Some((monitor, _)) = primary_monitor_rects() {
                LAST_WORKAREA_FIX_MS.store(now, Ordering::SeqCst);
                set_work_area(monitor);
            }
        }
        ensure_engine_started();
        if let Err(error) = ensure_guardian() {
            log::warn!("[taskbar] {error}");
        }
        log::info!("[taskbar] takeover active (trays={})", trays.len());
    }

    fn show_impl() {
        crate::dock_tray_host::stop();
        let was_hidden = DESIRED_HIDDEN.swap(false, Ordering::SeqCst);
        let saved = read_saved_state();
        if !was_hidden && saved.is_none() {
            return;
        }
        // 还原托盘桥接裁剪过的任务栏/溢出窗口区域
        crate::tray_bridge::restore_all_regions();
        let trays = unsafe { taskbar_windows() };
        // SAFETY: 还回原任务栏模式并恢复显示与工作区。
        unsafe {
            for tray in &trays {
                if let Some(state) = saved {
                    set_state(*tray, state.mode);
                }
                let _ = ShowWindow(*tray, SW_SHOWNA);
            }
        }
        if let Some(state) = saved {
            if let Some(work) = state.work {
                set_work_area(work);
            }
        }
        remove_state_file();
        if let Ok(mut map) = slots().lock() {
            map.clear();
        }
        release_guardian();
        log::info!("[taskbar] restored (was_hidden={was_hidden})");
    }

    pub(crate) fn active() -> bool {
        DESIRED_HIDDEN.load(Ordering::SeqCst) && !winrust_topbar_present()
    }

    pub(super) fn set_hidden(hidden: bool) -> Result<bool, String> {
        // Dock 首帧、重载和卸载都会请求还原，独立外壳的生命周期由主进程管理。
        if hidden || super::standalone() {
            hide_impl();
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

    /// 读取残留状态文件并恢复任务栏（启动恢复 / 守护进程父进程消失时调用）。
    pub(super) fn recover_from_state_file() {
        crate::tray_bridge::restore_all_regions();
        let Some(saved) = read_saved_state() else {
            remove_state_file();
            return;
        };
        log::warn!("[taskbar] restoring taskbar from leftover state file");
        DESIRED_HIDDEN.store(false, Ordering::SeqCst);
        // SAFETY: 只恢复任务栏显示、原模式与工作区。
        unsafe {
            for tray in taskbar_windows() {
                set_state(tray, saved.mode);
                let _ = ShowWindow(tray, SW_SHOWNA);
            }
        }
        if let Some(work) = saved.work {
            set_work_area(work);
        }
        remove_state_file();
    }
}
