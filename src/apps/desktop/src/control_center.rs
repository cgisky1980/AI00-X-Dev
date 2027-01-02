//! 控制中心后端（Windows 专属能力；非 Windows 返回空/错误 stub）。
//!
//! - Wi-Fi：`wlanapi` 当前连接（SSID / 信号）+ 可用网络列表（只读；连接动作由前端
//!   打开系统 Wi-Fi 设置页兜底）。
//! - 音量：CoreAudio `IAudioEndpointVolume` 主音量与静音。
//! - 亮度：DDC/CI（`dxva2` HighLevelMonitorConfigurationAPI）主显示器亮度 0–100。
//! - 夜间护眼：`SetDeviceGammaRamp` 暖色伽马（关闭时恢复线性 ramp），状态记在 pref。

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};

const NIGHT_LIGHT_PREF_KEY: &str = "desktop.controlcenter.nightLight";

static NIGHT_LIGHT_ON: AtomicBool = AtomicBool::new(false);
static NIGHT_LIGHT_BOOTSTRAPPED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal: u32,
    pub connected: bool,
    pub secured: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlCenterSnapshot {
    pub wifi_supported: bool,
    pub wifi_connected: Option<bool>,
    pub wifi_ssid: Option<String>,
    pub wifi_signal: Option<u32>,
    pub wifi_networks: Vec<WifiNetwork>,
    pub volume: Option<f32>,
    pub muted: Option<bool>,
    pub brightness: Option<u32>,
    pub brightness_supported: bool,
    pub night_light: bool,
}

/// 控制中心状态快照（Wi-Fi / 音量 / 亮度 / 夜间护眼）。
#[tauri::command]
pub async fn control_center_snapshot() -> Result<ControlCenterSnapshot, String> {
    let saved_night_light = crate::kv_store::pref_get_value(NIGHT_LIGHT_PREF_KEY)
        .await
        .map(|value| value == "1")
        .unwrap_or(false);
    // 启动后首次快照时把持久化的夜间护眼状态重新贴到伽马 ramp 上
    if !NIGHT_LIGHT_BOOTSTRAPPED.swap(true, Ordering::SeqCst) && saved_night_light {
        let _ = apply_night_light(true);
    }
    let night_light = NIGHT_LIGHT_ON.load(Ordering::SeqCst) || saved_night_light;
    let wifi = wifi_snapshot();
    let (volume, muted) = audio_volume_state();
    let (brightness, brightness_supported) = monitor_brightness_state();
    Ok(ControlCenterSnapshot {
        wifi_supported: wifi.supported,
        wifi_connected: wifi.connected,
        wifi_ssid: wifi.ssid,
        wifi_signal: wifi.signal,
        wifi_networks: wifi.networks,
        volume,
        muted,
        brightness,
        brightness_supported,
        night_light,
    })
}

#[tauri::command]
pub fn control_center_set_volume(level: f32) -> Result<(), String> {
    set_audio_volume(level.clamp(0.0, 1.0), None)
}

#[tauri::command]
pub fn control_center_set_mute(muted: bool) -> Result<(), String> {
    set_audio_volume(0.0, Some(muted))
}

#[tauri::command]
pub async fn control_center_mixer(
    window: tauri::WebviewWindow,
    output: Option<String>,
    change: Option<(u32, f32)>,
) -> Result<serde_json::Value, String> {
    if window.label() != "overlay" {
        return Err("仅限控制中心".into());
    }
    #[cfg(windows)]
    return tokio::task::spawn_blocking(move || mixer::run(output, change))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Err(format!("当前平台不支持混音器 {output:?} {change:?}"))
}

#[cfg(windows)]
mod mixer {
    use cpal::traits::{DeviceTrait, HostTrait};
    use windows::core::{Interface, GUID, HRESULT, PCWSTR};
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;

    // Windows PolicyConfig ABI。只调用默认端点方法，不修改通信设备和驱动设置。
    #[repr(C)]
    struct PolicyVtable {
        unknown: windows::core::IUnknown_Vtbl,
        format_period_and_properties: [usize; 10],
        set_default: unsafe extern "system" fn(*mut std::ffi::c_void, PCWSTR, i32) -> HRESULT,
    }

    fn select_output(id: &str) -> windows::core::Result<()> {
        use windows::core::IUnknown;
        let class = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
        let iid = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
        let wide = windows::core::HSTRING::from(id);
        // QueryInterface 返回持有引用的 PolicyConfig，由 IUnknown 析构释放。
        unsafe {
            let factory: IUnknown = CoCreateInstance(&class, None, CLSCTX_ALL)?;
            let mut raw = std::ptr::null_mut();
            factory.query(&iid, &mut raw).ok()?;
            let policy = IUnknown::from_raw(raw);
            let table = &**(policy.as_raw() as *const *const PolicyVtable);
            for role in [eConsole, eMultimedia] {
                (table.set_default)(policy.as_raw(), PCWSTR(wide.as_ptr()), role.0).ok()?;
            }
        }
        Ok(())
    }

    pub fn run(
        output: Option<String>,
        change: Option<(u32, f32)>,
    ) -> Result<serde_json::Value, String> {
        let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
        let result = snapshot(output, change);
        if initialized {
            unsafe { CoUninitialize() };
        }
        result
    }

    fn snapshot(
        output: Option<String>,
        change: Option<(u32, f32)>,
    ) -> Result<serde_json::Value, String> {
        let host = cpal::default_host();
        let outputs: Vec<_> = host
            .output_devices()
            .map_err(|e| e.to_string())?
            .filter_map(|d| Some((d.id().ok()?.1, d.description().ok()?.name().to_owned())))
            .collect();
        if let Some(id) = output {
            if !outputs.iter().any(|(key, _)| *key == id) {
                return Err("播放设备已断开".into());
            }
            select_output(&id).map_err(|e| format!("切换输出失败：{e}"))?;
        }
        let active = host
            .default_output_device()
            .and_then(|d| d.id().ok())
            .map(|id| id.1);
        let apps = match sessions(change) {
            Ok(apps) => apps,
            Err(_) if change.is_none() => Default::default(),
            Err(e) => return Err(e.to_string()),
        };
        Ok(serde_json::json!({ "outputs": outputs, "active": active, "apps": apps }))
    }

    fn sessions(
        change: Option<(u32, f32)>,
    ) -> windows::core::Result<std::collections::BTreeMap<u32, (String, f32)>> {
        let mut apps = std::collections::BTreeMap::new();
        // 每次重取当前设备的会话，不跨线程持有 COM 指针。
        unsafe {
            let devices: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
            let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
            let list = manager.GetSessionEnumerator()?;
            for i in 0..list.GetCount()? {
                let Ok(session) = list.GetSession(i) else {
                    continue;
                };
                if session.GetState().ok() == Some(AudioSessionStateExpired) {
                    continue;
                }
                let Ok(control) = session.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(pid) = control.GetProcessId() else {
                    continue;
                };
                let Ok(volume) = session.cast::<ISimpleAudioVolume>() else {
                    continue;
                };
                if let Some((_, level)) = change.filter(|(target, _)| *target == pid) {
                    volume.SetMasterVolume(level.clamp(0.0, 1.0), std::ptr::null())?;
                    if level > 0.0 {
                        volume.SetMute(false, std::ptr::null())?;
                    }
                }
                let Ok(level) = volume.GetMasterVolume() else {
                    continue;
                };
                let name = crate::dock::process_path(pid)
                    .and_then(|p| {
                        std::path::Path::new(&p)
                            .file_stem()
                            .map(|s| s.to_string_lossy().into_owned())
                    })
                    .unwrap_or_else(|| {
                        if pid == 0 {
                            "系统声音".into()
                        } else {
                            format!("应用 {pid}")
                        }
                    });
                apps.insert(
                    pid,
                    (
                        name,
                        if volume.GetMute()?.as_bool() {
                            0.0
                        } else {
                            level
                        },
                    ),
                );
            }
        }
        Ok(apps)
    }
}

#[tauri::command]
pub fn control_center_set_brightness(level: u32) -> Result<(), String> {
    set_monitor_brightness(level.clamp(0, 100))
}

#[tauri::command]
pub async fn control_center_set_night_light(enabled: bool) -> Result<(), String> {
    apply_night_light(enabled)?;
    crate::kv_store::pref_set_value(NIGHT_LIGHT_PREF_KEY, if enabled { "1" } else { "0" }).await?;
    Ok(())
}

// ============ Windows 实现 ============

struct WifiSnapshot {
    supported: bool,
    connected: Option<bool>,
    ssid: Option<String>,
    signal: Option<u32>,
    networks: Vec<WifiNetwork>,
}

#[cfg(target_os = "windows")]
fn wifi_snapshot() -> WifiSnapshot {
    use windows::Win32::NetworkManagement::WiFi::{
        wlan_intf_opcode_current_connection, WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory,
        WlanGetAvailableNetworkList, WlanOpenHandle, WlanQueryInterface,
        WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST,
    };
    unsafe {
        let mut negotiated = 0u32;
        let mut handle = windows::Win32::Foundation::HANDLE::default();
        if WlanOpenHandle(2, None, &mut negotiated, &mut handle) != 0 {
            return WifiSnapshot {
                supported: false,
                connected: None,
                ssid: None,
                signal: None,
                networks: Vec::new(),
            };
        }
        let mut result = WifiSnapshot {
            supported: true,
            connected: None,
            ssid: None,
            signal: None,
            networks: Vec::new(),
        };
        let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
        if WlanEnumInterfaces(handle, None, &mut list_ptr) == 0 && !list_ptr.is_null() {
            let list = &*list_ptr;
            let count = list.dwNumberOfItems as usize;
            let interfaces = std::slice::from_raw_parts(list.InterfaceInfo.as_ptr(), count);
            if let Some(first) = interfaces.first() {
                let guid = first.InterfaceGuid;
                let mut data_size = 0u32;
                let mut data: *mut std::ffi::c_void = std::ptr::null_mut();
                if WlanQueryInterface(
                    handle,
                    &guid,
                    wlan_intf_opcode_current_connection,
                    None,
                    &mut data_size,
                    &mut data,
                    None,
                ) == 0
                    && !data.is_null()
                    && (data_size as usize) >= std::mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>()
                {
                    let attributes = &*(data as *const WLAN_CONNECTION_ATTRIBUTES);
                    let assoc = attributes.wlanAssociationAttributes;
                    let len = (assoc.dot11Ssid.uSSIDLength as usize).min(32);
                    let ssid = String::from_utf8_lossy(&assoc.dot11Ssid.ucSSID[..len]).to_string();
                    if !ssid.is_empty() {
                        result.ssid = Some(ssid);
                        result.signal = Some(assoc.wlanSignalQuality.min(100));
                        result.connected = Some(true);
                    } else {
                        result.connected = Some(false);
                    }
                    WlanFreeMemory(data as *const std::ffi::c_void);
                } else {
                    result.connected = Some(false);
                }

                let mut networks_ptr: *mut windows::Win32::NetworkManagement::WiFi::WLAN_AVAILABLE_NETWORK_LIST =
                    std::ptr::null_mut();
                let network_status =
                    WlanGetAvailableNetworkList(handle, &guid, 0, None, &mut networks_ptr);
                if network_status != 0 {
                    log::debug!(
                        "[control_center] WlanGetAvailableNetworkList failed: status={network_status}"
                    );
                }
                if network_status == 0 && !networks_ptr.is_null() {
                    let networks = &*networks_ptr;
                    let total = networks.dwNumberOfItems as usize;
                    let items = std::slice::from_raw_parts(networks.Network.as_ptr(), total);
                    let current = result.ssid.clone();
                    for network in items {
                        let len = (network.dot11Ssid.uSSIDLength as usize).min(32);
                        if len == 0 {
                            continue;
                        }
                        let ssid =
                            String::from_utf8_lossy(&network.dot11Ssid.ucSSID[..len]).to_string();
                        if ssid.is_empty() || result.networks.iter().any(|item| item.ssid == ssid) {
                            continue;
                        }
                        let connected = current.as_deref() == Some(ssid.as_str());
                        result.networks.push(WifiNetwork {
                            ssid,
                            signal: network.wlanSignalQuality.min(100),
                            connected,
                            secured: network.bSecurityEnabled.as_bool(),
                        });
                    }
                    result.networks.sort_by(|a, b| {
                        b.connected
                            .cmp(&a.connected)
                            .then_with(|| b.signal.cmp(&a.signal))
                    });
                    WlanFreeMemory(networks_ptr as *const std::ffi::c_void);
                }
            }
            WlanFreeMemory(list_ptr as *const std::ffi::c_void);
        }
        let _ = WlanCloseHandle(handle, None);
        result
    }
}

#[cfg(not(target_os = "windows"))]
fn wifi_snapshot() -> WifiSnapshot {
    WifiSnapshot {
        supported: false,
        connected: None,
        ssid: None,
        signal: None,
        networks: Vec::new(),
    }
}

#[cfg(target_os = "windows")]
fn with_endpoint_volume<T>(
    f: impl FnOnce(
        &windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume,
    ) -> windows::core::Result<T>,
) -> Result<T, String> {
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    unsafe {
        let initialized = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let run = || -> Result<T, String> {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("音频设备枚举失败：{e}"))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .map_err(|e| format!("找不到默认输出设备：{e}"))?;
            let volume: IAudioEndpointVolume = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("音频端点音量不可用：{e}"))?;
            f(&volume).map_err(|e| format!("音量操作失败：{e}"))
        };
        let result = run();
        if initialized {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(target_os = "windows"))]
fn with_endpoint_volume<T>(_f: impl FnOnce(&()) -> Result<T, String>) -> Result<T, String> {
    Err("仅 Windows 支持音量控制".into())
}

fn audio_volume_state() -> (Option<f32>, Option<bool>) {
    #[cfg(target_os = "windows")]
    {
        with_endpoint_volume(|volume| unsafe {
            let level = volume.GetMasterVolumeLevelScalar()?;
            let muted = volume.GetMute()?.as_bool();
            Ok((Some(level), Some(muted)))
        })
        .unwrap_or((None, None))
    }
    #[cfg(not(target_os = "windows"))]
    {
        (None, None)
    }
}

#[cfg(target_os = "windows")]
fn set_audio_volume(level: f32, muted: Option<bool>) -> Result<(), String> {
    with_endpoint_volume(|volume| unsafe {
        if let Some(muted) = muted {
            volume.SetMute(muted, std::ptr::null())?;
        } else {
            volume.SetMasterVolumeLevelScalar(level, std::ptr::null())?;
            if level > 0.0 && volume.GetMute()?.as_bool() {
                volume.SetMute(false, std::ptr::null())?;
            }
        }
        Ok(())
    })
}

#[cfg(not(target_os = "windows"))]
fn set_audio_volume(_level: f32, _muted: Option<bool>) -> Result<(), String> {
    Err("仅 Windows 支持音量控制".into())
}

#[cfg(target_os = "windows")]
fn with_primary_physical_monitor<T>(
    f: impl FnOnce(windows::Win32::Foundation::HANDLE) -> T,
) -> Option<T> {
    use windows::Win32::Devices::Display::{
        DestroyPhysicalMonitors, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, PHYSICAL_MONITOR,
    };
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
    unsafe {
        let monitor = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut count = 0u32;
        GetNumberOfPhysicalMonitorsFromHMONITOR(monitor, &mut count).ok()?;
        if count == 0 {
            return None;
        }
        let mut monitors: Vec<PHYSICAL_MONITOR> = (0..count)
            .map(|_| std::mem::zeroed::<PHYSICAL_MONITOR>())
            .collect();
        GetPhysicalMonitorsFromHMONITOR(monitor, &mut monitors).ok()?;
        let result = f(monitors[0].hPhysicalMonitor);
        let _ = DestroyPhysicalMonitors(&monitors);
        Some(result)
    }
}

fn monitor_brightness_state() -> (Option<u32>, bool) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Devices::Display::GetMonitorBrightness;
        let state = with_primary_physical_monitor(|handle| unsafe {
            let mut min = 0u32;
            let mut current = 0u32;
            let mut max = 0u32;
            if GetMonitorBrightness(handle, &mut min, &mut current, &mut max) != 0 && max > min {
                Some(
                    ((current.saturating_sub(min)) as f32 / (max - min) as f32 * 100.0).round()
                        as u32,
                )
            } else {
                None
            }
        });
        match state {
            Some(value) => (value, value.is_some()),
            None => (None, false),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        (None, false)
    }
}

#[cfg(target_os = "windows")]
fn set_monitor_brightness(level: u32) -> Result<(), String> {
    use windows::Win32::Devices::Display::{GetMonitorBrightness, SetMonitorBrightness};
    let result = with_primary_physical_monitor(|handle| unsafe {
        let mut min = 0u32;
        let mut current = 0u32;
        let mut max = 0u32;
        if GetMonitorBrightness(handle, &mut min, &mut current, &mut max) == 0 || max <= min {
            return Err("当前显示器不支持 DDC/CI 亮度调节".to_string());
        }
        let target = min + ((max - min) as u64 * level as u64 / 100) as u32;
        if SetMonitorBrightness(handle, target) == 0 {
            Err("设置显示器亮度失败".to_string())
        } else {
            Ok(())
        }
    });
    match result {
        Some(inner) => inner,
        None => Err("找不到可用的物理显示器".to_string()),
    }
}

#[cfg(not(target_os = "windows"))]
fn set_monitor_brightness(_level: u32) -> Result<(), String> {
    Err("仅 Windows 支持显示器亮度调节".into())
}

#[cfg(target_os = "windows")]
fn apply_night_light(enabled: bool) -> Result<(), String> {
    use windows::Win32::Graphics::Gdi::{GetDC, ReleaseDC};
    use windows::Win32::UI::ColorSystem::SetDeviceGammaRamp;
    unsafe {
        let hdc = GetDC(None);
        if hdc.0.is_null() {
            return Err("无法获取显示设备上下文".into());
        }
        let mut ramp = [0u16; 768];
        for index in 0..256usize {
            let base = (index * 257) as f32;
            let (r, g, b) = if enabled {
                (base, base * 0.86, base * 0.68)
            } else {
                (base, base, base)
            };
            ramp[index] = r.min(65535.0) as u16;
            ramp[256 + index] = g.min(65535.0) as u16;
            ramp[512 + index] = b.min(65535.0) as u16;
        }
        let ok = SetDeviceGammaRamp(hdc, ramp.as_ptr() as *const std::ffi::c_void).as_bool();
        ReleaseDC(None, hdc);
        if !ok {
            return Err("设置伽马 ramp 失败（显卡驱动可能不支持）".into());
        }
        NIGHT_LIGHT_ON.store(enabled, Ordering::SeqCst);
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_night_light(_enabled: bool) -> Result<(), String> {
    Err("仅 Windows 支持夜间护眼".into())
}
