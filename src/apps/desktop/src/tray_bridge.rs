//! Windows 系统托盘桥接（仅 Windows；思路参考 LucDock `NativeTrayBridge`，独立实现）。
//!
//! 背景：Dock 接管隐藏了原任务栏，托盘图标不可见。本模块通过「0x0 区域 + 临时显示
//! Shell_TrayWnd + UIAutomation」枚举 Windows 11 真实托盘按钮（`NotifyItemIcon`），并在不闪烁
//! 任务栏的前提下转发点击（左键 UIA Invoke、右键聚焦后发送 VK_APPS 弹出原生菜单）。
//!
//! 注意：
//! - 仅在 **Windows 11**（XAML 任务栏）上有效；Windows 10 经典托盘返回空列表。
//! - 查询/点击期间通过 `taskbar::set_bridge_busy(true)` 暂停任务栏重隐守护，避免互相打架。
//! - 溢出窗口会保持 0x0 裁剪避免 Explorer 动画闪烁；退出或恢复任务栏时由
//!   `restore_all_regions()` 还原。

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayIconInfo {
    /// UIA 暴露的托盘图标名称（通常是应用名/提示文本）。
    pub name: String,
    /// 是否位于「显示隐藏的图标」溢出区。
    pub is_overflow: bool,
}

/// 列出系统托盘图标（隐藏任务栏不可见时通过 0x0 区域桥接读取）。
#[tauri::command]
pub async fn tray_list_icons(include_overflow: Option<bool>) -> Result<Vec<TrayIconInfo>, String> {
    tokio::task::spawn_blocking(move || list_icons_impl(include_overflow.unwrap_or(false)))
        .await
        .map_err(|error| format!("tray list task failed: {error}"))?
}

/// 触发托盘图标点击（左键=调用默认动作；右键=弹出原生上下文菜单）。
#[tauri::command]
pub async fn tray_trigger_icon(
    name: String,
    is_overflow: bool,
    right_click: Option<bool>,
) -> Result<(), String> {
    let right_click = right_click.unwrap_or(false);
    tokio::task::spawn_blocking(move || trigger_icon_impl(&name, is_overflow, right_click))
        .await
        .map_err(|error| format!("tray trigger task failed: {error}"))?
}

/// 退出/恢复任务栏时还原被裁剪的任务栏与溢出窗口区域。
pub fn restore_all_regions() {
    #[cfg(target_os = "windows")]
    win::restore_all_regions();
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod win {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, MutexGuard};
    use std::time::{Duration, Instant};

    use uiautomation::patterns::UIInvokePattern;
    use uiautomation::types::{ControlType, Handle, TreeScope};
    use uiautomation::{UIAutomation, UIElement};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn, HGDIOBJ};
    use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP, VK_APPS};
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, EnumChildWindows, EnumWindows, FindWindowW, GetClassNameW,
        IsWindowVisible, ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE,
    };

    use super::TrayIconInfo;

    const OVERFLOW_CLASS: &str = "TopLevelWindowForOverflowXamlIsland";
    const POPUP_MENU_CLASS: &str = "#32768";
    const NOTIFY_ICON_AUTOMATION_ID: &str = "NotifyItemIcon";
    const SYSTEM_TRAY_AUTOMATION_ID: &str = "SystemTrayIcon";
    /// Win11 新版任务栏的 XAML 内容承载子窗口（UIA 树真实所在）。
    const UIA_BRIDGE_CLASS: &str = "Windows.UI.Composition.DesktopWindowContentBridge";

    static BRIDGE_LOCK: Mutex<()> = Mutex::new(());
    static REGIONS_CLIPPED: AtomicBool = AtomicBool::new(false);

    fn lock_bridge() -> MutexGuard<'static, ()> {
        BRIDGE_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 桥接期间暂停任务栏重隐（Drop 时恢复）。
    struct BusyGuard;

    impl BusyGuard {
        fn new() -> Self {
            crate::taskbar::set_bridge_busy(true);
            Self
        }
    }

    impl Drop for BusyGuard {
        fn drop(&mut self) {
            crate::taskbar::set_bridge_busy(false);
        }
    }

    fn window_class(hwnd: HWND) -> String {
        let mut buffer = [0u16; 128];
        // SAFETY: 只读窗口类名。
        let len = unsafe { GetClassNameW(hwnd, &mut buffer) };
        if len <= 0 {
            String::new()
        } else {
            String::from_utf16_lossy(&buffer[..len as usize])
        }
    }

    fn taskbar_window() -> Option<HWND> {
        // SAFETY: 只查询顶层任务栏窗口句柄。
        unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()).ok() }
            .filter(|hwnd| !hwnd.is_invalid())
    }

    /// 枚举窗口下的 `DesktopWindowContentBridge` 子窗口（Win11 任务栏 XAML 内容桥）。
    fn bridge_windows(parent: HWND) -> Vec<HWND> {
        struct Ctx {
            list: Vec<HWND>,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
            // SAFETY: lparam 指向回调期间存活的 Ctx。
            let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
            if window_class(hwnd) == UIA_BRIDGE_CLASS {
                ctx.list.push(hwnd);
            }
            true.into()
        }
        let mut ctx = Ctx { list: Vec::new() };
        // SAFETY: 枚举子窗口并按内容桥类名筛选。
        let _ = unsafe {
            EnumChildWindows(
                Some(parent),
                Some(callback),
                LPARAM((&mut ctx as *mut Ctx) as isize),
            )
        };
        ctx.list
    }

    /// 一个顶层窗口可能对应多个 UIA 根：顶层自身 + 各内容桥子窗口。
    /// 新版任务栏（build 26xxx）直接对 Shell_TrayWnd 顶层句柄查询会返回空，
    /// 必须从 `Windows.UI.Composition.DesktopWindowContentBridge` 子窗口进入。
    fn uia_roots(uia: &UIAutomation, hwnd: HWND) -> Vec<UIElement> {
        let mut roots = Vec::new();
        if let Ok(root) = uia.element_from_handle(Handle::from(hwnd)) {
            roots.push(root);
        }
        for bridge in bridge_windows(hwnd) {
            if let Ok(root) = uia.element_from_handle(Handle::from(bridge)) {
                roots.push(root);
            }
        }
        roots
    }

    fn overflow_windows() -> Vec<HWND> {
        struct Ctx {
            list: Vec<HWND>,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
            // SAFETY: lparam 指向回调期间存活的 Ctx。
            let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
            if window_class(hwnd) == OVERFLOW_CLASS {
                ctx.list.push(hwnd);
            }
            true.into()
        }
        let mut ctx = Ctx { list: Vec::new() };
        // SAFETY: 枚举顶层窗口并按类名筛选托盘溢出窗口。
        let _ = unsafe { EnumWindows(Some(callback), LPARAM((&mut ctx as *mut Ctx) as isize)) };
        ctx.list
    }

    fn visible_overflow_window() -> Option<HWND> {
        overflow_windows()
            .into_iter()
            .find(|&hwnd| unsafe { IsWindowVisible(hwnd).as_bool() })
    }

    fn has_visible_popup_menu() -> bool {
        struct Ctx {
            found: bool,
        }
        unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
            let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
            if unsafe { IsWindowVisible(hwnd).as_bool() } && window_class(hwnd) == POPUP_MENU_CLASS
            {
                ctx.found = true;
                return false.into();
            }
            true.into()
        }
        let mut ctx = Ctx { found: false };
        let _ = unsafe { EnumWindows(Some(callback), LPARAM((&mut ctx as *mut Ctx) as isize)) };
        ctx.found
    }

    /// 把窗口裁剪为 0x0 区域：显示但完全不可见、不可点击（LucDock 同思路）。
    fn apply_zero_region(hwnd: HWND) {
        // SAFETY: 创建 0x0 区域并交给窗口系统（成功后区域由系统接管，不再手动释放）。
        unsafe {
            let region = CreateRectRgn(0, 0, 0, 0);
            if region.is_invalid() {
                return;
            }
            let result = SetWindowRgn(hwnd, Some(region), true);
            if result == 0 {
                let _ = DeleteObject(HGDIOBJ(region.0));
            }
        }
    }

    fn restore_region(hwnd: HWND) {
        // SAFETY: 移除窗口区域，恢复完整窗口形状。
        unsafe {
            let _ = SetWindowRgn(hwnd, None, true);
        }
    }

    pub(super) fn restore_all_regions() {
        let _lock = lock_bridge();
        for hwnd in overflow_windows() {
            restore_region(hwnd);
        }
        if let Some(tray) = taskbar_window() {
            restore_region(tray);
        }
        REGIONS_CLIPPED.store(false, Ordering::SeqCst);
    }

    fn find_chevron(uia: &UIAutomation, tray: HWND) -> Option<UIElement> {
        let condition = uia.create_true_condition().ok()?;
        let mut fallback: Option<UIElement> = None;
        for root in uia_roots(uia, tray) {
            let Ok(all) = root.find_all(TreeScope::Descendants, &condition) else {
                continue;
            };
            for element in all {
                if element.get_control_type().ok() != Some(ControlType::Button) {
                    continue;
                }
                let name = element.get_name().unwrap_or_default();
                if name.contains("显示隐藏的图标")
                    || name.to_ascii_lowercase().contains("show hidden")
                {
                    return Some(element);
                }
                if fallback.is_none()
                    && element
                        .get_automation_id()
                        .unwrap_or_default()
                        .eq_ignore_ascii_case(SYSTEM_TRAY_AUTOMATION_ID)
                {
                    fallback = Some(element);
                }
            }
        }
        fallback
    }

    fn find_notify_button_by_name(
        uia: &UIAutomation,
        root: &UIElement,
        wanted: &str,
    ) -> Option<UIElement> {
        let condition = uia.create_true_condition().ok()?;
        let all = root.find_all(TreeScope::Descendants, &condition).ok()?;
        for element in all {
            if element.get_control_type().ok() != Some(ControlType::Button) {
                continue;
            }
            if !element
                .get_automation_id()
                .unwrap_or_default()
                .eq_ignore_ascii_case(NOTIFY_ICON_AUTOMATION_ID)
            {
                continue;
            }
            let name = element.get_name().unwrap_or_default().trim().to_string();
            if name == wanted {
                return Some(element);
            }
        }
        None
    }

    fn collect_icons_from(
        uia: &UIAutomation,
        root: &UIElement,
        is_overflow: bool,
    ) -> Vec<TrayIconInfo> {
        let mut items = Vec::new();
        let Ok(condition) = uia.create_true_condition() else {
            return items;
        };
        let Ok(all) = root.find_all(TreeScope::Descendants, &condition) else {
            return items;
        };
        for element in all {
            if element.get_control_type().ok() != Some(ControlType::Button) {
                continue;
            }
            if !element
                .get_automation_id()
                .unwrap_or_default()
                .eq_ignore_ascii_case(NOTIFY_ICON_AUTOMATION_ID)
            {
                continue;
            }
            let name = element.get_name().unwrap_or_default().trim().to_string();
            if name.is_empty() {
                continue;
            }
            if items.iter().any(|item: &TrayIconInfo| item.name == name) {
                continue;
            }
            items.push(TrayIconInfo { name, is_overflow });
        }
        items
    }

    /// 一次「隐形溢出」会话：裁剪并显示任务栏 → 打开溢出区 → 收集/定位元素 → 恢复隐藏。
    struct OverflowSession {
        uia: UIAutomation,
        tray: Option<HWND>,
        tray_was_visible: bool,
        overflow: Option<HWND>,
        chevron: Option<UIElement>,
        opened_by_us: bool,
        keep_overflow_for_menu: bool,
    }

    impl OverflowSession {
        /// `open_overflow = false`：只读被动枚举（任务栏 + 已展开的溢出区），
        /// 绝不点击「显示隐藏的图标」按钮 —— 之前每次轮询都 Invoke 溢出按钮，
        /// 弹出的系统隐藏图标浮层会抢走用户正在打字窗口的焦点。
        /// `open_overflow = true`：仅在用户显式点击溢出区图标时才展开浮层。
        fn open(open_overflow: bool) -> Result<Self, String> {
            let uia = UIAutomation::new().map_err(|error| format!("UIA 初始化失败：{error}"))?;
            let Some(tray) = taskbar_window() else {
                return Err("未找到系统任务栏窗口".to_string());
            };
            // 先裁 0x0 再显示：完全不可见、不可点击；NOACTIVATE 不抢前台焦点
            let tray_was_visible = unsafe { IsWindowVisible(tray).as_bool() };
            if !tray_was_visible {
                apply_zero_region(tray);
                unsafe {
                    let _ = ShowWindow(tray, SW_SHOWNOACTIVATE);
                }
                std::thread::sleep(Duration::from_millis(35));
            }

            let mut chevron = None;
            let mut overflow = visible_overflow_window();
            let mut opened_by_us = false;

            if open_overflow {
                // 任务栏显示后 XAML 内容桥子窗口/按钮可能稍晚就绪，短暂轮询重试
                for _ in 0..8 {
                    std::thread::sleep(Duration::from_millis(25));
                    chevron = find_chevron(&uia, tray);
                    if chevron.is_some() {
                        break;
                    }
                }
                let Some(found_chevron) = chevron else {
                    if !tray_was_visible {
                        unsafe {
                            let _ = ShowWindow(tray, SW_HIDE);
                        }
                        restore_region(tray);
                    }
                    return Err("未找到系统托盘溢出按钮（可能不是 Windows 11 任务栏）".to_string());
                };
                chevron = Some(found_chevron.clone());

                // 预先裁剪所有溢出窗口（含隐藏的），消除 Explorer 上滑动画闪烁
                for hwnd in overflow_windows() {
                    apply_zero_region(hwnd);
                }
                REGIONS_CLIPPED.store(true, Ordering::SeqCst);

                if overflow.is_none() {
                    if let Ok(pattern) = found_chevron.get_pattern::<UIInvokePattern>() {
                        let _ = pattern.invoke();
                    }
                    for _ in 0..180 {
                        std::thread::sleep(Duration::from_millis(1));
                        if let Some(hwnd) = visible_overflow_window() {
                            overflow = Some(hwnd);
                            break;
                        }
                    }
                    opened_by_us = overflow.is_some();
                }
                if let Some(hwnd) = overflow {
                    apply_zero_region(hwnd);
                    // 等待 XAML 溢出项填充（真实内容在 DesktopWindowContentBridge 子窗口里）
                    for _ in 0..8 {
                        let ready = uia_roots(&uia, hwnd)
                            .iter()
                            .any(|root| !collect_icons_from(&uia, root, true).is_empty());
                        if ready {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                }
            } else {
                // 被动枚举：只等主托盘 XAML 内容桥就绪（固定托盘图标），不碰溢出浮层。
                for _ in 0..10 {
                    let ready = uia_roots(&uia, tray)
                        .iter()
                        .any(|root| !collect_icons_from(&uia, root, false).is_empty());
                    if ready {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }

            Ok(Self {
                uia,
                tray: Some(tray),
                tray_was_visible,
                overflow,
                chevron,
                opened_by_us,
                keep_overflow_for_menu: false,
            })
        }

        fn close(&mut self) {
            if self.opened_by_us {
                if let Some(chevron) = self.chevron.as_ref() {
                    if let Ok(pattern) = chevron.get_pattern::<UIInvokePattern>() {
                        let _ = pattern.invoke();
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                self.opened_by_us = false;
            }
            if let Some(tray) = self.tray.take().filter(|_| !self.tray_was_visible) {
                unsafe {
                    let _ = ShowWindow(tray, SW_HIDE);
                }
                restore_region(tray);
            }
            self.overflow = None;
        }
    }

    impl Drop for OverflowSession {
        fn drop(&mut self) {
            if !self.keep_overflow_for_menu {
                self.close();
            } else if let Some(tray) = self.tray.take().filter(|_| !self.tray_was_visible) {
                unsafe {
                    let _ = ShowWindow(tray, SW_HIDE);
                }
                restore_region(tray);
            }
        }
    }

    fn find_target(session: &OverflowSession, name: &str, is_overflow: bool) -> Option<UIElement> {
        let order: [Option<HWND>; 2] = if is_overflow {
            [session.overflow, session.tray]
        } else {
            [session.tray, session.overflow]
        };
        for hwnd in order.into_iter().flatten() {
            for root in uia_roots(&session.uia, hwnd) {
                if let Some(element) = find_notify_button_by_name(&session.uia, &root, name) {
                    return Some(element);
                }
            }
        }
        None
    }

    pub(super) fn list_icons(include_overflow: bool) -> Result<Vec<TrayIconInfo>, String> {
        let _lock = lock_bridge();
        let _busy = BusyGuard::new();
        let session = OverflowSession::open(include_overflow)?;
        let mut icons: Vec<TrayIconInfo> = Vec::new();
        // 主托盘优先，其次溢出区；跨根节点按名称去重
        let sources: [(Option<HWND>, bool); 2] = [(session.tray, false), (session.overflow, true)];
        for (hwnd, is_overflow) in sources {
            let Some(hwnd) = hwnd else {
                continue;
            };
            for root in uia_roots(&session.uia, hwnd) {
                for icon in collect_icons_from(&session.uia, &root, is_overflow) {
                    if !icons.iter().any(|item| item.name == icon.name) {
                        icons.push(icon);
                    }
                }
            }
        }
        drop(session);
        Ok(icons)
    }

    fn send_apps_key() {
        // SAFETY: 向当前前台窗口发送 VK_APPS（上下文菜单键）。
        unsafe {
            keybd_event(VK_APPS.0 as u8, 0, Default::default(), 0);
            keybd_event(VK_APPS.0 as u8, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    fn schedule_overflow_cleanup(overflow: HWND) {
        let overflow_raw = overflow.0 as isize;
        std::thread::spawn(move || {
            // 先给原生右键菜单一点弹出时间
            std::thread::sleep(Duration::from_millis(450));
            let start = Instant::now();
            while has_visible_popup_menu() && start.elapsed() < Duration::from_secs(25) {
                std::thread::sleep(Duration::from_millis(100));
            }
            let hwnd = HWND(overflow_raw as *mut std::ffi::c_void);
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        });
    }

    pub(super) fn trigger_icon(
        name: &str,
        is_overflow: bool,
        right_click: bool,
    ) -> Result<(), String> {
        let _lock = lock_bridge();
        let _busy = BusyGuard::new();
        // 只有点击溢出区图标时才展开溢出浮层；固定托盘图标直接被动读取。
        let mut session = OverflowSession::open(is_overflow)?;
        let Some(target) = find_target(&session, name, is_overflow) else {
            return Err(format!("未找到托盘图标：{name}"));
        };

        if right_click {
            // 聚焦图标后发送 VK_APPS 弹出应用原生菜单；不再调用 SetCursorPos
            // 把用户光标拽到托盘图标位置（会打断用户正在进行的操作）。
            unsafe {
                let _ = AllowSetForegroundWindow(u32::MAX);
            }
            let _ = target.set_focus();
            std::thread::sleep(Duration::from_millis(45));
            send_apps_key();
            std::thread::sleep(Duration::from_millis(180));
            if let Some(overflow) = session.overflow.take() {
                // 溢出窗口保持 0x0 裁剪与可见，等菜单关闭后再隐藏
                session.keep_overflow_for_menu = true;
                schedule_overflow_cleanup(overflow);
            }
            drop(session);
            return Ok(());
        }

        // 左键：UIA Invoke 原生调用（不切焦点，不会关掉托盘应用弹出的面板）
        let pattern = target
            .get_pattern::<UIInvokePattern>()
            .map_err(|error| format!("该托盘图标不支持调用：{error}"))?;
        pattern
            .invoke()
            .map_err(|error| format!("触发托盘图标失败：{error}"))?;
        std::thread::sleep(Duration::from_millis(160));
        if let Some(overflow) = session.overflow.take() {
            unsafe {
                let _ = ShowWindow(overflow, SW_HIDE);
            }
        }
        session.opened_by_us = false;
        drop(session);
        Ok(())
    }

    /// 便于诊断：当前是否仍有被裁剪的溢出窗口。
    #[allow(dead_code)]
    pub(super) fn regions_clipped() -> bool {
        REGIONS_CLIPPED.load(Ordering::SeqCst)
    }
}

// ---------------------------------------------------------------------------
// Command glue
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn list_icons_impl(include_overflow: bool) -> Result<Vec<TrayIconInfo>, String> {
    win::list_icons(include_overflow)
}

#[cfg(target_os = "windows")]
fn trigger_icon_impl(name: &str, is_overflow: bool, right_click: bool) -> Result<(), String> {
    win::trigger_icon(name, is_overflow, right_click)
}

#[cfg(not(target_os = "windows"))]
fn list_icons_impl(_include_overflow: bool) -> Result<Vec<TrayIconInfo>, String> {
    Ok(Vec::new())
}

#[cfg(not(target_os = "windows"))]
fn trigger_icon_impl(_name: &str, _is_overflow: bool, _right_click: bool) -> Result<(), String> {
    Err("系统托盘桥接仅支持 Windows".to_string())
}
