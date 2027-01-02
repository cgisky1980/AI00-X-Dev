//! Shell extensions run in a disposable STA process, separate from the desktop.
use windows::{
    core::{w, Interface, Result, HSTRING, PCSTR},
    Win32::{
        Foundation::*,
        System::Ole::{OleInitialize, OleUninitialize},
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};

unsafe extern "system" fn messages(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    _: usize,
    data: usize,
) -> LRESULT {
    if matches!(
        msg,
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
    ) {
        // The subclass is removed before the stack-owned interface is dropped.
        let menu = &*(data as *const IContextMenu);
        if let Ok(handler) = menu.cast::<IContextMenu3>() {
            let mut value = LRESULT(0);
            if handler
                .HandleMenuMsg2(msg, wp, lp, Some(&mut value))
                .is_ok()
            {
                return value;
            }
        } else if let Ok(handler) = menu.cast::<IContextMenu2>() {
            if handler.HandleMenuMsg(msg, wp, lp).is_ok() {
                return LRESULT(0);
            }
        }
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

unsafe fn popup(path: &std::ffi::OsStr) -> Result<()> {
    let mut point = POINT::default();
    GetCursorPos(&mut point)?;
    let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None)?;
    let menu: IContextMenu = item.BindToHandler(None, &BHID_SFUIObject)?;
    let hwnd = CreateWindowExW(
        WS_EX_TOOLWINDOW,
        w!("STATIC"),
        w!(""),
        WS_POPUP,
        point.x,
        point.y,
        1,
        1,
        None,
        None,
        None,
        None,
    )?;
    let result = (|| -> Result<()> {
        let handle = CreatePopupMenu()?;
        let query = menu.QueryContextMenu(handle, 0, 1, 0x7fff, CMF_NORMAL);
        let _ = SetWindowSubclass(hwnd, Some(messages), 1, std::ptr::from_ref(&menu) as usize);
        let _ = SetForegroundWindow(hwnd);
        let cmd = if query.is_ok() {
            TrackPopupMenu(
                handle,
                TPM_RETURNCMD | TPM_RIGHTBUTTON,
                point.x,
                point.y,
                None,
                hwnd,
                None,
            )
            .0
        } else {
            0
        };
        let _ = RemoveWindowSubclass(hwnd, Some(messages), 1);
        let _ = DestroyMenu(handle);
        query.ok()?;
        if cmd > 0 {
            menu.InvokeCommand(&CMINVOKECOMMANDINFO {
                cbSize: std::mem::size_of::<CMINVOKECOMMANDINFO>() as u32,
                hwnd,
                lpVerb: PCSTR((cmd - 1) as usize as *const u8),
                nShow: SW_SHOWNORMAL.0,
                fMask: SEE_MASK_NOASYNC,
                ..Default::default()
            })?;
        }
        Ok(())
    })();
    let _ = DestroyWindow(hwnd);
    result
}

pub fn show(path: &std::ffi::OsStr) -> Result<()> {
    unsafe {
        OleInitialize(None)?;
        let result = popup(path);
        OleUninitialize();
        result
    }
}
