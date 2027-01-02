//! Windows 已安装软件枚举：读取 Uninstall 注册表键（HKLM 64/32、HKCU 64/32）。
//!
//! 枚举与过滤规则参考 BCUninstaller 的注册表扫描思路（只参考，不复制代码）：
//! 跳过 `SystemComponent=1`、带 `ParentKeyName`、`ReleaseType` 为更新/补丁的条目。

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows::core::PCWSTR;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteTreeW, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, REG_DWORD, REG_EXPAND_SZ, REG_SZ,
    REG_VALUE_TYPE,
};

/// 一条注册表卸载项（原始字段）。
#[derive(Debug, Clone)]
pub(crate) struct RegistryApp {
    pub key_name: String,
    pub scope: &'static str,
    pub arch: &'static str,
    pub name: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub install_date: Option<String>,
    pub size_bytes: Option<u64>,
    pub uninstall_string: Option<String>,
    pub quiet_uninstall_string: Option<String>,
    pub display_icon: Option<String>,
    pub install_location: Option<String>,
}

const UNINSTALL_PATH: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
const UNINSTALL_PATH_WOW: &str = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall";

fn roots() -> [(HKEY, &'static str, &'static str, &'static str); 4] {
    [
        (HKEY_LOCAL_MACHINE, UNINSTALL_PATH, "machine", "x64"),
        (HKEY_LOCAL_MACHINE, UNINSTALL_PATH_WOW, "machine", "x86"),
        (HKEY_CURRENT_USER, UNINSTALL_PATH, "user", "x64"),
        (HKEY_CURRENT_USER, UNINSTALL_PATH_WOW, "user", "x86"),
    ]
}

fn wide(text: &str) -> Vec<u16> {
    OsStr::new(text)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// SAFETY: 调用方保证 `root` 是有效根键；返回句柄由调用方 `RegCloseKey` 关闭。
unsafe fn reg_open(root: HKEY, subkey: &str) -> Option<HKEY> {
    let path = wide(subkey);
    let mut key = HKEY::default();
    let rc = RegOpenKeyExW(root, PCWSTR(path.as_ptr()), Some(0), KEY_READ, &mut key);
    if rc == ERROR_SUCCESS {
        Some(key)
    } else {
        None
    }
}

/// SAFETY: `key` 必须是已打开的注册表键句柄。
unsafe fn reg_enum_subkeys(key: HKEY) -> Vec<String> {
    let mut names = Vec::new();
    let mut index = 0u32;
    loop {
        let mut buffer = [0u16; 256];
        let mut len = buffer.len() as u32;
        let rc = RegEnumKeyExW(
            key,
            index,
            Some(windows::core::PWSTR(buffer.as_mut_ptr())),
            &mut len,
            None,
            None,
            None,
            None,
        );
        if rc != ERROR_SUCCESS {
            break;
        }
        names.push(String::from_utf16_lossy(&buffer[..len as usize]));
        index += 1;
    }
    names
}

/// SAFETY: `key` 必须是已打开的注册表键句柄。
unsafe fn reg_query_raw(key: HKEY, name: Option<&str>) -> Option<(REG_VALUE_TYPE, Vec<u8>)> {
    let name_wide = name.map(wide);
    let name_ptr = name_wide
        .as_ref()
        .map(|value| PCWSTR(value.as_ptr()))
        .unwrap_or(PCWSTR::null());
    let mut kind = REG_VALUE_TYPE::default();
    let mut size = 0u32;
    let rc = RegQueryValueExW(key, name_ptr, None, Some(&mut kind), None, Some(&mut size));
    if rc != ERROR_SUCCESS || size == 0 {
        return None;
    }
    let mut data = vec![0u8; size as usize];
    let rc = RegQueryValueExW(
        key,
        name_ptr,
        None,
        Some(&mut kind),
        Some(data.as_mut_ptr()),
        Some(&mut size),
    );
    if rc != ERROR_SUCCESS {
        return None;
    }
    data.truncate(size as usize);
    Some((kind, data))
}

fn string_from_wide_bytes(data: &[u8]) -> String {
    let units: Vec<u16> = data
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end])
}

/// SAFETY: `key` 必须是已打开的注册表键句柄。
unsafe fn reg_query_string(key: HKEY, name: &str) -> Option<String> {
    let (kind, data) = reg_query_raw(key, Some(name))?;
    if kind == REG_SZ || kind == REG_EXPAND_SZ {
        let raw = string_from_wide_bytes(&data);
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    } else {
        None
    }
}

/// SAFETY: `key` 必须是已打开的注册表键句柄。
unsafe fn reg_query_dword(key: HKEY, name: &str) -> Option<u32> {
    let (kind, data) = reg_query_raw(key, Some(name))?;
    if kind == REG_DWORD && data.len() >= 4 {
        Some(u32::from_le_bytes([data[0], data[1], data[2], data[3]]))
    } else {
        None
    }
}

/// 解析 `InstallDate`（`YYYYMMDD` 或 `YYYYMM`）为 `YYYY-MM-DD` / `YYYY-MM`。
pub(crate) fn format_install_date(raw: &str) -> Option<String> {
    let digits: String = raw.trim().chars().filter(|c| c.is_ascii_digit()).collect();
    match digits.len() {
        8 => Some(format!(
            "{}-{}-{}",
            &digits[0..4],
            &digits[4..6],
            &digits[6..8]
        )),
        6 => Some(format!("{}-{}", &digits[0..4], &digits[4..6])),
        _ => None,
    }
}

/// 解析 `DisplayIcon`，返回图标文件路径（可能是 exe/dll/ico/png）。
///
/// 例：`C:\App\app.exe,0` → `C:\App\app.exe`；`"C:\App\icon.ico"` → `C:\App\icon.ico`；
/// `@C:\App\res.dll,-101` → `C:\App\res.dll`。
pub(crate) fn extract_icon_file_path(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let (path, had_quotes) = if let Some(rest) = raw.strip_prefix('"') {
        let inner = rest.split('"').next().unwrap_or("");
        (inner.to_string(), true)
    } else {
        (raw.to_string(), false)
    };
    let path = path.strip_prefix('@').unwrap_or(&path).to_string();
    if had_quotes {
        return if path.is_empty() { None } else { Some(path) };
    }
    match path.rsplit_once(',') {
        Some((head, tail)) if is_resource_suffix(tail) => {
            let head = head.trim();
            if head.is_empty() {
                None
            } else {
                Some(head.to_string())
            }
        }
        _ => Some(path),
    }
}

fn is_resource_suffix(tail: &str) -> bool {
    let trimmed = tail.trim();
    let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
    !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())
}

/// 展开 `%VAR%` 环境变量（`DisplayIcon` 里常见 `%ProgramFiles%` 等）。
pub(crate) fn expand_env_vars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        if let Some(end) = after.find('%') {
            let name = &after[..end];
            if !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '(' || c == ')')
            {
                if let Some(value) = std::env::var_os(name) {
                    out.push_str(&value.to_string_lossy());
                    rest = &after[end + 1..];
                    continue;
                }
            }
            out.push('%');
            rest = after;
        } else {
            out.push('%');
            out.push_str(after);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

/// 解析 `DisplayIcon` 为实际存在的图标文件路径。
pub(crate) fn resolve_icon_path(display_icon: Option<&str>) -> Option<String> {
    let raw = display_icon?.trim();
    let path = extract_icon_file_path(raw)?;
    let expanded = expand_env_vars(&path);
    let trimmed = expanded.trim().trim_matches('"').to_string();
    if trimmed.is_empty() {
        return None;
    }
    if Path::new(&trimmed).is_file() {
        Some(trimmed)
    } else {
        None
    }
}

/// SAFETY: `key` 必须是已打开的注册表键句柄。
unsafe fn read_app(
    key: HKEY,
    key_name: &str,
    scope: &'static str,
    arch: &'static str,
) -> Option<RegistryApp> {
    let name = reg_query_string(key, "DisplayName")?;
    if reg_query_dword(key, "SystemComponent") == Some(1) {
        return None;
    }
    if reg_query_string(key, "ParentKeyName").is_some() {
        return None;
    }
    if let Some(release_type) = reg_query_string(key, "ReleaseType") {
        let lower = release_type.to_ascii_lowercase();
        if lower.contains("update") || lower.contains("hotfix") || lower.contains("security") {
            return None;
        }
    }
    let name_lower = name.to_ascii_lowercase();
    if name_lower.starts_with("update for") || name_lower.contains("security update") {
        return None;
    }

    let uninstall_string = reg_query_string(key, "UninstallString");
    let quiet_uninstall_string = reg_query_string(key, "QuietUninstallString");
    let display_icon = reg_query_string(key, "DisplayIcon");
    let install_location = reg_query_string(key, "InstallLocation");
    // 既没有卸载命令、也没有安装位置的条目没有管理价值（多为残留/占位键）。
    if uninstall_string.is_none() && quiet_uninstall_string.is_none() && install_location.is_none()
    {
        return None;
    }

    let install_date =
        reg_query_string(key, "InstallDate").and_then(|raw| format_install_date(&raw));
    let size_bytes = reg_query_dword(key, "EstimatedSize")
        .filter(|kb| *kb > 0)
        .map(|kb| u64::from(kb) * 1024);

    Some(RegistryApp {
        key_name: key_name.to_string(),
        scope,
        arch,
        name,
        publisher: reg_query_string(key, "Publisher"),
        version: reg_query_string(key, "DisplayVersion"),
        install_date,
        size_bytes,
        uninstall_string,
        quiet_uninstall_string,
        display_icon,
        install_location,
    })
}

/// 枚举全部注册表卸载项（过滤系统组件与更新补丁）。
pub(crate) fn enumerate() -> Vec<RegistryApp> {
    let mut apps = Vec::new();
    // SAFETY: 只读遍历注册表；每个打开的句柄都在作用域内关闭。
    unsafe {
        for (root, path, scope, arch) in roots() {
            let Some(root_key) = reg_open(root, path) else {
                continue;
            };
            for subkey in reg_enum_subkeys(root_key) {
                let Some(key) = reg_open(root_key, &subkey) else {
                    continue;
                };
                if let Some(app) = read_app(key, &subkey, scope, arch) {
                    apps.push(app);
                }
                let _ = RegCloseKey(key);
            }
            let _ = RegCloseKey(root_key);
        }
    }
    apps
}

/// 返回 reg.exe 风格的完整注册表路径（如 `HKCU\SOFTWARE\...\Uninstall\<key>`）。
pub(crate) fn full_key_path(scope: &str, arch: &str, key_name: &str) -> Option<String> {
    let (hive, base) = match (scope, arch) {
        ("machine", "x64") => ("HKLM", UNINSTALL_PATH),
        ("machine", "x86") => ("HKLM", UNINSTALL_PATH_WOW),
        ("user", "x64") => ("HKCU", UNINSTALL_PATH),
        ("user", "x86") => ("HKCU", UNINSTALL_PATH_WOW),
        _ => return None,
    };
    Some(format!("{hive}\\{base}\\{key_name}"))
}

/// 删除当前用户（HKCU）下的卸载注册表项（含子键）。
/// 机器级（HKLM）需要管理员权限，由调用方走 `runas` 提权（`reg.exe delete`）。
pub(crate) fn delete_user_entry(scope: &str, arch: &str, key_name: &str) -> Result<(), String> {
    if scope != "user" {
        return Err("机器级注册表项需要管理员权限，请走提权清理".to_string());
    }
    let base = match arch {
        "x64" => UNINSTALL_PATH,
        "x86" => UNINSTALL_PATH_WOW,
        other => return Err(format!("不支持的注册表架构：{other}")),
    };
    let full = format!("{base}\\{key_name}");
    let wide_full = wide(&full);
    // SAFETY: 仅删除 HKCU Uninstall 下指定子键树；路径缓冲区在调用期间有效。
    let rc = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(wide_full.as_ptr())) };
    if rc == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!("删除注册表项失败（错误码 {}）", rc.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_install_dates() {
        assert_eq!(
            format_install_date("20260102"),
            Some("2026-01-02".to_string())
        );
        assert_eq!(format_install_date("202601"), Some("2026-01".to_string()));
        assert_eq!(format_install_date(""), None);
        assert_eq!(format_install_date("2026"), None);
    }

    #[test]
    fn parses_display_icon_variants() {
        assert_eq!(
            extract_icon_file_path(r"C:\App\app.exe,0"),
            Some(r"C:\App\app.exe".to_string())
        );
        assert_eq!(
            extract_icon_file_path(r#""C:\App\icon.ico""#),
            Some(r"C:\App\icon.ico".to_string())
        );
        assert_eq!(
            extract_icon_file_path(r"@C:\App\res.dll,-101"),
            Some(r"C:\App\res.dll".to_string())
        );
        assert_eq!(extract_icon_file_path("   "), None);
    }

    #[test]
    fn enumerates_installed_apps_on_this_machine() {
        let apps = enumerate();
        assert!(
            !apps.is_empty(),
            "expected at least one installed app in the Uninstall registry keys"
        );
        assert!(apps.iter().all(|app| !app.name.trim().is_empty()));
    }

    #[test]
    fn expands_percent_env_vars() {
        let expanded = expand_env_vars(r"%SystemRoot%\System32\shell32.dll");
        assert!(!expanded.contains("%SystemRoot%"));
        assert!(expanded
            .to_ascii_lowercase()
            .ends_with(r"\system32\shell32.dll"));
    }
}
