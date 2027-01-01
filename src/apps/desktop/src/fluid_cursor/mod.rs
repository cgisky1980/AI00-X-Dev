//! FluidCursor 风格流体光标（Rust 原生复刻自 lyfiiu/FluidCursor，MIT）。
//!
//! - `config`：配置模型、内置预设、主题配色解析（与上游 config.json 字段对齐）
//! - `shapes`：38 种系统/应用指针的 2D SDF 造型与跨形状 morph
//! - `motion`：速度驱动 morph、Centripetal Catmull-Rom 拖尾、物理运动模糊、火花、抖动定位
//! - `render`：CPU 光栅渲染器（预乘 BGRA、5 种拖尾风格、光晕/阴影/反色/涟漪）
//! - `overlay`（仅 Windows）：原生 Win32 分层覆盖窗口、全局光标槽位保护、背景采样与帧循环
//!
//! 非 Windows 平台命令可调用但 `supported=false`，不会启动任何原生覆盖层。

pub mod config;
pub mod motion;
pub mod render;
pub mod shapes;

#[cfg(target_os = "windows")]
mod guardian;
#[cfg(target_os = "windows")]
mod overlay;

use std::sync::{Arc, OnceLock, RwLock};

use serde::Serialize;

use crate::fluid_cursor::config::{FluidCursorConfig, Preset};

/// UI 偏好 KV 键（持久化在 ui_prefs.json）。
pub const PREF_KEY: &str = "desktop.fluid_cursor.config";

/// 活动桌面皮肤的种子色（hex），由前端在启动与皮肤切换时推送。
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FluidSkinPalette {
    pub accent: String,
    pub ink: String,
    pub bg: String,
    pub mark: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FluidCursorStatus {
    /// 当前平台是否支持原生覆盖层（仅 Windows）。
    pub supported: bool,
    /// 覆盖层会话是否正在运行。
    pub active: bool,
    /// 是否已接管系统光标槽位（透明替换生效中）。
    pub cursor_replaced: bool,
    /// 最近一帧识别到的系统指针形状编号（-1 = 未识别 / 未接管）。
    pub detected_shape: i32,
}

pub struct FluidCursorService {
    config: RwLock<FluidCursorConfig>,
    #[cfg(target_os = "windows")]
    controller: overlay::Controller,
}

impl FluidCursorService {
    fn new() -> Self {
        Self {
            config: RwLock::new(FluidCursorConfig::default()),
            #[cfg(target_os = "windows")]
            controller: overlay::Controller::new(),
        }
    }

    pub fn config(&self) -> FluidCursorConfig {
        self.config
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn update_config(&self, config: FluidCursorConfig) {
        if let Ok(mut guard) = self.config.write() {
            *guard = config.clone();
        }
        #[cfg(target_os = "windows")]
        self.controller.apply(config);
        #[cfg(not(target_os = "windows"))]
        let _ = config;
    }

    pub fn status(&self) -> FluidCursorStatus {
        #[cfg(target_os = "windows")]
        let (active, cursor_replaced, detected_shape) = (
            self.controller.is_active(),
            self.controller.cursor_replaced(),
            self.controller.detected_shape(),
        );
        #[cfg(not(target_os = "windows"))]
        let (active, cursor_replaced, detected_shape) = (false, false, -1);
        FluidCursorStatus {
            supported: cfg!(target_os = "windows"),
            active,
            cursor_replaced,
            detected_shape,
        }
    }
}

static SERVICE: OnceLock<Arc<FluidCursorService>> = OnceLock::new();

pub fn service() -> &'static Arc<FluidCursorService> {
    SERVICE.get_or_init(|| Arc::new(FluidCursorService::new()))
}

/// 启动时从 UI 偏好加载配置；若已开启则自动拉起覆盖层（仅 Windows）。
pub fn init_on_startup() {
    #[cfg(target_os = "windows")]
    {
        let spawn_result = std::thread::Builder::new()
            .name("fluid-cursor-init".to_string())
            .spawn(|| {
                // 上次异常退出可能遗留透明系统光标槽位：启动时先恢复一次，再按配置启动覆盖层
                emergency_restore_cursors();
                let raw = tauri::async_runtime::block_on(crate::kv_store::pref_get_value(PREF_KEY));
                let Some(raw) = raw else {
                    return;
                };
                match serde_json::from_str::<FluidCursorConfig>(&raw) {
                    Ok(mut cfg) => {
                        cfg.clamp();
                        log::info!(
                            "[fluid-cursor] loaded config: enabled={} preset={}",
                            cfg.enabled,
                            cfg.preset.as_key()
                        );
                        service().update_config(cfg);
                    }
                    Err(error) => {
                        log::warn!("[fluid-cursor] config parse failed, keep defaults: {error}");
                    }
                }
            });
        if let Err(error) = spawn_result {
            log::warn!("[fluid-cursor] failed to spawn config loader: {error}");
        }
    }
}

/// 全量退出清理：停止覆盖层并恢复系统光标（幂等，可由退出路径与 panic hook 重复调用）。
pub fn shutdown() {
    #[cfg(target_os = "windows")]
    {
        overlay::shutdown(service());
        emergency_restore_cursors();
    }
}

/// 紧急恢复系统光标槽位（崩溃 / panic / 守护进程路径都安全）。
pub fn emergency_restore_cursors() {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPI_SETCURSORS, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
        };
        // SAFETY: 无数据指针参数（uiParam=0, pvParam=null），仅触发系统光标重载。
        unsafe {
            let _ = SystemParametersInfoW(
                SPI_SETCURSORS,
                0,
                None,
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            );
        }
    }
}

/// 若进程以 `--fluid-cursor-guardian` 参数启动，则执行守护进程逻辑并返回 true。
pub fn try_run_guardian() -> bool {
    #[cfg(target_os = "windows")]
    {
        guardian::try_run_from_args()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

async fn persist_config(config: &FluidCursorConfig) -> Result<(), String> {
    let json = serde_json::to_string(config).map_err(|error| error.to_string())?;
    crate::kv_store::pref_set_value(PREF_KEY, &json).await
}

#[tauri::command]
pub fn fluid_cursor_get_config() -> FluidCursorConfig {
    service().config()
}

#[tauri::command]
pub async fn fluid_cursor_set_config(
    mut config: FluidCursorConfig,
) -> Result<FluidCursorConfig, String> {
    config.clamp();
    service().update_config(config.clone());
    persist_config(&config).await?;
    Ok(config)
}

#[tauri::command]
pub async fn fluid_cursor_apply_preset(preset: String) -> Result<FluidCursorConfig, String> {
    let key = Preset::from_key(&preset)
        .ok_or_else(|| format!("unknown fluid cursor preset: {preset}"))?;
    let mut config = service().config();
    config.apply_preset(key);
    config.clamp();
    service().update_config(config.clone());
    persist_config(&config).await?;
    Ok(config)
}

#[tauri::command]
pub fn fluid_cursor_status() -> FluidCursorStatus {
    service().status()
}

/// 前端同步当前桌面皮肤种子色：仅在内容变化时更新配置并触发重绘。
#[tauri::command]
pub async fn fluid_cursor_set_skin_palette(
    palette: FluidSkinPalette,
) -> Result<FluidCursorConfig, String> {
    let mut config = service().config();
    let changed = config.skin_accent != palette.accent
        || config.skin_ink != palette.ink
        || config.skin_bg != palette.bg
        || config.skin_mark != palette.mark;
    if !changed {
        return Ok(config);
    }
    config.skin_accent = palette.accent;
    config.skin_ink = palette.ink;
    config.skin_bg = palette.bg;
    config.skin_mark = palette.mark;
    config.clamp();
    service().update_config(config.clone());
    persist_config(&config).await?;
    Ok(config)
}
