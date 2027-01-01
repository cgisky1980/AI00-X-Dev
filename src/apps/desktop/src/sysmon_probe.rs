//! 系统管理器排查工具后端（M3）：端口连接、服务与启动项、文件占用。
//! 参考 Argus 的排查能力设计，独立实现；全部为标准权限可读能力（断开连接可能需要管理员权限）。

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SysmonConnection {
    /// tcp / udp / tcp6 / udp6
    pub protocol: String,
    pub local_address: String,
    pub local_port: u16,
    pub remote_address: Option<String>,
    pub remote_port: Option<u16>,
    pub state: Option<String>,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SysmonService {
    pub name: String,
    pub display_name: String,
    /// boot / system / auto / manual / disabled
    pub start_type: String,
    pub image_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SysmonStartupItem {
    pub name: String,
    pub command: String,
    pub location: String,
    /// registry / folder
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SysmonFileLock {
    pub pid: u32,
    pub app_name: String,
    pub app_type: String,
}

/// 列出当前 TCP/UDP 端口连接与所属 PID（IPv4 + IPv6）。
#[tauri::command]
pub async fn sysmon_connections() -> Result<Vec<SysmonConnection>, String> {
    tokio::task::spawn_blocking(connections_impl)
        .await
        .map_err(|error| format!("sysmon connections task failed: {error}"))?
}

/// 断开指定 IPv4 TCP 连接（需要权限；失败返回系统错误码说明）。
#[tauri::command]
pub async fn sysmon_close_connection(
    protocol: String,
    local_address: String,
    local_port: u16,
    remote_address: String,
    remote_port: u16,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        close_connection_impl(
            &protocol,
            &local_address,
            local_port,
            &remote_address,
            remote_port,
        )
    })
    .await
    .map_err(|error| format!("sysmon close connection task failed: {error}"))?
}

/// 读取服务注册表（启动类型 / 显示名 / 可执行路径；只读）。
#[tauri::command]
pub async fn sysmon_services() -> Result<Vec<SysmonService>, String> {
    tokio::task::spawn_blocking(services_impl)
        .await
        .map_err(|error| format!("sysmon services task failed: {error}"))?
}

/// 读取启动项（Run/RunOnce 注册表 + 启动文件夹；只读）。
#[tauri::command]
pub async fn sysmon_startup_items() -> Result<Vec<SysmonStartupItem>, String> {
    tokio::task::spawn_blocking(startup_items_impl)
        .await
        .map_err(|error| format!("sysmon startup task failed: {error}"))?
}

/// 查询占用指定文件/目录的进程（Windows Restart Manager，只读）。
#[tauri::command]
pub async fn sysmon_file_locks(path: String) -> Result<Vec<SysmonFileLock>, String> {
    tokio::task::spawn_blocking(move || file_locks_impl(&path))
        .await
        .map_err(|error| format!("sysmon file locks task failed: {error}"))?
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
pub(crate) mod win {
    use std::ffi::{c_void, OsStr};
    use std::net::{Ipv4Addr, Ipv6Addr};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{ERROR_SUCCESS, FILETIME};
    use windows::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, SetTcpEntry, MIB_TCP6TABLE_OWNER_PID,
        MIB_TCPROW_LH, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, MIB_UDP6TABLE_OWNER_PID,
        MIB_UDPROW_OWNER_PID, MIB_UDPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL, UDP_TABLE_OWNER_PID,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, RegQueryValueExW, HKEY,
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, REG_DWORD, REG_EXPAND_SZ, REG_SZ,
        REG_VALUE_TYPE,
    };

    use super::{SysmonConnection, SysmonFileLock, SysmonService, SysmonStartupItem};

    const AF_INET_U32: u32 = 2;
    const AF_INET6_U32: u32 = 23;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

    // ---- 连接 ----

    fn net_port(raw: u32) -> u16 {
        (((raw & 0xFF) << 8) | ((raw >> 8) & 0xFF)) as u16
    }

    fn raw_port(port: u16) -> u32 {
        (((port & 0xFF) as u32) << 8) | ((port >> 8) as u32)
    }

    fn tcp_state_name(state: u32) -> &'static str {
        match state {
            1 => "CLOSED",
            2 => "LISTEN",
            3 => "SYN_SENT",
            4 => "SYN_RCVD",
            5 => "ESTABLISHED",
            6 => "FIN_WAIT1",
            7 => "FIN_WAIT2",
            8 => "CLOSE_WAIT",
            9 => "CLOSING",
            10 => "LAST_ACK",
            11 => "TIME_WAIT",
            12 => "DELETE_TCB",
            _ => "UNKNOWN",
        }
    }

    unsafe fn query_table<F>(getter: F) -> Result<Vec<u8>, String>
    where
        F: Fn(Option<*mut c_void>, *mut u32) -> u32,
    {
        let mut size = 0u32;
        let first = getter(None, &mut size);
        if first != 0 && first != ERROR_INSUFFICIENT_BUFFER {
            return Err(format!("查询连接表失败（错误码 {first}）"));
        }
        if size == 0 {
            return Ok(Vec::new());
        }
        let mut buffer = vec![0u8; size as usize];
        let rc = getter(Some(buffer.as_mut_ptr() as *mut c_void), &mut size);
        if rc != 0 {
            return Err(format!("查询连接表失败（错误码 {rc}）"));
        }
        buffer.truncate(size as usize);
        Ok(buffer)
    }

    pub(super) fn connections() -> Result<Vec<SysmonConnection>, String> {
        let mut result = Vec::new();
        // SAFETY: 仅查询 TCP/UDP 所有者 PID 表并按返回长度解析行数据。
        unsafe {
            // TCP IPv4
            let tcp4 = query_table(|ptr, size| {
                GetExtendedTcpTable(ptr, size, false, AF_INET_U32, TCP_TABLE_OWNER_PID_ALL, 0)
            })?;
            if tcp4.len() >= 4 {
                let table = &*(tcp4.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
                let count = table.dwNumEntries as usize;
                let rows = std::slice::from_raw_parts(table.table.as_ptr(), count);
                for row in rows {
                    push_tcp4(&mut result, row);
                }
            }

            // TCP IPv6
            let tcp6 = query_table(|ptr, size| {
                GetExtendedTcpTable(ptr, size, false, AF_INET6_U32, TCP_TABLE_OWNER_PID_ALL, 0)
            })?;
            if tcp6.len() >= 4 {
                let table = &*(tcp6.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID);
                let count = table.dwNumEntries as usize;
                let rows = std::slice::from_raw_parts(table.table.as_ptr(), count);
                for row in rows {
                    let remote_zero =
                        row.ucRemoteAddr.iter().all(|&b| b == 0) && net_port(row.dwRemotePort) == 0;
                    result.push(SysmonConnection {
                        protocol: "tcp6".to_string(),
                        local_address: Ipv6Addr::from(row.ucLocalAddr).to_string(),
                        local_port: net_port(row.dwLocalPort),
                        remote_address: if remote_zero {
                            None
                        } else {
                            Some(Ipv6Addr::from(row.ucRemoteAddr).to_string())
                        },
                        remote_port: if remote_zero {
                            None
                        } else {
                            Some(net_port(row.dwRemotePort))
                        },
                        state: Some(tcp_state_name(row.dwState).to_string()),
                        pid: row.dwOwningPid,
                    });
                }
            }

            // UDP IPv4
            let udp4 = query_table(|ptr, size| {
                GetExtendedUdpTable(ptr, size, false, AF_INET_U32, UDP_TABLE_OWNER_PID, 0)
            })?;
            if udp4.len() >= 4 {
                let table = &*(udp4.as_ptr() as *const MIB_UDPTABLE_OWNER_PID);
                let count = table.dwNumEntries as usize;
                let rows = std::slice::from_raw_parts(table.table.as_ptr(), count);
                for row in rows {
                    push_udp4(&mut result, row);
                }
            }

            // UDP IPv6
            let udp6 = query_table(|ptr, size| {
                GetExtendedUdpTable(ptr, size, false, AF_INET6_U32, UDP_TABLE_OWNER_PID, 0)
            })?;
            if udp6.len() >= 4 {
                let table = &*(udp6.as_ptr() as *const MIB_UDP6TABLE_OWNER_PID);
                let count = table.dwNumEntries as usize;
                let rows = std::slice::from_raw_parts(table.table.as_ptr(), count);
                for row in rows {
                    result.push(SysmonConnection {
                        protocol: "udp6".to_string(),
                        local_address: Ipv6Addr::from(row.ucLocalAddr).to_string(),
                        local_port: net_port(row.dwLocalPort),
                        remote_address: None,
                        remote_port: None,
                        state: None,
                        pid: row.dwOwningPid,
                    });
                }
            }
        }
        Ok(result)
    }

    // 拆分辅助函数避免主函数过长
    fn push_tcp4(out: &mut Vec<SysmonConnection>, row: &MIB_TCPROW_OWNER_PID) {
        let remote_zero = row.dwRemoteAddr == 0 && net_port(row.dwRemotePort) == 0;
        out.push(SysmonConnection {
            protocol: "tcp".to_string(),
            local_address: Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()).to_string(),
            local_port: net_port(row.dwLocalPort),
            remote_address: if remote_zero {
                None
            } else {
                Some(Ipv4Addr::from(row.dwRemoteAddr.to_ne_bytes()).to_string())
            },
            remote_port: if remote_zero {
                None
            } else {
                Some(net_port(row.dwRemotePort))
            },
            state: Some(tcp_state_name(row.dwState).to_string()),
            pid: row.dwOwningPid,
        });
    }

    fn push_udp4(out: &mut Vec<SysmonConnection>, row: &MIB_UDPROW_OWNER_PID) {
        out.push(SysmonConnection {
            protocol: "udp".to_string(),
            local_address: Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()).to_string(),
            local_port: net_port(row.dwLocalPort),
            remote_address: None,
            remote_port: None,
            state: None,
            pid: row.dwOwningPid,
        });
    }

    pub(super) fn close_connection(
        protocol: &str,
        local_address: &str,
        local_port: u16,
        remote_address: &str,
        remote_port: u16,
    ) -> Result<(), String> {
        if protocol != "tcp" {
            return Err("目前仅支持断开 IPv4 TCP 连接".to_string());
        }
        let local: Ipv4Addr = local_address
            .parse()
            .map_err(|_| "本地地址格式无效".to_string())?;
        let remote: Ipv4Addr = remote_address
            .parse()
            .map_err(|_| "远端地址格式无效".to_string())?;
        let row = MIB_TCPROW_LH {
            Anonymous: windows::Win32::NetworkManagement::IpHelper::MIB_TCPROW_LH_0 {
                // 12 = MIB_TCP_STATE_DELETE_TCB
                dwState: 12,
            },
            dwLocalAddr: u32::from_ne_bytes(local.octets()),
            dwLocalPort: raw_port(local_port),
            dwRemoteAddr: u32::from_ne_bytes(remote.octets()),
            dwRemotePort: raw_port(remote_port),
        };
        // SAFETY: 仅提交单个 TCP 行断开请求。
        let rc = unsafe { SetTcpEntry(&row) };
        if rc == 0 {
            Ok(())
        } else {
            Err(format!(
                "断开连接失败（错误码 {rc}，通常需要以管理员身份运行）"
            ))
        }
    }

    // ---- 注册表辅助 ----

    fn wide(text: &str) -> Vec<u16> {
        OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    unsafe fn reg_open(root: HKEY, subkey: &str) -> Option<HKEY> {
        let path = wide(subkey);
        let mut key = HKEY::default();
        // SAFETY: 只读打开注册表键，返回值由调用方 RegCloseKey 关闭。
        let rc = RegOpenKeyExW(root, PCWSTR(path.as_ptr()), Some(0), KEY_READ, &mut key);
        if rc == ERROR_SUCCESS {
            Some(key)
        } else {
            None
        }
    }

    unsafe fn reg_enum_subkeys(key: HKEY) -> Vec<String> {
        let mut names = Vec::new();
        let mut index = 0u32;
        loop {
            let mut buffer = [0u16; 256];
            let mut len = buffer.len() as u32;
            // SAFETY: buffer 足够容纳键名，len 为可用单元数。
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

    unsafe fn reg_query_string(key: HKEY, name: Option<&str>) -> Option<String> {
        let (kind, data) = reg_query_raw(key, name)?;
        if kind == REG_SZ || kind == REG_EXPAND_SZ {
            Some(string_from_wide_bytes(&data))
        } else {
            None
        }
    }

    pub(crate) fn notification_icons() -> Vec<(String, String, Vec<u8>)> {
        use windows::Win32::System::Registry::REG_BINARY;
        let mut result = Vec::new();
        // SAFETY: 只读用户通知区缓存，子键与根键均在本次遍历内关闭。
        unsafe {
            let Some(root) = reg_open(HKEY_CURRENT_USER, r"Control Panel\NotifyIconSettings")
            else {
                return result;
            };
            for id in reg_enum_subkeys(root) {
                let Some(key) = reg_open(root, &id) else {
                    continue;
                };
                let tip = reg_query_string(key, Some("InitialTooltip")).unwrap_or_default();
                let path = reg_query_string(key, Some("ExecutablePath")).unwrap_or_default();
                let snapshot = reg_query_raw(key, Some("IconSnapshot"));
                let _ = RegCloseKey(key);
                if let Some((REG_BINARY, bytes)) = snapshot {
                    if bytes.len() <= 262144 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                        result.push((tip, path, bytes));
                    }
                }
            }
            let _ = RegCloseKey(root);
        }
        result
    }

    unsafe fn reg_query_dword(key: HKEY, name: &str) -> Option<u32> {
        let (kind, data) = reg_query_raw(key, Some(name))?;
        if kind == REG_DWORD && data.len() >= 4 {
            Some(u32::from_le_bytes([data[0], data[1], data[2], data[3]]))
        } else {
            None
        }
    }

    unsafe fn reg_enum_values(key: HKEY) -> Vec<(String, String)> {
        let mut items = Vec::new();
        let mut index = 0u32;
        loop {
            let mut name_buffer = [0u16; 256];
            let mut name_len = name_buffer.len() as u32;
            // SAFETY: 枚举注册表值名，缓冲区足够容纳。
            let rc = RegEnumValueW(
                key,
                index,
                Some(windows::core::PWSTR(name_buffer.as_mut_ptr())),
                &mut name_len,
                None,
                None,
                None,
                None,
            );
            if rc != ERROR_SUCCESS {
                break;
            }
            let value_name = String::from_utf16_lossy(&name_buffer[..name_len as usize]);
            if let Some(value) = reg_query_string(key, Some(&value_name)) {
                items.push((value_name, value));
            }
            index += 1;
        }
        items
    }

    pub(super) fn services() -> Result<Vec<SysmonService>, String> {
        // SAFETY: 只读枚举服务注册表项。
        unsafe {
            let root = reg_open(HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Services")
                .ok_or_else(|| "无法打开服务注册表键".to_string())?;
            let mut services = Vec::new();
            for name in reg_enum_subkeys(root) {
                let Some(sub) = reg_open(root, &name) else {
                    continue;
                };
                let display_name = reg_query_string(sub, None).unwrap_or_else(|| name.clone());
                let start = reg_query_dword(sub, "Start").unwrap_or(4);
                let start_type = match start {
                    0 => "boot",
                    1 => "system",
                    2 => "auto",
                    3 => "manual",
                    _ => "disabled",
                };
                let image_path = reg_query_string(sub, Some("ImagePath"));
                let _ = RegCloseKey(sub);
                services.push(SysmonService {
                    name,
                    display_name,
                    start_type: start_type.to_string(),
                    image_path,
                });
            }
            let _ = RegCloseKey(root);
            services.sort_by(|a, b| {
                a.display_name
                    .to_lowercase()
                    .cmp(&b.display_name.to_lowercase())
            });
            Ok(services)
        }
    }

    const STARTUP_REG_LOCATIONS: &[(HKEY, &str, &str)] = &[
        (
            HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            "当前用户 · Run",
        ),
        (
            HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\RunOnce",
            "当前用户 · RunOnce",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            "所有用户 · Run",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Microsoft\Windows\CurrentVersion\RunOnce",
            "所有用户 · RunOnce",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run",
            "所有用户 · Run（32 位）",
        ),
    ];

    pub(super) fn startup_items() -> Result<Vec<SysmonStartupItem>, String> {
        let mut items = Vec::new();
        // SAFETY: 只读枚举启动项注册表与启动文件夹。
        unsafe {
            for (hive, subkey, location) in STARTUP_REG_LOCATIONS {
                if let Some(key) = reg_open(*hive, subkey) {
                    for (name, command) in reg_enum_values(key) {
                        items.push(SysmonStartupItem {
                            name,
                            command,
                            location: (*location).to_string(),
                            kind: "registry".to_string(),
                        });
                    }
                    let _ = RegCloseKey(key);
                }
            }
        }
        let folders = [
            (
                std::env::var_os("APPDATA").map(|dir| {
                    Path::new(&dir).join(r"Microsoft\Windows\Start Menu\Programs\Startup")
                }),
                "当前用户 · 启动文件夹",
            ),
            (
                std::env::var_os("ProgramData").map(|dir| {
                    Path::new(&dir).join(r"Microsoft\Windows\Start Menu\Programs\Startup")
                }),
                "所有用户 · 启动文件夹",
            ),
        ];
        for (folder, location) in folders {
            let Some(folder) = folder else {
                continue;
            };
            let Ok(entries) = std::fs::read_dir(&folder) else {
                continue;
            };
            for entry in entries.flatten() {
                let file_name = entry.file_name().to_string_lossy().to_string();
                if file_name.eq_ignore_ascii_case("desktop.ini") {
                    continue;
                }
                items.push(SysmonStartupItem {
                    name: file_name,
                    command: entry.path().to_string_lossy().to_string(),
                    location: (*location).to_string(),
                    kind: "folder".to_string(),
                });
            }
        }
        Ok(items)
    }

    // ---- 文件占用（Restart Manager） ----

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct RmUniqueProcess {
        dw_process_id: u32,
        process_start_time: FILETIME,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct RmProcessInfo {
        process: RmUniqueProcess,
        app_name: [u16; 256],
        service_short_name: [u16; 64],
        application_type: i32,
        app_status: u32,
        ts_session_id: u32,
        restartable: i32,
    }

    impl Default for RmProcessInfo {
        fn default() -> Self {
            // SAFETY: 全零是 Restart Manager 结构的合法初始值。
            unsafe { std::mem::zeroed() }
        }
    }

    #[link(name = "rstrtmgr")]
    extern "system" {
        #[link_name = "RmStartSession"]
        fn rm_start_session(session: *mut u32, flags: u32, key: *mut u16) -> u32;
        #[link_name = "RmEndSession"]
        fn rm_end_session(session: u32) -> u32;
        #[link_name = "RmRegisterResources"]
        fn rm_register_resources(
            session: u32,
            files: u32,
            file_names: *const *const u16,
            applications: u32,
            app_names: *const *const u16,
            services: u32,
            service_names: *const *const u16,
        ) -> u32;
        #[link_name = "RmGetList"]
        fn rm_get_list(
            session: u32,
            needed: *mut u32,
            count: *mut u32,
            info: *mut RmProcessInfo,
            reboot_reasons: *mut u32,
        ) -> u32;
    }

    const ERROR_MORE_DATA: u32 = 234;

    fn app_type_name(app_type: i32) -> &'static str {
        match app_type {
            0 => "unknown",
            1 => "main_window",
            2 => "other_window",
            3 => "service",
            4 => "explorer",
            5 => "console",
            1000 => "critical",
            _ => "unknown",
        }
    }

    pub(super) fn file_locks(path: &str) -> Result<Vec<SysmonFileLock>, String> {
        let path_buf = Path::new(path);
        if !path_buf.exists() {
            return Err("路径不存在".to_string());
        }
        let canonical = std::fs::canonicalize(path_buf).unwrap_or_else(|_| path_buf.to_path_buf());
        let mut session = 0u32;
        let mut key = [0u16; 33];
        // SAFETY: Restart Manager 会话与资源注册；结束时保证 RmEndSession。
        unsafe {
            let rc = rm_start_session(&mut session, 0, key.as_mut_ptr());
            if rc != 0 {
                return Err(format!("Restart Manager 启动失败（错误码 {rc}）"));
            }
            let wide_path: Vec<u16> = OsStr::new(&canonical)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let files = [wide_path.as_ptr()];
            let rc = rm_register_resources(
                session,
                1,
                files.as_ptr(),
                0,
                std::ptr::null(),
                0,
                std::ptr::null(),
            );
            if rc != 0 {
                let _ = rm_end_session(session);
                return Err(format!("登记待查询路径失败（错误码 {rc}）"));
            }
            let mut needed = 0u32;
            let mut count = 0u32;
            let mut reasons = 0u32;
            let mut rc = rm_get_list(
                session,
                &mut needed,
                &mut count,
                std::ptr::null_mut(),
                &mut reasons,
            );
            if rc == ERROR_MORE_DATA {
                count = needed;
            } else if rc != 0 {
                let _ = rm_end_session(session);
                return Err(format!("查询占用进程失败（错误码 {rc}）"));
            }
            if count == 0 {
                let _ = rm_end_session(session);
                return Ok(Vec::new());
            }
            let mut infos = vec![RmProcessInfo::default(); count as usize];
            rc = rm_get_list(
                session,
                &mut needed,
                &mut count,
                infos.as_mut_ptr(),
                &mut reasons,
            );
            if rc == ERROR_MORE_DATA {
                count = needed;
                infos = vec![RmProcessInfo::default(); count as usize];
                rc = rm_get_list(
                    session,
                    &mut needed,
                    &mut count,
                    infos.as_mut_ptr(),
                    &mut reasons,
                );
            }
            let _ = rm_end_session(session);
            if rc != 0 {
                return Err(format!("查询占用进程失败（错误码 {rc}）"));
            }
            let result = infos
                .iter()
                .take(count as usize)
                .map(|info| {
                    let end = info
                        .app_name
                        .iter()
                        .position(|&unit| unit == 0)
                        .unwrap_or(info.app_name.len());
                    SysmonFileLock {
                        pid: info.process.dw_process_id,
                        app_name: String::from_utf16_lossy(&info.app_name[..end]),
                        app_type: app_type_name(info.application_type).to_string(),
                    }
                })
                .collect();
            Ok(result)
        }
    }
}

// ---------------------------------------------------------------------------
// Command glue
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
use win::{
    close_connection as win_close_connection, connections as win_connections,
    file_locks as win_file_locks, services as win_services, startup_items as win_startup_items,
};

#[cfg(target_os = "windows")]
fn connections_impl() -> Result<Vec<SysmonConnection>, String> {
    win_connections()
}

#[cfg(target_os = "windows")]
fn close_connection_impl(
    protocol: &str,
    local_address: &str,
    local_port: u16,
    remote_address: &str,
    remote_port: u16,
) -> Result<(), String> {
    win_close_connection(
        protocol,
        local_address,
        local_port,
        remote_address,
        remote_port,
    )
}

#[cfg(target_os = "windows")]
fn services_impl() -> Result<Vec<SysmonService>, String> {
    win_services()
}

#[cfg(target_os = "windows")]
fn startup_items_impl() -> Result<Vec<SysmonStartupItem>, String> {
    win_startup_items()
}

#[cfg(target_os = "windows")]
fn file_locks_impl(path: &str) -> Result<Vec<SysmonFileLock>, String> {
    win_file_locks(path)
}

#[cfg(not(target_os = "windows"))]
fn connections_impl() -> Result<Vec<SysmonConnection>, String> {
    Ok(Vec::new())
}

#[cfg(not(target_os = "windows"))]
fn close_connection_impl(
    _protocol: &str,
    _local_address: &str,
    _local_port: u16,
    _remote_address: &str,
    _remote_port: u16,
) -> Result<(), String> {
    Err("仅 Windows 支持".to_string())
}

#[cfg(not(target_os = "windows"))]
fn services_impl() -> Result<Vec<SysmonService>, String> {
    Ok(Vec::new())
}

#[cfg(not(target_os = "windows"))]
fn startup_items_impl() -> Result<Vec<SysmonStartupItem>, String> {
    Ok(Vec::new())
}

#[cfg(not(target_os = "windows"))]
fn file_locks_impl(_path: &str) -> Result<Vec<SysmonFileLock>, String> {
    Err("仅 Windows 支持".to_string())
}
