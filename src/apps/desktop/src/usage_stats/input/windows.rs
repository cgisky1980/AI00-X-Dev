//! Windows Raw Input capture thread (global keyboard + mouse counters).
//!
//! Creates a hidden top-level window on a dedicated thread, registers for
//! keyboard + mouse Raw Input with `RIDEV_INPUTSINK` (works while another app
//! is in the foreground), and feeds [`InputShared`] from the `WM_INPUT`
//! handler. Only counts are recorded — never text, key order or window titles.

use std::cell::RefCell;
use std::collections::HashSet;
use std::ffi::c_void;
use std::mem::size_of;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use anyhow::{anyhow, Result};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::Graphics::Gdi::HBRUSH;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::GetDpiForSystem;
use windows::Win32::UI::Input::{
    GetRawInputData, RegisterRawInputDevices, HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER,
    RIDEV_INPUTSINK, RID_INPUT, RIM_TYPEKEYBOARD, RIM_TYPEMOUSE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetCursorPos, GetMessageW, RegisterClassExW,
    TranslateMessage, HCURSOR, HICON, MSG, RI_KEY_BREAK, RI_MOUSE_LEFT_BUTTON_DOWN,
    RI_MOUSE_MIDDLE_BUTTON_DOWN, RI_MOUSE_RIGHT_BUTTON_DOWN, RI_MOUSE_WHEEL, WINDOW_EX_STYLE,
    WM_INPUT, WNDCLASSEXW, WNDCLASS_STYLES, WS_OVERLAPPEDWINDOW,
};

use super::{InputShared, MouseButton};

static SINK: OnceLock<Arc<InputShared>> = OnceLock::new();
static DPI: AtomicU32 = AtomicU32::new(96);
static LAST_CURSOR: Mutex<Option<(i32, i32)>> = Mutex::new(None);

thread_local! {
    /// Keys currently held down — filters repeated make codes from drivers.
    static HELD_KEYS: RefCell<HashSet<u16>> = RefCell::new(HashSet::new());
}

/// Start the hidden-window message loop that receives `WM_INPUT`.
pub fn run_raw_input_loop(shared: Arc<InputShared>) -> Result<()> {
    if SINK.set(shared).is_err() {
        return Err(anyhow!("raw input sink already running"));
    }

    // SAFETY: Win32 window creation + message pump run on this dedicated
    // thread; the hidden window lives for the whole message loop.
    unsafe {
        let dpi = GetDpiForSystem();
        DPI.store(if dpi == 0 { 96 } else { dpi }, Ordering::Relaxed);

        let module = GetModuleHandleW(None)?;
        let hinstance = HINSTANCE(module.0);

        let class_wide: Vec<u16> = "Ai00XInputSink\0".encode_utf16().collect();
        let title_wide: Vec<u16> = "Ai00XInputSink\0".encode_utf16().collect();

        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: WNDCLASS_STYLES(0),
            lpfnWndProc: Some(wndproc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: HICON::default(),
            hCursor: HCURSOR::default(),
            hbrBackground: HBRUSH::default(),
            lpszMenuName: PCWSTR::null(),
            lpszClassName: PCWSTR(class_wide.as_ptr()),
            hIconSm: HICON::default(),
        };
        RegisterClassExW(&wc);

        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(class_wide.as_ptr()),
            PCWSTR(title_wide.as_ptr()),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinstance),
            None,
        )?;

        // HID usage page 0x01 (generic desktop): usage 0x06 keyboard,
        // usage 0x02 mouse. RIDEV_INPUTSINK delivers input even while our
        // window is not the foreground window.
        let devices = [
            RAWINPUTDEVICE {
                usUsagePage: 0x01,
                usUsage: 0x06,
                dwFlags: RIDEV_INPUTSINK,
                hwndTarget: hwnd,
            },
            RAWINPUTDEVICE {
                usUsagePage: 0x01,
                usUsage: 0x02,
                dwFlags: RIDEV_INPUTSINK,
                hwndTarget: hwnd,
            },
        ];
        RegisterRawInputDevices(&devices, size_of::<RAWINPUTDEVICE>() as u32)?;

        log::info!(
            "usage_stats: raw input sink started (dpi={})",
            DPI.load(Ordering::Relaxed)
        );

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}

unsafe extern "system" fn wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_INPUT {
        // RIDEV_INPUTSINK requires returning 0 after processing WM_INPUT.
        let _ = std::panic::catch_unwind(|| handle_raw_input(lparam));
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn handle_raw_input(lparam: LPARAM) {
    let Some(shared) = SINK.get() else {
        return;
    };
    let header_size = size_of::<RAWINPUTHEADER>() as u32;
    let hraw = HRAWINPUT(lparam.0 as *mut c_void);

    let mut size: u32 = 0;
    // SAFETY: first call queries the required buffer size (pdata = None).
    let probe = unsafe { GetRawInputData(hraw, RID_INPUT, None, &mut size, header_size) };
    if probe == u32::MAX || size == 0 {
        return;
    }

    // u64-backed buffer keeps RAWINPUT alignment (the struct has pointers).
    let mut buf = vec![0u64; (size as usize).div_ceil(8)];
    let mut read_size = size;
    // SAFETY: buffer holds at least `size` bytes and is aligned; the size is
    // passed back via `read_size`.
    let read = unsafe {
        GetRawInputData(
            hraw,
            RID_INPUT,
            Some(buf.as_mut_ptr().cast()),
            &mut read_size,
            header_size,
        )
    };
    if read == u32::MAX || read == 0 {
        return;
    }

    // SAFETY: GetRawInputData filled a valid RAWINPUT struct at buffer start.
    let raw = unsafe { &*(buf.as_ptr() as *const RAWINPUT) };
    if raw.header.dwType == RIM_TYPEKEYBOARD.0 {
        // SAFETY: dwType == keyboard → the union holds `keyboard`.
        let kb = unsafe { raw.data.keyboard };
        handle_keyboard(shared, kb.VKey, kb.Flags);
    } else if raw.header.dwType == RIM_TYPEMOUSE.0 {
        // SAFETY: dwType == mouse → the union holds `mouse`.
        let ms = unsafe { raw.data.mouse };
        handle_mouse(shared, &ms);
    }
}

fn handle_keyboard(shared: &InputShared, vk: u16, flags: u16) {
    let is_break = (u32::from(flags) & RI_KEY_BREAK) != 0;
    HELD_KEYS.with(|held| {
        let mut held = held.borrow_mut();
        if is_break {
            held.remove(&vk);
            return;
        }
        // Raw Input emits make/break only; the held set guards against
        // drivers that repeat make codes while a key is held.
        if !held.insert(vk) {
            return;
        }
        shared.record_key(vk);
    });
}

fn handle_mouse(shared: &InputShared, ms: &windows::Win32::UI::Input::RAWMOUSE) {
    // SAFETY: usButtonFlags/usButtonData share the union and are plain u16
    // values valid for mouse Raw Input.
    let (button_flags, button_data) = unsafe {
        let a = ms.Anonymous.Anonymous;
        (u32::from(a.usButtonFlags), a.usButtonData)
    };

    if button_flags & RI_MOUSE_LEFT_BUTTON_DOWN != 0 {
        shared.record_click(MouseButton::Left);
    }
    if button_flags & RI_MOUSE_RIGHT_BUTTON_DOWN != 0 {
        shared.record_click(MouseButton::Right);
    }
    if button_flags & RI_MOUSE_MIDDLE_BUTTON_DOWN != 0 {
        shared.record_click(MouseButton::Middle);
    }
    if button_flags & RI_MOUSE_WHEEL != 0 {
        let delta = i32::from(button_data as i16);
        let notches = (f64::from(delta.abs()) / 120.0).round().max(1.0) as i64;
        shared.record_wheel(notches);
    }

    // Cursor travel from screen positions (device-independent, multi-monitor
    // aware), normalized to 96-DPI logical pixels.
    let mut pt = POINT::default();
    // SAFETY: GetCursorPos writes into the provided POINT.
    if unsafe { GetCursorPos(&mut pt) }.is_ok() {
        let Ok(mut last) = LAST_CURSOR.lock() else {
            return;
        };
        if let Some((lx, ly)) = *last {
            let dx = f64::from(pt.x - lx);
            let dy = f64::from(pt.y - ly);
            let dist = dx.hypot(dy);
            // Ignore teleports (cursor warp / monitor hot-swap).
            if dist > 0.0 && dist < 4000.0 {
                let dpi = f64::from(DPI.load(Ordering::Relaxed).max(96));
                shared.record_mouse_move(dist * 96.0 / dpi);
            }
        }
        *last = Some((pt.x, pt.y));
    }
}
