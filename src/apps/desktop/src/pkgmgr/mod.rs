//! 软件管理后端（pkgmgr）：已安装软件枚举（M0）+ 卸载（M1）。
//!
//! 参考 UniGetUI（多后端统一管理的信息架构）与 BCUninstaller（注册表枚举过滤 /
//! 静默卸载思路）设计，独立实现，不复制其代码。
//!
//! - Windows：注册表 Uninstall 键（HKLM 64/32、HKCU 64/32）+ winget list 合并去重；
//!   卸载优先 winget，回退注册表 QuietUninstallString / UninstallString（MSI 静默化），
//!   机器级条目走 UAC `runas` 提权；
//! - 其他平台：暂为占位，macOS（Homebrew + /Applications）与 Linux（系统包管理器 +
//!   Flatpak/Snap）后端规划于 M4。

pub mod types;

#[cfg(target_os = "windows")]
mod cmdline;
#[cfg(target_os = "windows")]
mod merge;
mod ops;
#[cfg(target_os = "windows")]
mod registry_win;
#[cfg(target_os = "windows")]
mod uninstall_win;
#[cfg(not(target_os = "windows"))]
mod unsupported;
#[cfg(target_os = "windows")]
mod winget;

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use types::{
    BackendInfo, CancelOperationRequest, CleanupRegistryRequest, InstalledListResponse,
    InstalledPackage, ListInstalledRequest, OperationRecord, UninstallRequest,
    UninstallStartResponse,
};

/// 已安装列表缓存有效期（避免每次进页面都等 winget）。
const CACHE_TTL: Duration = Duration::from_secs(60);

struct Cache {
    fetched_at: Instant,
    response: InstalledListResponse,
}

fn cache() -> &'static Mutex<Option<Cache>> {
    static CACHE: OnceLock<Mutex<Option<Cache>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// 探测当前平台可用的软件管理后端。
#[tauri::command]
pub async fn pkgmgr_backends() -> Result<Vec<BackendInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        Ok(backend_infos_win().await)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(unsupported::backends())
    }
}

/// 列出已安装软件（注册表 + winget 合并去重）。
#[tauri::command]
pub async fn pkgmgr_list_installed(
    request: ListInstalledRequest,
) -> Result<InstalledListResponse, String> {
    #[cfg(target_os = "windows")]
    {
        list_installed_win(request.refresh).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = request;
        Ok(unsupported::list_installed())
    }
}

/// 发起卸载（支持批量，按队列顺序执行；进度通过 `pkgmgr://operation` 事件广播）。
#[tauri::command]
pub async fn pkgmgr_uninstall(
    app: tauri::AppHandle,
    request: UninstallRequest,
) -> Result<UninstallStartResponse, String> {
    let mode = match request.mode.as_deref() {
        Some("interactive") => "interactive",
        _ => "silent",
    };
    let op_id = ops::start_uninstall(app, request.package_ids, mode.to_string())?;
    Ok(UninstallStartResponse { op_id })
}

/// 最近的卸载操作记录（最多保留 100 条）。
#[tauri::command]
pub async fn pkgmgr_operation_log() -> Result<Vec<OperationRecord>, String> {
    Ok(ops::log())
}

/// 取消进行中的卸载操作。
#[tauri::command]
pub async fn pkgmgr_cancel_operation(request: CancelOperationRequest) -> Result<(), String> {
    ops::cancel(&request.op_id)
}

/// 清理失效的注册表卸载项（仅当卸载程序文件确实不存在时允许；机器级走 UAC 提权）。
#[tauri::command]
pub async fn pkgmgr_cleanup_registry(request: CleanupRegistryRequest) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        cleanup_registry_win(request.package_id).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = request;
        Err("当前平台尚未支持注册表清理".to_string())
    }
}

#[cfg(target_os = "windows")]
async fn cleanup_registry_win(package_id: String) -> Result<(), String> {
    let rest = package_id
        .strip_prefix("reg:")
        .ok_or_else(|| "只能清理注册表来源的软件条目".to_string())?;
    let mut parts = rest.splitn(3, ':');
    let scope = parts.next().unwrap_or_default().to_string();
    let arch = parts.next().unwrap_or_default().to_string();
    let key = parts.next().unwrap_or_default().to_string();
    if scope.is_empty() || arch.is_empty() || key.is_empty() {
        return Err(format!("无效的注册表条目 id：{package_id}"));
    }

    let id_for_lookup = package_id.clone();
    let entry = tokio::task::spawn_blocking(registry_win::enumerate)
        .await
        .map_err(|error| format!("枚举注册表任务失败: {error}"))?
        .into_iter()
        .find(|app| format!("reg:{}:{}:{}", app.scope, app.arch, app.key_name) == id_for_lookup)
        .ok_or_else(|| "未找到该注册表项（可能已被清理）".to_string())?;
    if !merge::is_stale_registry_app(&entry) {
        return Err("该软件的卸载程序仍然存在，已拒绝清理".to_string());
    }

    if scope == "machine" {
        let full = registry_win::full_key_path(&scope, &arch, &key)
            .ok_or_else(|| format!("不支持的注册表位置：{scope}/{arch}"))?;
        tokio::task::spawn_blocking(move || uninstall_win::reg_delete_elevated(&full))
            .await
            .map_err(|error| format!("清理注册表任务失败: {error}"))??;
    } else {
        registry_win::delete_user_entry(&scope, &arch, &key)?;
    }

    if let Ok(mut guard) = cache().lock() {
        *guard = None;
    }
    log::info!("pkgmgr: cleaned stale registry entry {package_id}");
    Ok(())
}

fn cached_package(package_id: &str) -> Option<InstalledPackage> {
    let guard = cache().lock().ok()?;
    guard
        .as_ref()?
        .response
        .packages
        .iter()
        .find(|pkg| pkg.id == package_id)
        .cloned()
}

pub(crate) fn package_display_name(package_id: &str) -> String {
    cached_package(package_id)
        .map(|pkg| pkg.name)
        .unwrap_or_else(|| package_id.to_string())
}

#[cfg(target_os = "windows")]
pub(crate) async fn execute_uninstall(
    package_id: &str,
    mode: &str,
    cancel: &Arc<AtomicBool>,
) -> ops::ExecOutcome {
    let cached = cached_package(package_id);
    if cached.as_ref().is_some_and(|pkg| pkg.protected) {
        return ops::ExecOutcome::Failed {
            exit_code: None,
            error: "受保护的软件（Ai00-X 自身或系统组件）不能卸载".to_string(),
            command_preview: None,
        };
    }
    let target = match uninstall_win::resolve(package_id) {
        Ok(target) => target,
        Err(error) => {
            return ops::ExecOutcome::Failed {
                exit_code: None,
                error,
                command_preview: None,
            }
        }
    };
    let (use_winget, winget_id) = match &cached {
        Some(pkg) if pkg.uninstall_kind == "winget" && pkg.winget_id.is_some() => {
            (true, pkg.winget_id.clone())
        }
        _ => (
            false,
            cached
                .as_ref()
                .and_then(|pkg| pkg.winget_id.clone())
                .or_else(|| target.winget_id.clone()),
        ),
    };
    let plan = match uninstall_win::plan(&target, winget_id.as_deref(), use_winget, mode) {
        Ok(plan) => plan,
        Err(error) => {
            return ops::ExecOutcome::Failed {
                exit_code: None,
                error,
                command_preview: None,
            }
        }
    };
    uninstall_win::run(plan, cancel).await
}

#[cfg(not(target_os = "windows"))]
pub(crate) async fn execute_uninstall(
    _package_id: &str,
    _mode: &str,
    _cancel: &Arc<AtomicBool>,
) -> ops::ExecOutcome {
    ops::ExecOutcome::Failed {
        exit_code: None,
        error: "当前平台尚未支持卸载（规划于 M4）".to_string(),
        command_preview: None,
    }
}

#[cfg(target_os = "windows")]
fn registry_backend_info() -> BackendInfo {
    BackendInfo {
        id: "registry".to_string(),
        label: "Windows 注册表".to_string(),
        available: true,
        version: None,
        detail: Some("读取系统卸载项（Uninstall 注册表键）".to_string()),
    }
}

#[cfg(target_os = "windows")]
async fn backend_infos_win() -> Vec<BackendInfo> {
    let winget = match winget::find_winget() {
        Some(exe) => {
            let version = winget::version(&exe).await;
            BackendInfo {
                id: "winget".to_string(),
                label: "winget".to_string(),
                available: true,
                version,
                detail: Some(exe.display().to_string()),
            }
        }
        None => BackendInfo {
            id: "winget".to_string(),
            label: "winget".to_string(),
            available: false,
            version: None,
            detail: Some("未检测到 winget，仅使用注册表枚举".to_string()),
        },
    };
    vec![registry_backend_info(), winget]
}

#[cfg(target_os = "windows")]
async fn list_installed_win(refresh: bool) -> Result<InstalledListResponse, String> {
    if !refresh {
        let cached = cache().lock().ok().and_then(|guard| {
            guard
                .as_ref()
                .map(|entry| (entry.fetched_at, entry.response.clone()))
        });
        if let Some((fetched_at, response)) = cached {
            if fetched_at.elapsed() < CACHE_TTL {
                return Ok(response);
            }
        }
    }

    let mut warnings = Vec::new();
    let registry = tokio::task::spawn_blocking(registry_win::enumerate)
        .await
        .map_err(|error| format!("枚举注册表任务失败: {error}"))?;

    let winget_backend = match winget::find_winget() {
        Some(exe) => {
            let version = winget::version(&exe).await;
            match winget::list_installed(&exe).await {
                Ok(rows) => {
                    let packages =
                        tokio::task::spawn_blocking(move || merge::merge(registry, rows))
                            .await
                            .map_err(|error| format!("合并软件列表任务失败: {error}"))?;
                    let response = InstalledListResponse {
                        packages,
                        backends: vec![
                            registry_backend_info(),
                            BackendInfo {
                                id: "winget".to_string(),
                                label: "winget".to_string(),
                                available: true,
                                version,
                                detail: Some(exe.display().to_string()),
                            },
                        ],
                        warnings,
                    };
                    if let Ok(mut guard) = cache().lock() {
                        *guard = Some(Cache {
                            fetched_at: Instant::now(),
                            response: response.clone(),
                        });
                    }
                    return Ok(response);
                }
                Err(error) => {
                    warnings.push(format!(
                        "winget 列表读取失败，已回退为仅注册表枚举：{error}"
                    ));
                    BackendInfo {
                        id: "winget".to_string(),
                        label: "winget".to_string(),
                        available: true,
                        version,
                        detail: Some(format!("读取失败：{error}")),
                    }
                }
            }
        }
        None => {
            warnings.push(
                "未检测到 winget，当前仅显示注册表枚举结果（卸载将回退到系统卸载程序）".to_string(),
            );
            BackendInfo {
                id: "winget".to_string(),
                label: "winget".to_string(),
                available: false,
                version: None,
                detail: Some("未检测到 winget".to_string()),
            }
        }
    };

    let packages = tokio::task::spawn_blocking(move || merge::merge(registry, Vec::new()))
        .await
        .map_err(|error| format!("合并软件列表任务失败: {error}"))?;
    let response = InstalledListResponse {
        packages,
        backends: vec![registry_backend_info(), winget_backend],
        warnings,
    };
    if let Ok(mut guard) = cache().lock() {
        *guard = Some(Cache {
            fetched_at: Instant::now(),
            response: response.clone(),
        });
    }
    Ok(response)
}
