//! Windows 图片文件系统关联 + 外部命令行打开图片。
//!
//! 关联方式（仅写 `HKCU`，无需管理员权限，可随时移除）：
//! - ProgId `Ai00X.Image`（`shell\open\command` → `"<exe>" "%1"`）
//! - 各图片扩展名 `OpenWithProgids` 加入 `Ai00X.Image`（资源管理器「打开方式」可见）
//! - `Software\Ai00-X\Capabilities` + `RegisteredApplications`（Windows 设置→默认应用可见）
//! - `SystemFileAssociations\.ext\shell\Ai00XView`（右键菜单「用 Ai00-X 查看图片」）
//!
//! Windows 10/11 不允许程序静默抢占默认程序：注册后由用户在「打开方式」或
//! 「设置 → 默认应用」里确认默认项；右键菜单与「打开方式」立即可用。
//!
//! 外部打开：启动参数或单实例转发携带的图片路径 → 写入 UI 偏好 `image.openFile`
//! （复用「文件管理器 → 看图」的 `pref_get` / `kv_changed` 通道）+ 打开/聚焦 `image` 窗口。

use serde::Serialize;
use std::path::Path;
use tauri::AppHandle;

/// 参与系统关联的图片扩展名（小写、不含点）。
pub const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "bmp", "avif", "svg", "ico", "tif", "tiff",
];

const PROG_ID: &str = "Ai00X.Image";
const APP_NAME: &str = "Ai00-X";
const CAPABILITIES_REL: &str = r"Software\Ai00-X\Capabilities";

/// 看图窗口读取的待打开文件偏好键（与 `openDesktopFile` 共用）。
const OPEN_FILE_PREF_KEY: &str = "image.openFile";

/// 路径是否为看图系统支持的图片扩展名。
pub fn is_image_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            IMAGE_EXTENSIONS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

/// 从命令行参数中找出第一个存在的图片文件路径（跳过 `-`/`--` 开关参数）。
pub fn parse_image_arg<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for arg in args {
        let raw = arg.as_ref().trim();
        if raw.is_empty() || raw.starts_with('-') {
            continue;
        }
        let candidate = raw.trim_matches('"');
        if is_image_path(candidate) && Path::new(candidate).is_file() {
            return Some(candidate.to_string());
        }
    }
    None
}

/// 从外部（启动参数 / 单实例转发）打开图片。
///
/// 写入 `image.openFile` 偏好并触发 `kv_changed`：看图窗口已打开时即时收到并清掉偏好；
/// 未打开时由新建窗口初始化 `pref_get` 取走。
pub fn open_external_image(app: &AppHandle, path: String) {
    if !is_image_path(&path) {
        return;
    }
    let app_handle = app.clone();
    let _task = tauri::async_runtime::spawn(async move {
        if let Err(err) =
            crate::kv_store::pref_set(app_handle.clone(), OPEN_FILE_PREF_KEY.to_string(), path)
                .await
        {
            log::warn!("[image-association] set open pref failed: {err}");
        }
        if let Err(err) =
            crate::window_template::open_app_window(app_handle, "image".to_string()).await
        {
            log::warn!("[image-association] open image window failed: {err}");
        }
    });
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssociationStatus {
    pub supported: bool,
    pub registered: bool,
    pub extensions: Vec<String>,
}

#[tauri::command]
pub fn image_studio_association_status() -> AssociationStatus {
    AssociationStatus {
        supported: cfg!(windows),
        registered: is_registered(),
        extensions: IMAGE_EXTENSIONS
            .iter()
            .map(|ext| (*ext).to_string())
            .collect(),
    }
}

#[tauri::command]
pub fn image_studio_register_association() -> Result<AssociationStatus, String> {
    register_impl()?;
    Ok(image_studio_association_status())
}

#[tauri::command]
pub fn image_studio_unregister_association() -> Result<AssociationStatus, String> {
    unregister_impl()?;
    Ok(image_studio_association_status())
}

/// 打开 Windows「默认应用」设置页（由用户确认默认看图程序）。
#[tauri::command]
pub fn image_studio_open_default_apps_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg("ms-settings:defaultapps")
            .spawn()
            .map_err(|e| format!("无法打开系统默认应用设置：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("系统关联仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod win_reg {
    use super::{APP_NAME, CAPABILITIES_REL, IMAGE_EXTENSIONS, PROG_ID};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE,
        REG_SZ,
    };
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    fn wide(text: &str) -> Vec<u16> {
        OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn reg_create(subkey: &str) -> Result<HKEY, String> {
        let path = wide(subkey);
        let mut key = HKEY::default();
        // SAFETY: path 为以 NUL 结尾的 UTF-16；成功时返回的句柄由调用方关闭。
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(path.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut key,
                None,
            )
        };
        if rc == ERROR_SUCCESS {
            Ok(key)
        } else {
            Err(format!("无法创建注册表键 {subkey}（错误码 {}）", rc.0))
        }
    }

    /// 写字符串值（`name = None` 写默认值）。
    ///
    /// SAFETY: `key` 必须是已打开的注册表键句柄。
    unsafe fn reg_set_str(key: HKEY, name: Option<&str>, value: &str) -> Result<(), String> {
        let data = wide(value);
        let bytes: Vec<u8> = data.iter().flat_map(|unit| unit.to_le_bytes()).collect();
        let name_w = name.map(wide);
        let name_ptr = name_w
            .as_ref()
            .map_or(PCWSTR::null(), |buf| PCWSTR(buf.as_ptr()));
        let rc = RegSetValueExW(key, name_ptr, None, REG_SZ, Some(bytes.as_slice()));
        if rc == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(format!("写入注册表值失败（错误码 {}）", rc.0))
        }
    }

    fn reg_set_tree(path: &str, values: &[(&str, &str)]) -> Result<(), String> {
        let key = reg_create(path)?;
        let mut result = Ok(());
        for (name, value) in values {
            // SAFETY: key 有效；value 在调用期间存活。
            if let Err(err) = unsafe { reg_set_str(key, Some(name), value) } {
                result = Err(err);
                break;
            }
        }
        // SAFETY: key 由 reg_create 返回且只关闭一次。
        unsafe {
            let _ = RegCloseKey(key);
        }
        result
    }

    fn reg_delete_tree(path: &str) {
        let p = wide(path);
        // SAFETY: 删除不存在的键返回错误，忽略即可。
        unsafe {
            let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(p.as_ptr()));
        }
    }

    fn reg_delete_value(subkey: &str, name: &str) {
        let path = wide(subkey);
        let mut key = HKEY::default();
        // SAFETY: path 为 NUL 结尾 UTF-16；仅在打开成功时使用/关闭句柄。
        unsafe {
            let rc = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(path.as_ptr()),
                Some(0),
                KEY_WRITE,
                &mut key,
            );
            if rc == ERROR_SUCCESS {
                let name_w = wide(name);
                let _ = RegDeleteValueW(key, PCWSTR(name_w.as_ptr()));
                let _ = RegCloseKey(key);
            }
        }
    }

    fn reg_key_exists(path: &str) -> bool {
        let p = wide(path);
        let mut key = HKEY::default();
        // SAFETY: 仅探测键是否存在，成功时立即关闭句柄。
        unsafe {
            let rc = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(p.as_ptr()),
                Some(0),
                KEY_READ,
                &mut key,
            );
            if rc == ERROR_SUCCESS {
                let _ = RegCloseKey(key);
                true
            } else {
                false
            }
        }
    }

    fn notify_shell() {
        // SAFETY: 通知资源管理器刷新文件关联（无指针参数）。
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    pub(super) fn register() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("无法定位程序路径：{e}"))?;
        let exe_str = exe.to_string_lossy().to_string();
        let icon = format!("\"{exe_str}\",0");
        let command = format!("\"{exe_str}\" \"%1\"");

        reg_set_tree(
            &format!(r"Software\Classes\{PROG_ID}"),
            &[("", "Ai00-X 图片"), ("FriendlyTypeName", "Ai00-X 图片")],
        )?;
        reg_set_tree(
            &format!(r"Software\Classes\{PROG_ID}\DefaultIcon"),
            &[("", icon.as_str())],
        )?;
        reg_set_tree(
            &format!(r"Software\Classes\{PROG_ID}\shell\open\command"),
            &[("", command.as_str())],
        )?;

        // 默认应用「能力」注册：Windows 设置 → 默认应用 中可见。
        let cap_key = reg_create(CAPABILITIES_REL)?;
        let mut cap_result = Ok(());
        // SAFETY: cap_key 有效；值在调用期间存活。
        unsafe {
            if let Err(err) = reg_set_str(cap_key, Some("ApplicationName"), APP_NAME) {
                cap_result = Err(err);
            } else if let Err(err) =
                reg_set_str(cap_key, Some("ApplicationDescription"), "Ai00-X 内置看图")
            {
                cap_result = Err(err);
            } else {
                for ext in IMAGE_EXTENSIONS {
                    let name = format!("FileAssociations\\.{ext}");
                    if let Err(err) = reg_set_str(cap_key, Some(&name), PROG_ID) {
                        cap_result = Err(err);
                        break;
                    }
                }
            }
            let _ = RegCloseKey(cap_key);
        }
        cap_result?;

        let ra_key = reg_create(r"Software\RegisteredApplications")?;
        // SAFETY: ra_key 有效。
        let ra_result = unsafe { reg_set_str(ra_key, Some(APP_NAME), CAPABILITIES_REL) };
        // SAFETY: ra_key 只关闭一次。
        unsafe {
            let _ = RegCloseKey(ra_key);
        }
        ra_result?;

        for ext in IMAGE_EXTENSIONS {
            let owp = reg_create(&format!(r"Software\Classes\.{ext}\OpenWithProgids"))?;
            // SAFETY: owp 有效；空字符串值表示该 ProgId 加入「打开方式」候选。
            let owp_result = unsafe { reg_set_str(owp, Some(PROG_ID), "") };
            // SAFETY: owp 只关闭一次。
            unsafe {
                let _ = RegCloseKey(owp);
            }
            owp_result?;

            let verb = format!(r"Software\Classes\SystemFileAssociations\.{ext}\shell\Ai00XView");
            reg_set_tree(
                &verb,
                &[("", "用 Ai00-X 查看图片"), ("Icon", icon.as_str())],
            )?;
            reg_set_tree(&format!(r"{verb}\command"), &[("", command.as_str())])?;
        }
        notify_shell();
        Ok(())
    }

    pub(super) fn unregister() -> Result<(), String> {
        for ext in IMAGE_EXTENSIONS {
            reg_delete_value(
                &format!(r"Software\Classes\.{ext}\OpenWithProgids"),
                PROG_ID,
            );
            reg_delete_tree(&format!(
                r"Software\Classes\SystemFileAssociations\.{ext}\shell\Ai00XView"
            ));
        }
        reg_delete_tree(&format!(r"Software\Classes\{PROG_ID}"));
        reg_delete_value(r"Software\RegisteredApplications", APP_NAME);
        reg_delete_tree(CAPABILITIES_REL);
        notify_shell();
        Ok(())
    }

    pub(super) fn is_registered() -> bool {
        reg_key_exists(&format!(r"Software\Classes\{PROG_ID}\shell\open\command"))
    }
}

#[cfg(windows)]
fn register_impl() -> Result<(), String> {
    win_reg::register()
}

#[cfg(not(windows))]
fn register_impl() -> Result<(), String> {
    Err("系统关联仅支持 Windows".into())
}

#[cfg(windows)]
fn unregister_impl() -> Result<(), String> {
    win_reg::unregister()
}

#[cfg(not(windows))]
fn unregister_impl() -> Result<(), String> {
    Err("系统关联仅支持 Windows".into())
}

#[cfg(windows)]
fn is_registered() -> bool {
    win_reg::is_registered()
}

#[cfg(not(windows))]
fn is_registered() -> bool {
    false
}
