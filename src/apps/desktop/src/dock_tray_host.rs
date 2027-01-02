//! Optional Windows notification-area host. Keep Explorer's registration in sync
//! so switching back does not strand applications that register only once.
use crate::tray_bridge::TrayIconInfo;
use std::sync::{
    atomic::{AtomicIsize, Ordering},
    Mutex,
};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;

static HOST: AtomicIsize = AtomicIsize::new(0);
static ITEMS: Mutex<Vec<Item>> = Mutex::new(Vec::new());
static THREAD: Mutex<Option<std::thread::JoinHandle<()>>> = Mutex::new(None);

#[derive(Default, Clone)]
struct Item {
    id: String,
    hwnd: isize,
    pid: u32,
    uid: u32,
    callback: u32,
    version: u32,
    hidden: bool,
    system_status: bool,
    standard_tip: bool,
    name: String,
    icon: Option<String>,
    rect: Option<[i32; 4]>,
}

pub fn is_host(hwnd: HWND) -> bool {
    hwnd.0 as isize == HOST.load(Ordering::Acquire)
}

fn pid(hwnd: HWND) -> u32 {
    let mut id = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut id));
    }
    id
}

fn read(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

fn key(owner: isize, uid: u32, guid: &[u8]) -> String {
    if guid.iter().any(|&b| b != 0) {
        format!("g{guid:02x?}")
    } else {
        format!("w{owner:x}-{uid:x}")
    }
}

fn packed(x: i32, y: i32) -> isize {
    ((x & 65535) | (y << 16)) as isize
}

// Shell_NotifyIcon uses a fixed-width wire layout, including on x64.
fn update(data: &[u8]) -> Option<()> {
    let op = read(data, 4)?;
    let owner = read(data, 12)? as i32 as isize;
    let uid = read(data, 16)?;
    let flags = read(data, 20)?;
    let guid = if flags & 32 != 0 {
        data.get(944..960)?
    } else {
        &[]
    };
    let id = key(owner, uid, guid);
    let mut items = ITEMS.lock().ok()?;
    let index = items.iter().position(|i| i.id == id);
    let mut item = index.map(|i| items[i].clone()).unwrap_or_default();
    if owner != 0 {
        let process = pid(HWND(owner as _));
        if process == 0
            || (item.pid != 0 && item.pid != process && pid(HWND(item.hwnd as _)) == item.pid)
        {
            return None;
        }
        item.pid = process;
        item.hwnd = owner;
        item.uid = uid;
    }
    if item.hwnd == 0 {
        return None;
    }
    item.id = id;
    // Windows 的音量、网络、电源已有独立按钮；保留其他系统和第三方图标。
    item.system_status = matches!(
        guid,
        [
            0x73..=0x75,
            0xae,
            0x20,
            0x78,
            0xe3,
            0x23,
            0x29,
            0x42,
            0x82,
            0xc1,
            0xe4,
            0x1c,
            0xb6,
            0x7d,
            0x5b,
            0x9c
        ]
    );
    match op {
        0 | 1 => {
            if flags & 1 != 0 {
                item.callback = read(data, 24)?;
            }
            if flags & 4 != 0 {
                item.standard_tip = flags & 0x80 != 0;
                let text: Vec<_> = data
                    .get(32..288)?
                    .chunks_exact(2)
                    .map(|p| u16::from_le_bytes([p[0], p[1]]))
                    .take_while(|&v| v != 0)
                    .collect();
                item.name = String::from_utf16_lossy(&text);
            }
            if flags & 8 != 0 && read(data, 292)? & 1 != 0 {
                item.hidden = read(data, 288)? & 1 != 0;
            }
            if flags & 2 != 0 {
                let raw = read(data, 28)? as i32 as isize;
                // Copy while the sender owns the source. Never retain the borrowed handle.
                unsafe {
                    if let Ok(copy) = CopyIcon(HICON(raw as _)) {
                        item.icon =
                            crate::usage_stats::platform::windows::icon::hicon_to_base64(copy);
                        let _ = DestroyIcon(copy);
                    }
                }
            }
        }
        2 => {
            items.remove(index?);
            return Some(());
        }
        4 => {
            index?;
            item.version = read(data, 808)?;
        }
        _ => return None,
    }
    if let Some(i) = index {
        items[i] = item;
    } else if op == 0 && items.len() < 512 {
        items.push(item);
    } else {
        return None;
    }
    Some(())
}

fn query(data: &[u8]) -> Option<isize> {
    let id = key(
        read(data, 16)? as i32 as isize,
        read(data, 20)?,
        data.get(24..40)?,
    );
    let [x, y, w, h] = ITEMS.lock().ok()?.iter().find(|i| i.id == id)?.rect?;
    match read(data, 4)? {
        1 => Some(packed(x, y)),
        2 => Some(packed(w, h)),
        _ => None,
    }
}

#[repr(C)]
struct CopyData {
    kind: usize,
    len: u32,
    ptr: *const u8,
}

pub fn explorer() -> Option<HWND> {
    unsafe {
        let first = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()).ok()?;
        if is_host(first) {
            FindWindowExW(None, Some(first), w!("Shell_TrayWnd"), PCWSTR::null()).ok()
        } else {
            Some(first)
        }
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_DESTROY {
        PostQuitMessage(0);
        return LRESULT(0);
    }
    if msg == WM_COPYDATA && lp.0 != 0 {
        // Windows marshals COPYDATASTRUCT for the duration of this synchronous call.
        let packet = &*(lp.0 as *const CopyData);
        let mut accepted = false;
        if !packet.ptr.is_null() && (8..=4096).contains(&packet.len) {
            let bytes = std::slice::from_raw_parts(packet.ptr, packet.len as usize);
            if packet.kind == 3 {
                if let Some(pos) = query(bytes) {
                    return LRESULT(pos);
                }
            } else if packet.kind == 1 {
                accepted = update(bytes).is_some();
            }
        }
        if let Some(shell) = explorer().filter(|s| *s != hwnd) {
            let mut result = 0;
            if SendMessageTimeoutW(shell, msg, wp, lp, SMTO_ABORTIFHUNG, 300, Some(&mut result)).0
                != 0
            {
                return LRESULT(result as isize);
            }
        }
        return LRESULT(accepted as isize);
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

fn announce() {
    unsafe {
        let msg = RegisterWindowMessageW(w!("TaskbarCreated"));
        if msg != 0 {
            let _ = SendNotifyMessageW(HWND_BROADCAST, msg, WPARAM(0), LPARAM(0));
        }
    }
}

fn run(ready: std::sync::mpsc::Sender<bool>) -> windows::core::Result<()> {
    unsafe {
        let class = w!("Shell_TrayWnd");
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let band = explorer().map(|w| GetPropW(w, w!("TaskbandHWND")));
        RegisterClassW(&WNDCLASSW {
            hInstance: instance,
            lpszClassName: class,
            lpfnWndProc: Some(proc),
            ..Default::default()
        });
        let host = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            class,
            w!("Ai00-X Tray"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )?;
        HOST.store(host.0 as isize, Ordering::Release);
        if let Some(value) = band.filter(|v| !v.is_invalid()) {
            let _ = SetPropW(host, w!("TaskbandHWND"), Some(value));
        }
        if FindWindowW(class, PCWSTR::null()).ok() == Some(host) && ready.send(true).is_ok() {
            announce();
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                DispatchMessageW(&msg);
            }
        } else {
            let _ = DestroyWindow(host);
        }
        HOST.store(0, Ordering::Release);
        if let Ok(mut list) = ITEMS.lock() {
            list.clear();
        }
        announce();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_update_and_geometry() {
        unsafe {
            let hwnd = CreateWindowExW(
                Default::default(),
                w!("STATIC"),
                w!("Dock test"),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let mut bytes = [0u8; 960];
            bytes[12..16].copy_from_slice(&(hwnd.0 as u32).to_le_bytes());
            bytes[16] = 17;
            bytes[20] = 5;
            bytes[24..28].copy_from_slice(&(WM_APP + 1).to_le_bytes());
            bytes[32] = b'A';
            update(&bytes).unwrap();
            bytes[4] = 1;
            bytes[32] = b'B';
            update(&bytes).unwrap();
            let item = ITEMS.lock().unwrap()[0].clone();
            assert_eq!(item.name, "B");
            activate(&item.id, true, [-900, 800], None, None).unwrap();
            let mut request = [0u8; 40];
            request[4] = 1;
            request[16..24].copy_from_slice(&bytes[12..20]);
            assert_eq!(query(&request), Some(packed(-908, 800)));
            activate(
                &item.id,
                false,
                [-900, 800],
                Some("move"),
                Some([-924, 820, 48, 48]),
            )
            .unwrap();
            assert_eq!(query(&request), Some(packed(-924, 820)));
            request[4] = 2;
            assert_eq!(query(&request), Some(packed(48, 48)));
            bytes[4] = 2;
            update(&bytes).unwrap();
            assert!(query(&request).is_none());
            assert!(update(&[0; 10]).is_none());
            let _ = DestroyWindow(hwnd);
        }
    }
}

pub fn start() -> Result<(), String> {
    let mut worker = THREAD.lock().map_err(|e| e.to_string())?;
    if HOST.load(Ordering::Acquire) != 0 {
        return Ok(());
    }
    let standalone = crate::taskbar::standalone();
    if !crate::taskbar::active() || (!standalone && explorer().is_none()) {
        return Err("请先启用任务栏接管".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    *worker = Some(std::thread::spawn(move || {
        let _ = run(tx);
    }));
    rx.recv_timeout(std::time::Duration::from_secs(2))
        .map_err(|_| "原生托盘未就绪，继续使用兼容模式".to_string())?;
    drop(worker);
    // 登录初期可能还没有任何应用注册图标。宿主窗口就绪即可接收后续注册。
    if standalone {
        return Ok(());
    }
    for _ in 0..30 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if let Some(icons) = list() {
            let images = icons.iter().filter(|item| item.icon.is_some()).count();
            if images > 0 {
                log::info!(
                    "[dock-tray] native active: {} registrations, {} images",
                    icons.len(),
                    images
                );
                return Ok(());
            }
        }
    }
    stop();
    Err("未收到原生图标，已恢复兼容托盘".into())
}

pub fn stop() {
    let Ok(mut worker) = THREAD.lock() else {
        return;
    };
    let raw = HOST.load(Ordering::Acquire);
    if raw != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(raw as _)), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
    if let Some(thread) = worker.take() {
        let _ = thread.join();
        log::info!("[dock-tray] native host stopped");
    }
}

pub fn list() -> Option<Vec<TrayIconInfo>> {
    if HOST.load(Ordering::Acquire) == 0 {
        return None;
    }
    let mut items = ITEMS.lock().ok()?;
    items.retain(|item| pid(HWND(item.hwnd as _)) == item.pid);
    let icons: Vec<_> = items
        .iter()
        .filter(|item| !item.hidden && !item.system_status)
        .enumerate()
        .map(|(index, item)| TrayIconInfo {
            native_id: Some(item.id.clone()),
            custom_popup: item.version >= 4 && !item.standard_tip,
            name: if item.name.is_empty() {
                format!("应用 {}", item.pid)
            } else {
                item.name.clone()
            },
            icon: item.icon.clone(),
            is_overflow: index >= 4,
        })
        .collect();
    Some(icons)
}

pub fn activate(
    id: &str,
    right: bool,
    point: [i32; 2],
    action: Option<&str>,
    rect: Option<[i32; 4]>,
) -> Result<u32, String> {
    let [x, y] = point;
    let mut items = ITEMS.lock().map_err(|e| e.to_string())?;
    let item = items.iter_mut().find(|i| i.id == id).ok_or("图标已退出")?;
    let hwnd = HWND(item.hwnd as _);
    if pid(hwnd) != item.pid || item.callback < WM_USER {
        return Err("无效的托盘回调".into());
    }
    item.rect = Some(rect.unwrap_or([x - 8, y, 16, 16]));
    // 回调坐标必须命中图标，否则自行命中测试的客户端会直接收起浮层。
    let (x, y) = rect.map_or((x, y), |[left, top, w, h]| (left + w / 2, top + h / 2));
    let item = item.clone();
    drop(items);
    if right || action.is_none() {
        log::debug!(
            "[dock-tray] pid={} version={} right={right} icon=({x},{y})",
            item.pid,
            item.version
        );
        unsafe {
            let _ = AllowSetForegroundWindow(item.pid);
        }
    }
    let events: &[u32] = match action {
        Some("enter") if item.version >= 4 && !item.standard_tip => &[WM_MOUSEMOVE, WM_USER + 6],
        Some("leave") if item.version >= 4 && !item.standard_tip => &[WM_USER + 7],
        Some("enter" | "move") => &[WM_MOUSEMOVE],
        Some("leave") => &[0x02a3],
        Some("double") => &[WM_LBUTTONDBLCLK],
        _ if right && item.version >= 3 => {
            &[WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_CONTEXTMENU]
        }
        _ if right => &[WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_RBUTTONUP],
        _ if item.version >= 3 => &[WM_LBUTTONDOWN, WM_LBUTTONUP, WM_USER],
        _ => &[WM_LBUTTONDOWN, WM_LBUTTONUP],
    };
    for &event in events {
        if event == WM_RBUTTONUP {
            std::thread::sleep(std::time::Duration::from_millis(18));
            if pid(hwnd) != item.pid {
                return Err("托盘程序已退出".into());
            }
        }
        let (wp, lp) = if item.version >= 4 {
            (packed(x, y) as usize, packed(event as i32, item.uid as i32))
        } else {
            (item.uid as usize, event as isize)
        };
        unsafe {
            PostMessageW(Some(hwnd), item.callback, WPARAM(wp), LPARAM(lp))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(item.pid)
}
