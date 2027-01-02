//! Windows 原生流体光标覆盖层。
//!
//! - 全虚拟屏透明穿透分层窗口（`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST |
//!   WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`），逐帧仅提交脏矩形
//! - 全局光标槽位保护：16 个标准光标槽位替换为带哨兵热点的透明光标，由热点反查当前
//!   指针形状；退出 / 失焦 / 父进程消失时通过 `SPI_SETCURSORS` 与守护进程恢复
//! - 桌面背景采样：优先 Magnification API（`MW_FILTERMODE_EXCLUDE` 排除自身覆盖层），
//!   不可用时退化为 GDI `BitBlt`，供亚像素实时反色使用

use std::ffi::c_void;
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};

use windows::core::{BOOL, PCWSTR};
use windows::Win32::Foundation::{
    COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, MonitorFromPoint,
    ReleaseDC, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    BLENDFUNCTION, DIB_RGB_COLORS, HBRUSH, HDC, HGDIOBJ, MONITOR_DEFAULTTONEAREST, SRCCOPY,
};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Threading::{
    CreateWaitableTimerExW, SetWaitableTimer, WaitForSingleObject,
    CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
};
use windows::Win32::UI::Magnification::{
    MagInitialize, MagSetImageScalingCallback, MagSetWindowFilterList, MagSetWindowSource,
    MagSetWindowTransform, MagUninitialize, MAGIMAGEHEADER, MAGTRANSFORM, MW_FILTERMODE_EXCLUDE,
    WC_MAGNIFIER,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateCursor, CreateWindowExW, DefWindowProcW, DestroyCursor, DestroyWindow, DispatchMessageW,
    GetCursorInfo, GetCursorPos, GetIconInfo, GetSystemMetrics, LoadCursorW, PeekMessageW,
    RegisterClassExW, SetLayeredWindowAttributes, SetSystemCursor, SetWindowPos, ShowWindow,
    SystemParametersInfoW, TranslateMessage, UpdateLayeredWindow, UpdateLayeredWindowIndirect,
    CURSORINFO, CURSOR_SHOWING, HCURSOR, HICON, HWND_TOPMOST, ICONINFO, LWA_ALPHA, MSG,
    OCR_APPSTARTING, OCR_CROSS, OCR_HAND, OCR_HELP, OCR_IBEAM, OCR_NO, OCR_NORMAL, OCR_SIZEALL,
    OCR_SIZENESW, OCR_SIZENS, OCR_SIZENWSE, OCR_SIZEWE, OCR_UP, OCR_WAIT, PM_REMOVE,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SPI_SETCURSORS,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, SYSTEM_CURSOR_ID,
    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, ULW_ALPHA, UPDATELAYEREDWINDOWINFO, WINDOW_EX_STYLE,
    WINDOW_STYLE, WNDCLASSEXW, WNDCLASS_STYLES, WS_CHILD, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP, WS_VISIBLE,
};

use crate::fluid_cursor::config::{FluidCursorConfig, InvertMode};
use crate::fluid_cursor::guardian::GuardianChild;
use crate::fluid_cursor::motion::{MotionEngine, MotionSnapshot};
use crate::fluid_cursor::render::{render_frame, BackdropSnapshot, RasterTarget};
use crate::fluid_cursor::FluidCursorService;

const SLOT_COUNT: usize = 16;
const MAG_PATCH_SIZE: i32 = 384;
const MAG_HOST_CLASS: &str = "Ai00XFluidCursorMagHost";
const OVERLAY_CLASS: &str = "Ai00XFluidCursorOverlay";

/// 与 `CursorShape` 0..16 一一对应的系统光标槽位资源 ID。
const SLOT_OCR_IDS: [u32; SLOT_COUNT] = [
    OCR_NORMAL.0,
    OCR_HAND.0,
    OCR_IBEAM.0,
    OCR_SIZEWE.0,
    OCR_SIZENS.0,
    OCR_SIZENWSE.0,
    OCR_SIZENESW.0,
    OCR_CROSS.0,
    OCR_SIZEALL.0,
    OCR_APPSTARTING.0,
    OCR_WAIT.0,
    OCR_NO.0,
    OCR_HELP.0,
    OCR_UP.0,
    32_671, // OCR_PIN
    32_672, // OCR_PERSON
];

// ---------------------------------------------------------------------------
// 服务控制：配置变更 → 唤醒 / 启停覆盖层会话
// ---------------------------------------------------------------------------

struct Shared {
    config: RwLock<FluidCursorConfig>,
    wake_lock: Mutex<()>,
    wake_cv: Condvar,
    shutdown: AtomicBool,
    active: AtomicBool,
    generation: AtomicU64,
    cursor_replaced: AtomicBool,
    detected_shape: AtomicI32,
}

impl Shared {
    fn config(&self) -> FluidCursorConfig {
        self.config
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn notify(&self) {
        let _guard = self
            .wake_lock
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        self.wake_cv.notify_all();
    }
}

pub struct Controller {
    shared: Arc<Shared>,
    worker_started: Mutex<bool>,
}

impl Controller {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(Shared {
                config: RwLock::new(FluidCursorConfig::default()),
                wake_lock: Mutex::new(()),
                wake_cv: Condvar::new(),
                shutdown: AtomicBool::new(false),
                active: AtomicBool::new(false),
                generation: AtomicU64::new(0),
                cursor_replaced: AtomicBool::new(false),
                detected_shape: AtomicI32::new(-1),
            }),
            worker_started: Mutex::new(false),
        }
    }

    pub fn apply(&self, config: FluidCursorConfig) {
        if let Ok(mut guard) = self.shared.config.write() {
            *guard = config.clone();
        }
        self.shared.generation.fetch_add(1, Ordering::SeqCst);
        if config.enabled && !self.shared.shutdown.load(Ordering::SeqCst) {
            self.ensure_worker();
        }
        self.shared.notify();
    }

    pub fn is_active(&self) -> bool {
        self.shared.active.load(Ordering::SeqCst)
    }

    pub fn cursor_replaced(&self) -> bool {
        self.shared.cursor_replaced.load(Ordering::SeqCst)
    }

    pub fn detected_shape(&self) -> i32 {
        self.shared.detected_shape.load(Ordering::SeqCst)
    }

    fn ensure_worker(&self) {
        let mut started = self
            .worker_started
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if *started {
            return;
        }
        let shared = Arc::clone(&self.shared);
        match std::thread::Builder::new()
            .name("fluid-cursor".to_string())
            .spawn(move || worker_loop(shared))
        {
            Ok(_) => *started = true,
            Err(error) => {
                log::error!("[fluid-cursor] failed to spawn worker thread: {error}");
            }
        }
    }
}

pub fn shutdown(service: &Arc<FluidCursorService>) {
    let controller = &service.controller;
    controller.shared.shutdown.store(true, Ordering::SeqCst);
    controller.shared.notify();
    // 等待会话线程完成光标恢复（最多 ~400ms）。
    for _ in 0..40 {
        if !controller.shared.active.load(Ordering::SeqCst) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn worker_loop(shared: Arc<Shared>) {
    loop {
        // 等待启用信号（持锁检查谓词，避免丢失唤醒）。
        let mut guard = shared
            .wake_lock
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        loop {
            if shared.shutdown.load(Ordering::SeqCst) {
                return;
            }
            if shared.config().enabled {
                break;
            }
            let result = shared
                .wake_cv
                .wait_timeout(guard, Duration::from_millis(500))
                .unwrap_or_else(|poison| poison.into_inner());
            guard = result.0;
        }
        drop(guard);

        if shared.shutdown.load(Ordering::SeqCst) {
            return;
        }
        shared.active.store(true, Ordering::SeqCst);
        log::info!("[fluid-cursor] overlay session starting");
        match OverlaySession::create() {
            Ok(mut session) => {
                session.run(&shared);
                session.teardown();
            }
            Err(error) => {
                log::error!("[fluid-cursor] overlay session failed: {error}");
            }
        }
        shared.active.store(false, Ordering::SeqCst);
        log::info!("[fluid-cursor] overlay session stopped");
    }
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RectI {
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
}

impl RectI {
    fn width(self) -> i32 {
        (self.x1 - self.x0).max(0)
    }

    fn height(self) -> i32 {
        (self.y1 - self.y0).max(0)
    }

    fn is_empty(self) -> bool {
        self.x1 <= self.x0 || self.y1 <= self.y0
    }

    fn intersect(self, other: Self) -> Option<Self> {
        let r = Self {
            x0: self.x0.max(other.x0),
            y0: self.y0.max(other.y0),
            x1: self.x1.min(other.x1),
            y1: self.y1.min(other.y1),
        };
        if r.is_empty() {
            None
        } else {
            Some(r)
        }
    }

    fn union(a: Option<Self>, b: Option<Self>) -> Option<Self> {
        match (a, b) {
            (Some(a), Some(b)) => Some(Self {
                x0: a.x0.min(b.x0),
                y0: a.y0.min(b.y0),
                x1: a.x1.max(b.x1),
                y1: a.y1.max(b.y1),
            }),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    }

    fn to_win_rect(self) -> RECT {
        RECT {
            left: self.x0,
            top: self.y0,
            right: self.x1,
            bottom: self.y1,
        }
    }
}

unsafe extern "system" fn overlay_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

unsafe extern "system" fn mag_host_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn pump_messages() {
    // SAFETY: 仅在覆盖层线程调用，消息结构由系统填充。
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

fn is_key_down(vk: u16) -> bool {
    // SAFETY: GetAsyncKeyState 无指针参数。
    unsafe { (GetAsyncKeyState(i32::from(vk)) as u16 & 0x8000) != 0 }
}

fn cursor_showing(info: &CURSORINFO) -> bool {
    (info.flags.0 & CURSOR_SHOWING.0) != 0
}

fn load_shared_cursor(ocr_id: u32) -> Option<HCURSOR> {
    // SAFETY: MAKEINTRESOURCE 指针为系统约定的小整数 ID。
    unsafe {
        LoadCursorW(None, PCWSTR::from_raw(ocr_id as usize as *const u16))
            .ok()
            .filter(|cursor| !cursor.0.is_null())
    }
}

/// 读取光标热点（系统可能按当前光标尺寸缩放，因此只用于与安装后的标定值比较）。
fn icon_hotspot(cursor: HCURSOR) -> Option<(u32, u32)> {
    let mut info = ICONINFO::default();
    // SAFETY: info 由 GetIconInfo 填充，位图句柄用后释放。
    let ok = unsafe { GetIconInfo(HICON(cursor.0), &mut info) }.is_ok();
    if !ok {
        return None;
    }
    unsafe {
        if !info.hbmMask.0.is_null() {
            let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
        }
        if !info.hbmColor.0.is_null() {
            let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
        }
    }
    Some((info.xHotspot, info.yHotspot))
}

// ---------------------------------------------------------------------------
// 全局光标槽位保护（透明光标替换 + 哨兵热点识别 + 恢复 / 自愈）
// ---------------------------------------------------------------------------

struct CursorGuard {
    hinstance: HINSTANCE,
    transparent: [Option<HCURSOR>; SLOT_COUNT],
    saved: [Option<HCURSOR>; SLOT_COUNT],
    slot_active: [bool; SLOT_COUNT],
    slot_modified: [bool; SLOT_COUNT],
    /// 安装透明槽位后各槽位的共享光标句柄：按句柄 1:1 反查形状（系统会按 DPI 缩放热点，不能用绝对热点）。
    slot_handles: Option<[HCURSOR; SLOT_COUNT]>,
    /// 安装后槽位 0 的实际热点，用于检测外部 `SPI_SETCURSORS` 重置。
    calibrated_hot0: Option<(u32, u32)>,
    armed: bool,
    last_verify_ms: u64,
    probe_cache: Option<(usize, i32, u64)>,
}

impl CursorGuard {
    fn new() -> Self {
        Self {
            hinstance: HINSTANCE::default(),
            transparent: [None; SLOT_COUNT],
            saved: [None; SLOT_COUNT],
            slot_active: [false; SLOT_COUNT],
            slot_modified: [false; SLOT_COUNT],
            slot_handles: None,
            calibrated_hot0: None,
            armed: false,
            last_verify_ms: 0,
            probe_cache: None,
        }
    }

    #[allow(clippy::needless_range_loop)]
    fn initialize(&mut self) -> bool {
        // SAFETY: GetModuleHandleW(None) 返回当前模块句柄。
        let hmodule = match unsafe { GetModuleHandleW(None) } {
            Ok(module) => module,
            Err(error) => {
                log::warn!("[fluid-cursor] GetModuleHandleW failed: {error}");
                return false;
            }
        };
        self.hinstance = HINSTANCE(hmodule.0);

        let and_mask = [0xFFu8; 128];
        let xor_mask = [0u8; 128];
        let mut any_transparent = false;
        for i in 0..SLOT_COUNT {
            // 槽位 0 使用非零哨兵热点 (17,19)，其余槽位使用 (i,0)，用于 1:1 反查形状。
            let hot_x = if i == 0 { 17 } else { i as i32 };
            let hot_y = if i == 0 { 19 } else { 0 };
            // SAFETY: 掩码缓冲区为栈上定长数组，生命周期覆盖调用。
            match unsafe {
                CreateCursor(
                    Some(self.hinstance),
                    hot_x,
                    hot_y,
                    32,
                    32,
                    and_mask.as_ptr() as *const c_void,
                    xor_mask.as_ptr() as *const c_void,
                )
            } {
                Ok(cursor) => {
                    self.transparent[i] = Some(cursor);
                    any_transparent = true;
                }
                Err(error) => {
                    log::warn!("[fluid-cursor] CreateCursor slot {i} failed: {error}");
                }
            }
            if let Some(shared) = load_shared_cursor(SLOT_OCR_IDS[i]) {
                // SAFETY: 复制共享光标用于 SPI_SETCURSORS 失败时的兜底恢复。
                if let Ok(copy) =
                    unsafe { windows::Win32::UI::WindowsAndMessaging::CopyIcon(HICON(shared.0)) }
                {
                    if !copy.0.is_null() {
                        self.saved[i] = Some(HCURSOR(copy.0));
                        self.slot_active[i] = true;
                    }
                }
            }
        }
        any_transparent
    }

    #[allow(clippy::needless_range_loop)]
    fn arm(&mut self) {
        if self.armed {
            return;
        }
        let mut any = false;
        for i in 0..SLOT_COUNT {
            if !self.slot_active[i] {
                continue;
            }
            let Some(transparent) = self.transparent[i] else {
                continue;
            };
            // SAFETY: 每次安装都传入独立副本（SetSystemCursor 会接管句柄所有权）。
            let copy = match unsafe {
                windows::Win32::UI::WindowsAndMessaging::CopyIcon(HICON(transparent.0))
            } {
                Ok(copy) if !copy.0.is_null() => HCURSOR(copy.0),
                _ => continue,
            };
            let result = unsafe { SetSystemCursor(copy, SYSTEM_CURSOR_ID(SLOT_OCR_IDS[i])) };
            if result.is_ok() {
                self.slot_modified[i] = true;
                any = true;
            } else {
                unsafe {
                    let _ = DestroyCursor(copy);
                }
            }
        }
        self.armed = any;
        self.last_verify_ms = now_ms();
        self.probe_cache = None;
        if any {
            // 记录安装后的共享槽位句柄与槽位 0 的实际（可能被 DPI 缩放的）热点。
            let mut handles = [HCURSOR::default(); SLOT_COUNT];
            let mut got_any = false;
            for (i, slot) in handles.iter_mut().enumerate() {
                if let Some(handle) = load_shared_cursor(SLOT_OCR_IDS[i]) {
                    *slot = handle;
                    got_any = true;
                }
            }
            self.slot_handles = if got_any { Some(handles) } else { None };
            self.calibrated_hot0 = self.slot_handles.and_then(|h| icon_hotspot(h[0]));
            log::info!(
                "[fluid-cursor] transparent system cursor slots armed (hot0={:?})",
                self.calibrated_hot0
            );
        } else {
            self.slot_handles = None;
            self.calibrated_hot0 = None;
            log::warn!("[fluid-cursor] failed to arm transparent cursor slots");
        }
    }

    #[allow(clippy::needless_range_loop)]
    fn restore(&mut self) {
        let any_modified = self.slot_modified.iter().any(|&m| m);
        if any_modified {
            // SAFETY: 无数据指针参数，触发系统按当前方案重载全部光标。
            let ok = unsafe {
                SystemParametersInfoW(
                    SPI_SETCURSORS,
                    0,
                    None,
                    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
                )
            }
            .is_ok();
            if ok {
                self.slot_modified = [false; SLOT_COUNT];
            } else {
                for i in 0..SLOT_COUNT {
                    if !self.slot_modified[i] {
                        continue;
                    }
                    let Some(saved) = self.saved[i] else { continue };
                    let copy = match unsafe {
                        windows::Win32::UI::WindowsAndMessaging::CopyIcon(HICON(saved.0))
                    } {
                        Ok(copy) if !copy.0.is_null() => HCURSOR(copy.0),
                        _ => continue,
                    };
                    if unsafe { SetSystemCursor(copy, SYSTEM_CURSOR_ID(SLOT_OCR_IDS[i])) }.is_ok() {
                        self.slot_modified[i] = false;
                    } else {
                        unsafe {
                            let _ = DestroyCursor(copy);
                        }
                    }
                }
            }
        }
        if self.armed {
            log::info!("[fluid-cursor] native system cursors restored");
        }
        self.armed = false;
        self.slot_handles = None;
        self.calibrated_hot0 = None;
        self.probe_cache = None;
    }

    /// 若系统光标被外部重置（如 shell 弹出层 / 其他程序调用 SPI_SETCURSORS），自动重新安装透明槽位。
    fn self_heal_if_reset(&mut self, now: u64) {
        if !self.armed || now.saturating_sub(self.last_verify_ms) < 250 {
            return;
        }
        self.last_verify_ms = now;
        let Some(expected) = self.calibrated_hot0 else {
            return;
        };
        let Some(current) = load_shared_cursor(SLOT_OCR_IDS[0]).and_then(icon_hotspot) else {
            return;
        };
        if current != expected {
            log::info!("[fluid-cursor] system cursor slots reset externally, re-arming");
            self.slot_modified = [false; SLOT_COUNT];
            self.armed = false;
            self.slot_handles = None;
            self.calibrated_hot0 = None;
            self.arm();
        }
    }

    /// 通过安装后的共享槽位句柄识别当前光标形状（0..16）；非标准/应用自有光标返回 None。
    fn probe_shape(&mut self, hcursor: HCURSOR, now: u64) -> Option<i32> {
        if hcursor.0.is_null() {
            return None;
        }
        let key = hcursor.0 as usize;
        if let Some((cached_key, cached_shape, cached_at)) = self.probe_cache {
            if cached_key == key && now.saturating_sub(cached_at) < 1000 {
                return if cached_shape >= 0 {
                    Some(cached_shape)
                } else {
                    None
                };
            }
        }
        let shape = self.slot_handles.and_then(|handles| {
            handles
                .iter()
                .position(|handle| handle.0 == hcursor.0)
                .map(|index| index as i32)
        });
        self.probe_cache = Some((key, shape.unwrap_or(-1), now));
        shape
    }
}

impl Drop for CursorGuard {
    fn drop(&mut self) {
        self.restore();
        // SAFETY: 句柄由本结构创建且不再使用。
        unsafe {
            for cursor in self.transparent.iter_mut().flatten() {
                let _ = DestroyCursor(*cursor);
            }
            for cursor in self.saved.iter_mut().flatten() {
                let _ = DestroyCursor(*cursor);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 桌面背景采样（Magnification API 优先，GDI BitBlt 兜底）
// ---------------------------------------------------------------------------

struct MagCaptureBuffer {
    req_origin_x: i32,
    req_origin_y: i32,
    origin_x: i32,
    origin_y: i32,
    width: i32,
    height: i32,
    received: bool,
    bgra: Vec<u8>,
}

thread_local! {
    static MAG_CAPTURE: std::cell::RefCell<Option<MagCaptureBuffer>> = const { std::cell::RefCell::new(None) };
}

unsafe extern "system" fn mag_scaling_callback(
    _hwnd: HWND,
    src_data: *mut c_void,
    src_header: MAGIMAGEHEADER,
    _dst_data: *mut c_void,
    _dst_header: MAGIMAGEHEADER,
    _unclipped: RECT,
    clipped: RECT,
    _dirty: windows::Win32::Graphics::Gdi::HRGN,
) -> BOOL {
    if src_data.is_null() || src_header.width == 0 || src_header.height == 0 {
        return BOOL(1);
    }
    let _ = MAG_CAPTURE.try_with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(cap) = guard.as_mut() else {
            return;
        };
        let w = src_header.width as i32;
        let h = src_header.height as i32;
        let row_bytes = (w as usize) * 4;
        let stride = (src_header.stride as usize).max(row_bytes);
        if src_header.cbSize < stride.saturating_mul(h as usize) {
            return;
        }
        cap.origin_x = cap.req_origin_x + clipped.left;
        cap.origin_y = cap.req_origin_y + clipped.top;
        cap.width = w;
        cap.height = h;
        cap.bgra.resize(row_bytes * (h as usize), 0);
        let src = src_data as *const u8;
        for y in 0..h as usize {
            let src_row = src.add(y * stride);
            let dst_row = y * row_bytes;
            std::ptr::copy_nonoverlapping(src_row, cap.bgra.as_mut_ptr().add(dst_row), row_bytes);
            for x in 0..w as usize {
                cap.bgra[dst_row + x * 4 + 3] = 255;
            }
        }
        cap.received = true;
    });
    BOOL(1)
}

struct MagState {
    host: HWND,
    mag: HWND,
}

impl Drop for MagState {
    fn drop(&mut self) {
        // SAFETY: 仅销毁本结构创建的窗口；MagUninitialize 在会话线程调用。
        unsafe {
            if !self.mag.0.is_null() {
                let _ = DestroyWindow(self.mag);
            }
            if !self.host.0.is_null() {
                let _ = DestroyWindow(self.host);
            }
        }
    }
}

struct GdiPatch {
    dc: HDC,
    bitmap: windows::Win32::Graphics::Gdi::HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    width: i32,
}

impl Drop for GdiPatch {
    fn drop(&mut self) {
        // SAFETY: 释放本结构创建的 GDI 对象。
        unsafe {
            if !self.dc.0.is_null() {
                if !self.old.0.is_null() {
                    SelectObject(self.dc, self.old);
                }
                let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
                let _ = DeleteDC(self.dc);
            }
        }
    }
}

struct BackdropSampler {
    overlay_hwnd: HWND,
    mag: Option<MagState>,
    mag_attempted: bool,
    gdi: Option<GdiPatch>,
    snapshot: BackdropSnapshot,
    capture_seq: u64,
    last_capture_ms: u64,
    last_pt: (i32, i32),
}

impl BackdropSampler {
    fn new(overlay_hwnd: HWND) -> Self {
        Self {
            overlay_hwnd,
            mag: None,
            mag_attempted: false,
            gdi: None,
            snapshot: BackdropSnapshot {
                origin_x: 0,
                origin_y: 0,
                width: 0,
                height: 0,
                bgra: Vec::new(),
            },
            capture_seq: 0,
            last_capture_ms: 0,
            last_pt: (i32::MIN, i32::MIN),
        }
    }

    fn current(&self) -> Option<&BackdropSnapshot> {
        if self.snapshot.valid() {
            Some(&self.snapshot)
        } else {
            None
        }
    }

    fn ensure_mag(&mut self) -> bool {
        if self.mag.is_some() {
            return true;
        }
        if self.mag_attempted {
            return false;
        }
        self.mag_attempted = true;
        // SAFETY: 在覆盖层线程（已 CoInitializeEx STA）调用 Magnification API。
        unsafe {
            if !MagInitialize().as_bool() {
                log::info!("[fluid-cursor] MagInitialize unavailable, fallback to GDI backdrop");
                return false;
            }
            let hmodule = match GetModuleHandleW(None) {
                Ok(module) => module,
                Err(_) => return false,
            };
            let hinstance = HINSTANCE(hmodule.0);
            let host_class = wide(MAG_HOST_CLASS);
            let host_wc = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                style: WNDCLASS_STYLES(0),
                lpfnWndProc: Some(mag_host_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: HICON::default(),
                hCursor: HCURSOR::default(),
                hbrBackground: HBRUSH::default(),
                lpszMenuName: PCWSTR::null(),
                lpszClassName: PCWSTR::from_raw(host_class.as_ptr()),
                hIconSm: HICON::default(),
            };
            let _ = RegisterClassExW(&host_wc);

            let host = CreateWindowExW(
                WINDOW_EX_STYLE(
                    WS_EX_LAYERED.0 | WS_EX_TRANSPARENT.0 | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0,
                ),
                PCWSTR::from_raw(host_class.as_ptr()),
                PCWSTR::from_raw(wide("").as_ptr()),
                WS_POPUP,
                0,
                0,
                MAG_PATCH_SIZE,
                MAG_PATCH_SIZE,
                None,
                None,
                Some(hinstance),
                None,
            );
            let host = match host {
                Ok(h) if !h.0.is_null() => h,
                _ => {
                    log::info!("[fluid-cursor] magnifier host window creation failed");
                    return false;
                }
            };
            let _ = SetLayeredWindowAttributes(host, COLORREF(0), 0, LWA_ALPHA);

            let mag_title = wide("Ai00XFluidCursorMag");
            let mag_child = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                WC_MAGNIFIER,
                PCWSTR::from_raw(mag_title.as_ptr()),
                WINDOW_STYLE(WS_CHILD.0 | WS_VISIBLE.0),
                0,
                0,
                MAG_PATCH_SIZE,
                MAG_PATCH_SIZE,
                Some(host),
                None,
                Some(hinstance),
                None,
            );
            let mag_hwnd = match mag_child {
                Ok(h) if !h.0.is_null() => h,
                _ => {
                    let _ = DestroyWindow(host);
                    log::info!("[fluid-cursor] magnifier child window creation failed");
                    return false;
                }
            };
            let mut transform = MAGTRANSFORM {
                v: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            };
            if !MagSetWindowTransform(mag_hwnd, &mut transform).as_bool() {
                let _ = DestroyWindow(mag_hwnd);
                let _ = DestroyWindow(host);
                return false;
            }
            if !MagSetImageScalingCallback(mag_hwnd, Some(mag_scaling_callback)).as_bool() {
                let _ = DestroyWindow(mag_hwnd);
                let _ = DestroyWindow(host);
                return false;
            }
            let mut filter_hwnds = vec![self.overlay_hwnd, host];
            if !MagSetWindowFilterList(
                mag_hwnd,
                MW_FILTERMODE_EXCLUDE,
                filter_hwnds.len() as i32,
                filter_hwnds.as_mut_ptr(),
            )
            .as_bool()
            {
                let _ = DestroyWindow(mag_hwnd);
                let _ = DestroyWindow(host);
                return false;
            }
            // 预热一帧：让 DWM 提交过滤器列表，避免首帧把覆盖层自身采进背景。
            pump_messages();
            MAG_CAPTURE.with(|cell| {
                cell.borrow_mut().replace(MagCaptureBuffer {
                    req_origin_x: 0,
                    req_origin_y: 0,
                    origin_x: 0,
                    origin_y: 0,
                    width: 0,
                    height: 0,
                    received: false,
                    bgra: Vec::new(),
                })
            });
            let warmup = RECT {
                left: 0,
                top: 0,
                right: MAG_PATCH_SIZE,
                bottom: MAG_PATCH_SIZE,
            };
            let _ = MagSetWindowSource(mag_hwnd, warmup);
            MAG_CAPTURE.with(|cell| {
                cell.borrow_mut().take();
            });
            pump_messages();
            std::thread::sleep(Duration::from_millis(16));
            pump_messages();

            drop(filter_hwnds);
            self.mag = Some(MagState {
                host,
                mag: mag_hwnd,
            });
            true
        }
    }

    fn capture_mag(&mut self, origin_x: i32, origin_y: i32, cap_w: i32, cap_h: i32) -> bool {
        if !self.ensure_mag() {
            return false;
        }
        let Some(state) = self.mag.as_ref() else {
            return false;
        };
        let mag_hwnd = state.mag;
        MAG_CAPTURE.with(|cell| {
            cell.borrow_mut().replace(MagCaptureBuffer {
                req_origin_x: origin_x,
                req_origin_y: origin_y,
                origin_x,
                origin_y,
                width: 0,
                height: 0,
                received: false,
                bgra: Vec::new(),
            });
        });
        let rect = RECT {
            left: origin_x,
            top: origin_y,
            right: origin_x + cap_w,
            bottom: origin_y + cap_h,
        };
        // SAFETY: rect 合法；回调在本调用内同步触发，TLS 缓冲已就绪。
        let ok = unsafe { MagSetWindowSource(mag_hwnd, rect) }.as_bool();
        pump_messages();
        let buffer = MAG_CAPTURE.with(|cell| cell.borrow_mut().take());
        match buffer {
            Some(buf) if ok && buf.received && buf.width > 0 && buf.height > 0 => {
                self.snapshot = BackdropSnapshot {
                    origin_x: buf.origin_x,
                    origin_y: buf.origin_y,
                    width: buf.width,
                    height: buf.height,
                    bgra: buf.bgra,
                };
                self.capture_seq = self.capture_seq.wrapping_add(1);
                true
            }
            _ => false,
        }
    }

    fn capture_gdi(&mut self, origin_x: i32, origin_y: i32, cap_w: i32, cap_h: i32) -> bool {
        if self.gdi.is_none() {
            // SAFETY: 创建与屏幕兼容的 32bpp 顶向下 DIB 用于 BitBlt 背景采样。
            unsafe {
                let screen_dc = GetDC(None);
                if screen_dc.0.is_null() {
                    return false;
                }
                let dc = CreateCompatibleDC(Some(screen_dc));
                if dc.0.is_null() {
                    ReleaseDC(None, screen_dc);
                    return false;
                }
                let bmi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: MAG_PATCH_SIZE,
                        biHeight: -MAG_PATCH_SIZE,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        biSizeImage: 0,
                        biXPelsPerMeter: 0,
                        biYPelsPerMeter: 0,
                        biClrUsed: 0,
                        biClrImportant: 0,
                    },
                    ..BITMAPINFO::default()
                };
                let mut bits: *mut c_void = std::ptr::null_mut();
                let bitmap = match CreateDIBSection(
                    Some(screen_dc),
                    &bmi,
                    DIB_RGB_COLORS,
                    &mut bits,
                    None,
                    0,
                ) {
                    Ok(bmp) if !bmp.0.is_null() && !bits.is_null() => bmp,
                    _ => {
                        let _ = DeleteDC(dc);
                        ReleaseDC(None, screen_dc);
                        return false;
                    }
                };
                ReleaseDC(None, screen_dc);
                let old = SelectObject(dc, HGDIOBJ(bitmap.0));
                self.gdi = Some(GdiPatch {
                    dc,
                    bitmap,
                    old,
                    bits: bits as *mut u8,
                    width: MAG_PATCH_SIZE,
                });
            }
        }
        let Some(gdi) = self.gdi.as_ref() else {
            return false;
        };
        // SAFETY: 从屏幕 DC 拷贝指定矩形到本地 DIB。
        let ok = unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.0.is_null() {
                false
            } else {
                let result = BitBlt(
                    gdi.dc,
                    0,
                    0,
                    cap_w,
                    cap_h,
                    Some(screen_dc),
                    origin_x,
                    origin_y,
                    SRCCOPY,
                )
                .is_ok();
                ReleaseDC(None, screen_dc);
                result
            }
        };
        if !ok {
            return false;
        }
        let row_bytes = (cap_w as usize) * 4;
        let stride = (gdi.width as usize) * 4;
        let mut bgra = vec![0u8; row_bytes * (cap_h as usize)];
        for y in 0..cap_h as usize {
            // SAFETY: bits 指向 MAG_PATCH_SIZE x MAG_PATCH_SIZE 的 32bpp 缓冲。
            unsafe {
                let src = gdi.bits.add(y * stride);
                std::ptr::copy_nonoverlapping(src, bgra.as_mut_ptr().add(y * row_bytes), row_bytes);
            }
            for x in 0..cap_w as usize {
                bgra[y * row_bytes + x * 4 + 3] = 255;
            }
        }
        self.snapshot = BackdropSnapshot {
            origin_x,
            origin_y,
            width: cap_w,
            height: cap_h,
            bgra,
        };
        self.capture_seq = self.capture_seq.wrapping_add(1);
        true
    }

    /// 按需采集光标周围背景（移动超过 32px 或超过 400ms 才重新采集）。
    fn maybe_capture(&mut self, cursor: POINT, virtual_rect: (i32, i32, i32, i32)) -> bool {
        let now = now_ms();
        let moved_far =
            (cursor.x - self.last_pt.0).abs() > 32 || (cursor.y - self.last_pt.1).abs() > 32;
        let stale = now.saturating_sub(self.last_capture_ms) > 400;
        if self.snapshot.valid() && !moved_far && !stale {
            return false;
        }
        self.last_capture_ms = now;
        self.last_pt = (cursor.x, cursor.y);
        let (vx, vy, vw, vh) = virtual_rect;
        let cap_w = MAG_PATCH_SIZE.min(vw.max(1));
        let cap_h = MAG_PATCH_SIZE.min(vh.max(1));
        let origin_x = (cursor.x - cap_w / 2).clamp(vx, vx + (vw - cap_w).max(0));
        let origin_y = (cursor.y - cap_h / 2).clamp(vy, vy + (vh - cap_h).max(0));
        if self.capture_mag(origin_x, origin_y, cap_w, cap_h) {
            return true;
        }
        self.capture_gdi(origin_x, origin_y, cap_w, cap_h)
    }
}

// ---------------------------------------------------------------------------
// 覆盖层会话
// ---------------------------------------------------------------------------

struct OverlaySession {
    hwnd: HWND,
    class_name: Vec<u16>,
    width: i32,
    height: i32,
    origin_x: i32,
    origin_y: i32,
    mem_dc: HDC,
    dib: windows::Win32::Graphics::Gdi::HBITMAP,
    old_obj: HGDIOBJ,
    bits: *mut u8,
    shown: bool,
    guard: CursorGuard,
    guardian: Option<GuardianChild>,
    backdrop: BackdropSampler,
    motion: MotionEngine,
    snap: MotionSnapshot,
    prev_dirty: Option<RectI>,
    timer: Option<windows::Win32::Foundation::HANDLE>,
    qpc_freq: f64,
    prev_button_down: bool,
    motion_initialized: bool,
}

impl OverlaySession {
    fn create() -> Result<Self, String> {
        // SAFETY: 初始化窗口类 / 分层窗口与 GDI DIB 表面；失败时逐项回收。
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);

            let hmodule = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandleW: {e}"))?;
            let hinstance = HINSTANCE(hmodule.0);

            let class_name = wide(OVERLAY_CLASS);
            let wc = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                style: WNDCLASS_STYLES(0),
                lpfnWndProc: Some(overlay_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: HICON::default(),
                hCursor: HCURSOR::default(),
                hbrBackground: HBRUSH::default(),
                lpszMenuName: PCWSTR::null(),
                lpszClassName: PCWSTR::from_raw(class_name.as_ptr()),
                hIconSm: HICON::default(),
            };
            let _ = RegisterClassExW(&wc);

            let title = wide("Ai00XFloatingCursor");
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(
                    WS_EX_LAYERED.0
                        | WS_EX_TRANSPARENT.0
                        | WS_EX_TOPMOST.0
                        | WS_EX_TOOLWINDOW.0
                        | WS_EX_NOACTIVATE.0,
                ),
                PCWSTR::from_raw(class_name.as_ptr()),
                PCWSTR::from_raw(title.as_ptr()),
                WS_POPUP,
                vx,
                vy,
                vw,
                vh,
                None,
                None,
                Some(hinstance),
                None,
            )
            .map_err(|e| format!("CreateWindowExW: {e}"))?;
            if hwnd.0.is_null() {
                return Err("CreateWindowExW returned null".to_string());
            }

            let screen_dc = GetDC(None);
            if screen_dc.0.is_null() {
                let _ = DestroyWindow(hwnd);
                return Err("GetDC(NULL) failed".to_string());
            }
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: vw,
                    biHeight: -vh,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    biSizeImage: 0,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                ..BITMAPINFO::default()
            };
            let mut bits: *mut c_void = std::ptr::null_mut();
            let dib = CreateDIBSection(Some(screen_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0);
            ReleaseDC(None, screen_dc);
            let dib = match dib {
                Ok(bmp) if !bmp.0.is_null() && !bits.is_null() => bmp,
                _ => {
                    let _ = DeleteDC(mem_dc);
                    let _ = DestroyWindow(hwnd);
                    return Err("CreateDIBSection failed".to_string());
                }
            };
            let old_obj = SelectObject(mem_dc, HGDIOBJ(dib.0));
            let byte_len = (vw as usize).saturating_mul(vh as usize).saturating_mul(4);
            std::ptr::write_bytes(bits as *mut u8, 0, byte_len);

            let timer = CreateWaitableTimerExW(
                None,
                PCWSTR::null(),
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                TIMER_ALL_ACCESS.0,
            )
            .ok();
            let qpc_freq = {
                let mut freq = 0i64;
                if QueryPerformanceFrequency(&mut freq).is_ok() && freq > 0 {
                    freq as f64
                } else {
                    1e7
                }
            };

            let mut guard = CursorGuard::new();
            if !guard.initialize() {
                log::warn!("[fluid-cursor] cursor guard initialize incomplete");
            }

            Ok(Self {
                hwnd,
                class_name,
                width: vw,
                height: vh,
                origin_x: vx,
                origin_y: vy,
                mem_dc,
                dib,
                old_obj,
                bits: bits as *mut u8,
                shown: false,
                guard,
                guardian: None,
                backdrop: BackdropSampler::new(hwnd),
                motion: MotionEngine::new(),
                snap: MotionSnapshot::default(),
                prev_dirty: None,
                timer,
                qpc_freq,
                prev_button_down: false,
                motion_initialized: false,
            })
        }
    }

    fn now_sec(&self) -> f64 {
        let mut counter = 0i64;
        // SAFETY: 输出指针有效。
        if unsafe { QueryPerformanceCounter(&mut counter) }.is_ok() && self.qpc_freq > 0.0 {
            counter as f64 / self.qpc_freq
        } else {
            0.0
        }
    }

    fn wait_ms(&self, ms: u32) {
        if let Some(timer) = self.timer {
            let due = -i64::from(ms) * 10_000;
            // SAFETY: timer 由本会话创建，due 为相对时间。
            unsafe {
                if SetWaitableTimer(timer, &due, 0, None, None, false).is_ok() {
                    let _ = WaitForSingleObject(timer, ms.saturating_add(50));
                    return;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(u64::from(ms)));
    }

    fn sampling_point(&self) -> (bool, POINT) {
        let mut pt = POINT::default();
        // SAFETY: GetCursorPos 填充 pt。
        let ok = unsafe { GetCursorPos(&mut pt) }.is_ok();
        (ok, pt)
    }

    fn sample_cursor_info(&self) -> Option<CURSORINFO> {
        let mut info = CURSORINFO {
            cbSize: size_of::<CURSORINFO>() as u32,
            ..CURSORINFO::default()
        };
        // SAFETY: CURSORINFO 的 cbSize 已初始化。
        if unsafe { GetCursorInfo(&mut info) }.is_ok() {
            Some(info)
        } else {
            None
        }
    }

    fn dpi_scale_at(&self, pt: POINT) -> f32 {
        // SAFETY: 查询光标所在显示器的有效 DPI；失败回退 1.0。
        unsafe {
            let monitor = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut dpi_x = 96u32;
            let mut dpi_y = 96u32;
            if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok()
                && dpi_x > 0
            {
                dpi_x as f32 / 96.0
            } else {
                1.0
            }
        }
    }

    fn push_layered(&self, dirty: Option<RectI>, full_refresh: bool) -> bool {
        let origin = POINT {
            x: self.origin_x,
            y: self.origin_y,
        };
        let size = SIZE {
            cx: self.width,
            cy: self.height,
        };
        let src_point = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let dirty_rect = dirty.map(RectI::to_win_rect);
        let dirty_ptr: *const RECT = match (&dirty_rect, full_refresh) {
            (Some(rect), false) => rect as *const RECT,
            _ => std::ptr::null(),
        };
        let info = UPDATELAYEREDWINDOWINFO {
            cbSize: size_of::<UPDATELAYEREDWINDOWINFO>() as u32,
            hdcDst: HDC::default(),
            pptDst: &origin,
            psize: &size,
            hdcSrc: self.mem_dc,
            pptSrc: &src_point,
            crKey: COLORREF(0),
            pblend: &blend,
            dwFlags: ULW_ALPHA,
            prcDirty: dirty_ptr,
        };
        // SAFETY: 所有指针指向本函数栈上有效数据，缓冲为完整窗口大小的 32bpp 预乘位图。
        unsafe {
            if UpdateLayeredWindowIndirect(self.hwnd, &info).as_bool() {
                return true;
            }
            // 回退：整幅经典 UpdateLayeredWindow（部分旧驱动不支持 Indirect 脏矩形路径）。
            let screen_dc = GetDC(None);
            if screen_dc.0.is_null() {
                return false;
            }
            let ok = UpdateLayeredWindow(
                self.hwnd,
                Some(screen_dc),
                Some(&origin),
                Some(&size),
                Some(self.mem_dc),
                Some(&src_point),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            )
            .is_ok();
            ReleaseDC(None, screen_dc);
            ok
        }
    }

    fn clear_rect(&self, rect: RectI) {
        let Some(clipped) = rect.intersect(RectI {
            x0: 0,
            y0: 0,
            x1: self.width,
            y1: self.height,
        }) else {
            return;
        };
        let row_bytes = (clipped.width() as usize) * 4;
        let stride = (self.width as usize) * 4;
        // SAFETY: clipped 在缓冲范围内。
        unsafe {
            for y in clipped.y0..clipped.y1 {
                let off = (y as usize) * stride + (clipped.x0 as usize) * 4;
                std::ptr::write_bytes(self.bits.add(off), 0, row_bytes);
            }
        }
    }

    fn dirty_from_snapshot(&self, snap: &MotionSnapshot) -> Option<RectI> {
        if snap.master_opacity <= 0.002 {
            return None;
        }
        let margin = 2.0f32;
        let x0 = (snap.min_x.floor() as i32) - self.origin_x - margin as i32;
        let y0 = (snap.min_y.floor() as i32) - self.origin_y - margin as i32;
        let x1 = (snap.max_x.ceil() as i32) - self.origin_x + margin as i32;
        let y1 = (snap.max_y.ceil() as i32) - self.origin_y + margin as i32;
        let rect = RectI { x0, y0, x1, y1 }.intersect(RectI {
            x0: 0,
            y0: 0,
            x1: self.width,
            y1: self.height,
        });
        if rect.map(|r| !r.is_empty()).unwrap_or(false) {
            rect
        } else {
            None
        }
    }

    fn teardown(&mut self) {
        if self.shown {
            // SAFETY: 隐藏并销毁本会话创建的分层窗口。
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
            }
            self.shown = false;
        }
        self.guard.restore();
        self.guardian = None;
        if let Some(timer) = self.timer.take() {
            // SAFETY: 关闭本会话的等待定时器句柄。
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(timer);
            }
        }
    }

    fn run(&mut self, shared: &Shared) {
        // 首次整屏透明提交，随后显示窗口。
        if !self.push_layered(None, true) {
            log::warn!("[fluid-cursor] initial UpdateLayeredWindowIndirect failed");
        }
        // SAFETY: 显示透明穿透置顶窗口。
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
        }
        self.shown = true;

        let virtual_rect = (self.origin_x, self.origin_y, self.width, self.height);
        let mut last_topmost = Instant::now();
        let mut idle_key: Option<u64> = None;
        let mut has_rendered = false;
        let mut resume_after = Instant::now();

        loop {
            if shared.shutdown.load(Ordering::SeqCst) {
                break;
            }
            let cfg = shared.config();
            if !cfg.enabled {
                break;
            }
            let generation = shared.generation.load(Ordering::SeqCst);
            pump_messages();

            if last_topmost.elapsed() >= Duration::from_secs(1) {
                last_topmost = Instant::now();
                // SAFETY: 周期重申置顶层级，避免被其他置顶窗口压住。
                unsafe {
                    let _ = SetWindowPos(
                        self.hwnd,
                        Some(HWND_TOPMOST),
                        0,
                        0,
                        0,
                        0,
                        windows::Win32::UI::WindowsAndMessaging::SET_WINDOW_POS_FLAGS(
                            SWP_NOMOVE.0 | SWP_NOSIZE.0 | SWP_NOACTIVATE.0,
                        ),
                    );
                }
            }

            let now_ms_v = now_ms();
            let (pos_ok, pt) = self.sampling_point();
            let cursor_info = self.sample_cursor_info();
            if !pos_ok || cursor_info.is_none() || !super::guardian::foreground_available() {
                resume_after = Instant::now() + Duration::from_millis(300);
            }
            if Instant::now() < resume_after {
                self.guard.restore();
                shared.cursor_replaced.store(false, Ordering::SeqCst);
                shared.detected_shape.store(-1, Ordering::SeqCst);
                if self.shown {
                    // SAFETY: 此窗口由本绘制线程创建。
                    unsafe {
                        let _ = ShowWindow(self.hwnd, SW_HIDE);
                    }
                    self.shown = false;
                }
                self.motion_initialized = false;
                idle_key = None;
                self.wait_ms(14);
                continue;
            }
            let now = self.now_sec();
            let dpi = self.dpi_scale_at(pt);
            if !self.shown {
                // SAFETY: 输入桌面恢复稳定后重新显示穿透窗口。
                unsafe {
                    let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
                }
                self.shown = true;
            }
            let showing = cursor_info.as_ref().map(cursor_showing).unwrap_or(false);

            // 光标槽位保护同步：先拉起守护进程，再安装透明槽位（任何时刻被强杀都能恢复）
            if cfg.hide_system_cursor {
                if self.guardian.is_none() {
                    self.guardian = GuardianChild::spawn();
                    if self.guardian.is_some() {
                        log::info!("[fluid-cursor] cursor guardian started");
                    }
                }
                if !self.guardian.as_mut().is_some_and(GuardianChild::pulse) {
                    self.guard.restore();
                    self.guardian = None;
                    resume_after = Instant::now() + Duration::from_secs(2);
                    continue;
                }
                if !self.guard.armed {
                    self.guard.arm();
                }
            } else if self.guardian.is_some() {
                self.guard.restore();
                self.guardian = None;
            }
            if cfg.hide_system_cursor {
                self.guard.self_heal_if_reset(now_ms_v);
            }

            // 形状识别：命中透明槽位共享句柄 → 自绘指针；否则原生指针保留（仅拖尾）
            let mut show_arrow = false;
            let mut target_shape = 0i32;
            if self.guard.armed && showing {
                if let Some(info) = cursor_info {
                    if let Some(shape) = self.guard.probe_shape(info.hCursor, now_ms_v) {
                        show_arrow = true;
                        target_shape = shape;
                    }
                }
            }
            shared
                .cursor_replaced
                .store(self.guard.armed, Ordering::SeqCst);
            shared
                .detected_shape
                .store(if show_arrow { target_shape } else { -1 }, Ordering::SeqCst);

            // 指针采样与按键
            let fx = pt.x as f32;
            let fy = pt.y as f32;
            if showing {
                if self.motion_initialized {
                    self.motion.push_sample(fx, fy, now);
                } else {
                    self.motion.reset(fx, fy, now, target_shape);
                    self.motion_initialized = true;
                }
            }
            let button_down =
                is_key_down(VK_LBUTTON.0) || is_key_down(VK_RBUTTON.0) || is_key_down(VK_MBUTTON.0);
            if button_down != self.prev_button_down {
                self.prev_button_down = button_down;
                self.motion.on_mouse_button(button_down, fx, fy, now);
            }

            // 背景采样（仅实时反色需要）
            let invert_active = cfg.invert_mode != InvertMode::Off;
            if invert_active && show_arrow && cfg.hide_system_cursor {
                self.backdrop.maybe_capture(pt, virtual_rect);
            }

            // 推进运动引擎
            self.motion
                .step(now, dpi, &cfg, show_arrow, target_shape, &mut self.snap);
            let idle = self.snap.is_idle;
            // 静态帧键：空闲时只在状态变化后重绘一次（避免常驻 CPU 占用）。
            let key = {
                use std::hash::{Hash, Hasher};
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                generation.hash(&mut hasher);
                pt.x.hash(&mut hasher);
                pt.y.hash(&mut hasher);
                dpi.to_bits().hash(&mut hasher);
                show_arrow.hash(&mut hasher);
                target_shape.hash(&mut hasher);
                self.snap.click_scale.to_bits().hash(&mut hasher);
                self.snap.master_opacity.to_bits().hash(&mut hasher);
                self.snap.morph.to_bits().hash(&mut hasher);
                invert_active.hash(&mut hasher);
                self.backdrop.capture_seq.hash(&mut hasher);
                hasher.finish()
            };
            if idle && has_rendered && idle_key == Some(key) {
                self.wait_ms(14);
                continue;
            }

            let new_dirty = self.dirty_from_snapshot(&self.snap);
            let union_dirty = RectI::union(self.prev_dirty, new_dirty);
            if let Some(union) = union_dirty {
                self.clear_rect(union);
            }
            if let Some(clip) = new_dirty {
                let theme = cfg.resolve_theme();
                let byte_len = (self.width as usize)
                    .saturating_mul(self.height as usize)
                    .saturating_mul(4);
                // SAFETY: bits 指向完整窗口尺寸的 DIB 内存，本帧内独占写入。
                let buffer = unsafe { std::slice::from_raw_parts_mut(self.bits, byte_len) };
                let mut target = RasterTarget {
                    bgra: buffer,
                    width: self.width,
                    height: self.height,
                    origin_x: self.origin_x as f32,
                    origin_y: self.origin_y as f32,
                    clip_x: clip.x0,
                    clip_y: clip.y0,
                    clip_w: clip.width(),
                    clip_h: clip.height(),
                };
                let backdrop = if invert_active && show_arrow {
                    self.backdrop.current()
                } else {
                    None
                };
                render_frame(&mut target, &self.snap, &cfg, show_arrow, &theme, backdrop);
            }
            if let Some(union) = union_dirty {
                if !self.push_layered(Some(union), false) {
                    log::debug!("[fluid-cursor] dirty layered update rejected, retry full");
                    if !self.push_layered(None, true) {
                        self.guard.restore();
                        resume_after = Instant::now() + Duration::from_secs(1);
                        continue;
                    }
                }
            }
            self.prev_dirty = new_dirty;
            has_rendered = true;
            if idle {
                idle_key = Some(key);
                self.wait_ms(14);
            } else {
                idle_key = None;
                self.wait_ms(2);
            }
        }

        if self.shown {
            // SAFETY: 会话结束时隐藏覆盖层（缓冲在 Drop 中销毁）。
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
            }
            self.shown = false;
        }
        // SAFETY: 释放 Magnification 会话（若未初始化，调用无害并返回 false）。
        shared.cursor_replaced.store(false, Ordering::SeqCst);
        shared.detected_shape.store(-1, Ordering::SeqCst);
        self.backdrop.mag = None;
        unsafe {
            let _ = MagUninitialize();
            CoUninitialize();
        }
    }
}

impl Drop for OverlaySession {
    fn drop(&mut self) {
        self.teardown();
        // SAFETY: 释放本会话的 DIB / 内存 DC 与窗口类。
        unsafe {
            if !self.mem_dc.0.is_null() {
                if !self.old_obj.0.is_null() {
                    SelectObject(self.mem_dc, self.old_obj);
                }
                if !self.dib.0.is_null() {
                    let _ = DeleteObject(HGDIOBJ(self.dib.0));
                }
                let _ = DeleteDC(self.mem_dc);
            }
            if !self.hwnd.0.is_null() {
                let _ = DestroyWindow(self.hwnd);
            }
            let _ = windows::Win32::UI::WindowsAndMessaging::UnregisterClassW(
                PCWSTR::from_raw(self.class_name.as_ptr()),
                Some(HINSTANCE(
                    GetModuleHandleW(None)
                        .map(|m| m.0)
                        .unwrap_or(std::ptr::null_mut()),
                )),
            );
        }
    }
}
