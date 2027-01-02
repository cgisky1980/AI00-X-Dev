//! 文件浏览器通用后端命令（与工作区文件树解耦）。
//!
//! 工作区文件树的 `explorer_get_children` 面向代码树：隐藏文件、忽略构建目录、
//! 不返回元数据。文件管理器需要完整元数据、隐藏开关、分页、驱动器信息、可取消的
//! 文件操作任务（复制/移动/删除到回收站）、属性与多格式缩略图，因此单独提供 `fb_*`
//! 命令族。
//!
//! 事件：
//! - `fb://op-progress`：`FbOpProgressEvent`
//! - `fb://op-done`：`FbOpDoneEvent`（含撤销信息）

use ai00_x_core::infrastructure::PathManager;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const OP_PROGRESS_EVENT: &str = "fb://op-progress";
const OP_DONE_EVENT: &str = "fb://op-done";
const THUMB_VERSION: &str = "v1";
const MAX_THUMB_SOURCE_PIXELS: u64 = 64_000_000;
const DEFAULT_LIST_LIMIT: usize = 5_000;
const MAX_LIST_LIMIT: usize = 50_000;
const COPY_BUFFER_BYTES: usize = 1024 * 1024;
const PROGRESS_EMIT_INTERVAL_MS: u128 = 80;

// ---------------------------------------------------------------------------
// 任务注册表
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct JobFlags {
    cancel: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
}

fn job_registry() -> &'static Mutex<HashMap<String, JobFlags>> {
    static JOBS: OnceLock<Mutex<HashMap<String, JobFlags>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_jobs() -> std::sync::MutexGuard<'static, HashMap<String, JobFlags>> {
    match job_registry().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn register_job(job_id: &str) -> JobFlags {
    let flags = JobFlags {
        cancel: Arc::new(AtomicBool::new(false)),
        paused: Arc::new(AtomicBool::new(false)),
    };
    lock_jobs().insert(job_id.to_string(), flags.clone());
    flags
}

fn unregister_job(job_id: &str) {
    lock_jobs().remove(job_id);
}

// ---------------------------------------------------------------------------
// 公共工具
// ---------------------------------------------------------------------------

fn system_time_ms(time: Option<SystemTime>) -> i64 {
    time.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn metadata_ms(meta: &std::fs::Metadata, which: &str) -> i64 {
    match which {
        "created" => system_time_ms(meta.created().ok()),
        "accessed" => system_time_ms(meta.accessed().ok()),
        _ => system_time_ms(meta.modified().ok()),
    }
}

fn is_hidden_entry(name: &str, meta: &std::fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
            return true;
        }
    }
    let _ = meta;
    false
}

fn natural_cmp(left: &str, right: &str) -> Ordering {
    let left_lower = left.to_lowercase();
    let right_lower = right.to_lowercase();
    let left_bytes = left_lower.as_bytes();
    let right_bytes = right_lower.as_bytes();
    let mut i = 0usize;
    let mut j = 0usize;
    while i < left_bytes.len() && j < right_bytes.len() {
        let lc = left_bytes[i];
        let rc = right_bytes[j];
        if lc.is_ascii_digit() && rc.is_ascii_digit() {
            let li = i;
            let rj = j;
            while i < left_bytes.len() && left_bytes[i].is_ascii_digit() {
                i += 1;
            }
            while j < right_bytes.len() && right_bytes[j].is_ascii_digit() {
                j += 1;
            }
            let left_num = std::str::from_utf8(&left_bytes[li..i]).unwrap_or("0");
            let right_num = std::str::from_utf8(&right_bytes[rj..j]).unwrap_or("0");
            let left_trim = left_num.trim_start_matches('0');
            let right_trim = right_num.trim_start_matches('0');
            let by_len = left_trim.len().cmp(&right_trim.len());
            if by_len != Ordering::Equal {
                return by_len;
            }
            let by_digits = left_trim.cmp(right_trim);
            if by_digits != Ordering::Equal {
                return by_digits;
            }
        } else {
            let ord = lc.cmp(&rc);
            if ord != Ordering::Equal {
                return ord;
            }
            i += 1;
            j += 1;
        }
    }
    let by_len = left_bytes
        .len()
        .saturating_sub(i)
        .cmp(&right_bytes.len().saturating_sub(j));
    if by_len != Ordering::Equal {
        return by_len;
    }
    left.cmp(right)
}

fn validate_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("名称不能为空".into());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("非法名称".into());
    }
    if trimmed.chars().any(|c| {
        matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
    }) {
        return Err("名称包含非法字符".into());
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err("名称不能以空格或点结尾".into());
    }
    let upper = trimmed.to_uppercase();
    let stem = upper.split('.').next().unwrap_or("");
    let reserved = matches!(stem, "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0');
    if reserved {
        return Err("该名称为系统保留名称".into());
    }
    Ok(trimmed.to_string())
}

fn is_cross_device_error(error: &std::io::Error) -> bool {
    // Windows ERROR_NOT_SAME_DEVICE = 17；Unix EXDEV = 18
    matches!(error.raw_os_error(), Some(17) | Some(18))
}

fn shell_path_string(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        text.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        text
    }
}

fn remove_file_force(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(first_error) => {
            if let Ok(meta) = std::fs::metadata(path) {
                let mut perms = meta.permissions();
                if perms.readonly() {
                    #[allow(clippy::permissions_set_readonly_false)]
                    perms.set_readonly(false);
                    let _ = std::fs::set_permissions(path, perms);
                    return std::fs::remove_file(path);
                }
            }
            Err(first_error)
        }
    }
}

fn scan_tree(root: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    let Ok(meta) = std::fs::symlink_metadata(root) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return (1, meta.len());
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(entry.path());
            } else if let Ok(meta) = entry.metadata() {
                files += 1;
                bytes += meta.len();
            }
        }
    }
    (files, bytes)
}

// ---------------------------------------------------------------------------
// 目录枚举
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbListDirRequest {
    pub path: String,
    #[serde(default)]
    pub include_hidden: bool,
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub sort_order: Option<String>,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub is_symlink: bool,
    pub is_hidden: bool,
    pub is_readonly: bool,
    pub size: u64,
    pub modified_ms: i64,
    pub created_ms: i64,
    pub extension: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbListDirResponse {
    pub path: String,
    pub entries: Vec<FbEntry>,
    pub total: usize,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

fn read_entries(path: &Path, include_hidden: bool) -> Result<Vec<FbEntry>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("无法访问目录：{e}"))?;
    if !meta.is_dir() {
        return Err("路径不是目录".into());
    }
    let read_dir = std::fs::read_dir(path).map_err(|e| format!("无法读取目录：{e}"))?;
    let mut entries = Vec::new();
    for item in read_dir {
        let Ok(item) = item else {
            continue;
        };
        let name = item.file_name().to_string_lossy().to_string();
        let entry_path = item.path();
        let file_type = item.file_type().ok();
        let is_symlink = file_type.as_ref().map(|t| t.is_symlink()).unwrap_or(false);
        let meta = if is_symlink {
            std::fs::metadata(&entry_path)
                .or_else(|_| item.metadata())
                .ok()
        } else {
            item.metadata().ok()
        };
        let Some(meta) = meta else {
            continue;
        };
        let hidden = is_hidden_entry(&name, &meta);
        if hidden && !include_hidden {
            continue;
        }
        let is_directory = meta.is_dir();
        let extension = if is_directory {
            None
        } else {
            entry_path
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.to_lowercase())
        };
        entries.push(FbEntry {
            name,
            path: entry_path.to_string_lossy().to_string(),
            is_directory,
            is_symlink,
            is_hidden: hidden,
            is_readonly: meta.permissions().readonly(),
            size: if is_directory { 0 } else { meta.len() },
            modified_ms: metadata_ms(&meta, "modified"),
            created_ms: metadata_ms(&meta, "created"),
            extension,
        });
    }
    Ok(entries)
}

fn sort_entries(entries: &mut [FbEntry], sort_by: &str, sort_order: &str) {
    entries.sort_by(|left, right| {
        let group = right.is_directory.cmp(&left.is_directory);
        if group != Ordering::Equal {
            return group;
        }
        let mut ord = match sort_by {
            "size" => left.size.cmp(&right.size),
            "modified" => left.modified_ms.cmp(&right.modified_ms),
            "type" => left
                .extension
                .as_deref()
                .unwrap_or("")
                .cmp(right.extension.as_deref().unwrap_or(""))
                .then_with(|| natural_cmp(&left.name, &right.name)),
            _ => natural_cmp(&left.name, &right.name),
        };
        if sort_order == "desc" {
            ord = ord.reverse();
        }
        ord
    });
}

#[tauri::command]
pub async fn fb_list_dir(request: FbListDirRequest) -> Result<FbListDirResponse, String> {
    let offset = request.offset.unwrap_or(0);
    let limit = request
        .limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);
    let sort_by = request
        .sort_by
        .clone()
        .unwrap_or_else(|| "name".to_string());
    let sort_order = request
        .sort_order
        .clone()
        .unwrap_or_else(|| "asc".to_string());
    let path = request.path.clone();
    let include_hidden = request.include_hidden;

    tauri::async_runtime::spawn_blocking(move || {
        let mut entries = read_entries(Path::new(&path), include_hidden)?;
        sort_entries(&mut entries, &sort_by, &sort_order);
        let total = entries.len();
        let page: Vec<FbEntry> = entries.into_iter().skip(offset).take(limit).collect();
        let has_more = offset.saturating_add(page.len()) < total;
        Ok(FbListDirResponse {
            path,
            entries: page,
            total,
            offset,
            limit,
            has_more,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// 驱动器
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbDrive {
    pub path: String,
    pub label: String,
    pub kind: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub is_ready: bool,
    pub file_system: Option<String>,
}

#[cfg(windows)]
fn list_drives_impl() -> Vec<FbDrive> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetDriveTypeW, GetVolumeInformationW,
    };

    const DRIVE_NO_ROOT_DIR: u32 = 1;
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;
    const DRIVE_CDROM: u32 = 5;
    const DRIVE_RAMDISK: u32 = 6;

    let mut drives = Vec::new();
    for letter in b'A'..=b'Z' {
        let root = format!("{}:\\", char::from(letter));
        let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
        if drive_type == DRIVE_NO_ROOT_DIR || drive_type == 0 {
            continue;
        }
        let kind = match drive_type {
            DRIVE_REMOVABLE => "removable",
            DRIVE_FIXED => "fixed",
            DRIVE_REMOTE => "network",
            DRIVE_CDROM => "cdrom",
            DRIVE_RAMDISK => "ram",
            _ => "unknown",
        };
        let mut volume_name = [0u16; 261];
        let mut fs_name = [0u16; 261];
        let volume_ok = unsafe {
            GetVolumeInformationW(
                PCWSTR(wide.as_ptr()),
                Some(&mut volume_name),
                None,
                None,
                None,
                Some(&mut fs_name),
            )
            .is_ok()
        };
        let label = if volume_ok {
            let end = volume_name
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(volume_name.len());
            String::from_utf16_lossy(&volume_name[..end])
        } else {
            String::new()
        };
        let file_system = if volume_ok {
            let end = fs_name
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(fs_name.len());
            let value = String::from_utf16_lossy(&fs_name[..end]);
            if value.is_empty() {
                None
            } else {
                Some(value)
            }
        } else {
            None
        };
        let mut free_to_caller = 0u64;
        let mut total = 0u64;
        let mut free = 0u64;
        let space_ok = unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(wide.as_ptr()),
                Some(&mut free_to_caller),
                Some(&mut total),
                Some(&mut free),
            )
            .is_ok()
        };
        drives.push(FbDrive {
            path: root,
            label,
            kind: kind.to_string(),
            total_bytes: if space_ok { total } else { 0 },
            free_bytes: if space_ok { free } else { 0 },
            is_ready: space_ok,
            file_system,
        });
    }
    drives
}

#[cfg(not(windows))]
fn list_drives_impl() -> Vec<FbDrive> {
    vec![FbDrive {
        path: "/".to_string(),
        label: String::new(),
        kind: "fixed".to_string(),
        total_bytes: 0,
        free_bytes: 0,
        is_ready: true,
        file_system: None,
    }]
}

#[tauri::command]
pub async fn fb_drives() -> Result<Vec<FbDrive>, String> {
    tauri::async_runtime::spawn_blocking(list_drives_impl)
        .await
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// 新建 / 重命名
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbCreateRequest {
    pub parent: String,
    pub name: String,
    #[serde(default)]
    pub content: Option<String>,
}

#[tauri::command]
pub async fn fb_create_dir(request: FbCreateRequest) -> Result<String, String> {
    let name = validate_name(&request.name)?;
    let parent = PathBuf::from(&request.parent);
    let target = parent.join(&name);
    if target.exists() {
        return Err(format!("EXISTS|{}", target.to_string_lossy()));
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir(&target)
            .map(|_| target.to_string_lossy().to_string())
            .map_err(|e| format!("新建文件夹失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn fb_create_file(request: FbCreateRequest) -> Result<String, String> {
    let name = validate_name(&request.name)?;
    let parent = PathBuf::from(&request.parent);
    let target = parent.join(&name);
    if target.exists() {
        return Err(format!("EXISTS|{}", target.to_string_lossy()));
    }
    let content = request.content;
    tauri::async_runtime::spawn_blocking(move || {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| format!("新建文件失败：{e}"))?;
        if let Some(text) = content {
            file.write_all(text.as_bytes())
                .map_err(|e| format!("写入文件失败：{e}"))?;
        }
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRenameRequest {
    pub path: String,
    pub new_name: String,
}

#[tauri::command]
pub async fn fb_rename(request: FbRenameRequest) -> Result<String, String> {
    let name = validate_name(&request.new_name)?;
    tauri::async_runtime::spawn_blocking(move || rename_single(Path::new(&request.path), &name))
        .await
        .map_err(|e| e.to_string())?
}

fn rename_single(source: &Path, new_name: &str) -> Result<String, String> {
    if !source.exists() {
        return Err("源文件不存在".into());
    }
    let parent = source
        .parent()
        .ok_or_else(|| "无法定位所在目录".to_string())?;
    let target = parent.join(new_name);
    if target == source {
        return Ok(source.to_string_lossy().to_string());
    }
    if target.exists() {
        let same_case_insensitive =
            target.to_string_lossy().to_lowercase() == source.to_string_lossy().to_lowercase();
        if !same_case_insensitive {
            return Err(format!("EXISTS|{}", target.to_string_lossy()));
        }
        let temp = parent.join(format!(".fb_rename_{}.tmp", uuid::Uuid::new_v4()));
        std::fs::rename(source, &temp).map_err(|e| format!("重命名失败：{e}"))?;
        if let Err(error) = std::fs::rename(&temp, &target) {
            let _ = std::fs::rename(&temp, source);
            return Err(format!("重命名失败：{error}"));
        }
    } else {
        std::fs::rename(source, &target).map_err(|e| format!("重命名失败：{e}"))?;
    }
    Ok(target.to_string_lossy().to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbBatchRenameItem {
    pub from: String,
    pub to_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbBatchRenameRequest {
    pub items: Vec<FbBatchRenameItem>,
    #[serde(default)]
    pub skip_conflicts: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRenamedItem {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbOpErrorItem {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbBatchRenameResponse {
    pub renamed: Vec<FbRenamedItem>,
    pub skipped: Vec<String>,
    pub errors: Vec<FbOpErrorItem>,
}

#[tauri::command]
pub async fn fb_batch_rename(
    request: FbBatchRenameRequest,
) -> Result<FbBatchRenameResponse, String> {
    tauri::async_runtime::spawn_blocking(move || batch_rename_impl(request))
        .await
        .map_err(|e| e.to_string())?
}

fn batch_rename_impl(request: FbBatchRenameRequest) -> Result<FbBatchRenameResponse, String> {
    let mut response = FbBatchRenameResponse {
        renamed: Vec::new(),
        skipped: Vec::new(),
        errors: Vec::new(),
    };
    let sources: HashSet<String> = request
        .items
        .iter()
        .map(|item| item.from.to_lowercase())
        .collect();
    let mut planned: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut seen_targets: HashSet<String> = HashSet::new();
    for item in &request.items {
        let source = PathBuf::from(&item.from);
        if !source.exists() {
            response.errors.push(FbOpErrorItem {
                path: item.from.clone(),
                message: "源文件不存在".into(),
            });
            continue;
        }
        let name = match validate_name(&item.to_name) {
            Ok(name) => name,
            Err(message) => {
                response.errors.push(FbOpErrorItem {
                    path: item.from.clone(),
                    message,
                });
                continue;
            }
        };
        let Some(parent) = source.parent() else {
            response.errors.push(FbOpErrorItem {
                path: item.from.clone(),
                message: "无法定位所在目录".into(),
            });
            continue;
        };
        let target = parent.join(&name);
        let target_key = target.to_string_lossy().to_lowercase();
        let conflict = seen_targets.contains(&target_key)
            || (target.exists() && !sources.contains(&target_key));
        if conflict {
            if request.skip_conflicts {
                response.skipped.push(item.from.clone());
                continue;
            }
            response.errors.push(FbOpErrorItem {
                path: item.from.clone(),
                message: format!("目标已存在：{}", target.to_string_lossy()),
            });
            continue;
        }
        seen_targets.insert(target_key);
        if target == source {
            response.renamed.push(FbRenamedItem {
                from: item.from.clone(),
                to: source.to_string_lossy().to_string(),
            });
            continue;
        }
        planned.push((source, target));
    }
    if planned.is_empty() {
        return Ok(response);
    }
    // 两阶段：先改为临时名，再改为目标名，支持同一批内互换。
    let mut staged: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new();
    for (source, target) in &planned {
        let Some(parent) = source.parent() else {
            continue;
        };
        let temp = parent.join(format!(".fb_batch_{}.tmp", uuid::Uuid::new_v4()));
        if let Err(error) = std::fs::rename(source, &temp) {
            response.errors.push(FbOpErrorItem {
                path: source.to_string_lossy().to_string(),
                message: format!("重命名失败：{error}"),
            });
            continue;
        }
        staged.push((source.clone(), temp, target.clone()));
    }
    for (source, temp, target) in staged {
        match std::fs::rename(&temp, &target) {
            Ok(()) => response.renamed.push(FbRenamedItem {
                from: source.to_string_lossy().to_string(),
                to: target.to_string_lossy().to_string(),
            }),
            Err(error) => {
                let _ = std::fs::rename(&temp, &source);
                response.errors.push(FbOpErrorItem {
                    path: source.to_string_lossy().to_string(),
                    message: format!("重命名失败：{error}"),
                });
            }
        }
    }
    Ok(response)
}

// ---------------------------------------------------------------------------
// 冲突检测与复制/移动任务
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbConflictRequest {
    pub sources: Vec<String>,
    pub target_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbConflict {
    pub source: String,
    pub target: String,
    pub name: String,
    pub is_directory: bool,
}

#[tauri::command]
pub async fn fb_check_conflicts(request: FbConflictRequest) -> Result<Vec<FbConflict>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target_dir = PathBuf::from(&request.target_dir);
        let mut conflicts = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for source in &request.sources {
            let source_path = Path::new(source);
            let Some(name) = source_path.file_name() else {
                continue;
            };
            let name_string = name.to_string_lossy().to_string();
            let target = target_dir.join(name);
            let key = name_string.to_lowercase();
            let duplicate = !seen.insert(key);
            if duplicate || target.exists() {
                let is_directory = std::fs::metadata(source_path)
                    .map(|m| m.is_dir())
                    .unwrap_or(false);
                conflicts.push(FbConflict {
                    source: source.clone(),
                    target: target.to_string_lossy().to_string(),
                    name: name_string,
                    is_directory,
                });
            }
        }
        Ok(conflicts)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbTransferRequest {
    /// "copy" | "move"
    pub op: String,
    pub sources: Vec<String>,
    pub target_dir: String,
    /// source -> "replace" | "skip" | "rename"
    #[serde(default)]
    pub decisions: HashMap<String, String>,
    #[serde(default)]
    pub default_conflict: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbJobStarted {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbOpProgressEvent {
    pub job_id: String,
    pub op: String,
    pub total_files: u64,
    pub done_files: u64,
    pub total_bytes: u64,
    pub done_bytes: u64,
    pub current: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbUndoEntry {
    pub from: Option<String>,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbUndo {
    /// "delete_created" | "move_back"
    pub kind: String,
    pub entries: Vec<FbUndoEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbOpDoneEvent {
    pub job_id: String,
    pub op: String,
    pub ok: bool,
    pub cancelled: bool,
    pub message: Option<String>,
    pub undo: Option<FbUndo>,
    pub affected: usize,
}

enum OpAbort {
    Cancelled,
    Failed(String),
}

struct OpCtx {
    app: AppHandle,
    job_id: String,
    op: String,
    cancel: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    total_files: u64,
    total_bytes: u64,
    done_files: AtomicU64,
    done_bytes: AtomicU64,
    last_emit: Mutex<Instant>,
}

impl OpCtx {
    fn cancelled(&self) -> bool {
        self.cancel.load(AtomicOrdering::Relaxed)
    }

    fn wait_if_paused(&self) {
        while self.paused.load(AtomicOrdering::Relaxed) {
            if self.cancelled() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(80));
        }
    }

    fn emit(&self, current: &str, force: bool) {
        let now = Instant::now();
        let should_emit = if force {
            true
        } else {
            match self.last_emit.lock() {
                Ok(mut last) => {
                    if now.duration_since(*last).as_millis() >= PROGRESS_EMIT_INTERVAL_MS {
                        *last = now;
                        true
                    } else {
                        false
                    }
                }
                Err(poisoned) => {
                    let mut last = poisoned.into_inner();
                    *last = now;
                    true
                }
            }
        };
        if !should_emit {
            return;
        }
        let payload = FbOpProgressEvent {
            job_id: self.job_id.clone(),
            op: self.op.clone(),
            total_files: self.total_files,
            done_files: self.done_files.load(AtomicOrdering::Relaxed),
            total_bytes: self.total_bytes,
            done_bytes: self.done_bytes.load(AtomicOrdering::Relaxed),
            current: current.to_string(),
        };
        let _ = self.app.emit(OP_PROGRESS_EVENT, payload);
    }

    fn add_bytes(&self, bytes: u64) {
        self.done_bytes.fetch_add(bytes, AtomicOrdering::Relaxed);
    }

    fn finish_file(&self, current: &str) {
        self.done_files.fetch_add(1, AtomicOrdering::Relaxed);
        self.emit(current, true);
    }
}

fn copy_file_with_progress(ctx: &OpCtx, src: &Path, dst: &Path) -> Result<(), OpAbort> {
    let mut input = std::fs::File::open(src)
        .map_err(|e| OpAbort::Failed(format!("打开失败 {}：{e}", src.display())))?;
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| OpAbort::Failed(format!("创建目录失败：{e}")))?;
    }
    let mut output = std::fs::File::create(dst)
        .map_err(|e| OpAbort::Failed(format!("创建文件失败 {}：{e}", dst.display())))?;
    let mut buffer = vec![0u8; COPY_BUFFER_BYTES];
    let label = src.to_string_lossy().to_string();
    loop {
        ctx.wait_if_paused();
        if ctx.cancelled() {
            drop(output);
            let _ = remove_file_force(dst);
            return Err(OpAbort::Cancelled);
        }
        let read = input
            .read(&mut buffer)
            .map_err(|e| OpAbort::Failed(format!("读取失败 {}：{e}", src.display())))?;
        if read == 0 {
            break;
        }
        output
            .write_all(&buffer[..read])
            .map_err(|e| OpAbort::Failed(format!("写入失败 {}：{e}", dst.display())))?;
        ctx.add_bytes(read as u64);
        ctx.emit(&label, false);
    }
    Ok(())
}

fn copy_dir_recursive(ctx: &OpCtx, src: &Path, dst: &Path) -> Result<(), OpAbort> {
    ctx.wait_if_paused();
    if ctx.cancelled() {
        return Err(OpAbort::Cancelled);
    }
    std::fs::create_dir_all(dst)
        .map_err(|e| OpAbort::Failed(format!("创建目录失败 {}：{e}", dst.display())))?;
    let entries = std::fs::read_dir(src)
        .map_err(|e| OpAbort::Failed(format!("读取目录失败 {}：{e}", src.display())))?;
    for entry in entries.flatten() {
        ctx.wait_if_paused();
        if ctx.cancelled() {
            return Err(OpAbort::Cancelled);
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let child = entry.path();
        let target = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_recursive(ctx, &child, &target)?;
        } else {
            copy_file_with_progress(ctx, &child, &target)?;
            ctx.finish_file(&child.to_string_lossy());
        }
    }
    Ok(())
}

fn move_entry(ctx: &OpCtx, src: &Path, dst: &Path) -> Result<(), OpAbort> {
    if ctx.cancelled() {
        return Err(OpAbort::Cancelled);
    }
    match std::fs::rename(src, dst) {
        Ok(()) => {
            let (files, bytes) = scan_tree(dst);
            ctx.add_bytes(bytes);
            for _ in 0..files {
                ctx.done_files.fetch_add(1, AtomicOrdering::Relaxed);
            }
            ctx.emit(&src.to_string_lossy(), true);
            return Ok(());
        }
        Err(error) => {
            if !is_cross_device_error(&error) {
                return Err(OpAbort::Failed(format!(
                    "移动失败 {}：{error}",
                    src.display()
                )));
            }
        }
    }
    // 跨卷：复制后删除源
    let meta = std::fs::symlink_metadata(src)
        .map_err(|e| OpAbort::Failed(format!("读取失败 {}：{e}", src.display())))?;
    if meta.is_dir() {
        copy_dir_recursive(ctx, src, dst)?;
        std::fs::remove_dir_all(src)
            .map_err(|e| OpAbort::Failed(format!("删除源目录失败 {}：{e}", src.display())))?;
    } else {
        copy_file_with_progress(ctx, src, dst)?;
        ctx.finish_file(&src.to_string_lossy());
        remove_file_force(src)
            .map_err(|e| OpAbort::Failed(format!("删除源文件失败 {}：{e}", src.display())))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn fb_transfer_start(
    app: AppHandle,
    request: FbTransferRequest,
) -> Result<FbJobStarted, String> {
    if request.op != "copy" && request.op != "move" {
        return Err("不支持的操作类型".into());
    }
    if request.sources.is_empty() {
        return Err("没有要操作的文件".into());
    }
    let target_dir = PathBuf::from(&request.target_dir);
    if !target_dir.is_dir() {
        return Err("目标目录不存在".into());
    }
    let job_id = uuid::Uuid::new_v4().to_string();
    let flags = register_job(&job_id);
    let worker_job_id = job_id.clone();
    let app_handle = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let op = request.op.clone();
        let result = run_transfer_worker(&app_handle, &worker_job_id, &op, &request, flags);
        let (ok, cancelled, message, undo, affected) = match result {
            Ok((undo, affected)) => (true, false, None, undo, affected),
            Err(OpAbort::Cancelled) => (false, true, Some("操作已取消".to_string()), None, 0),
            Err(OpAbort::Failed(message)) => (false, false, Some(message), None, 0),
        };
        let done = FbOpDoneEvent {
            job_id: worker_job_id.clone(),
            op: op.clone(),
            ok,
            cancelled,
            message,
            undo,
            affected,
        };
        let _ = app_handle.emit(OP_DONE_EVENT, done);
        unregister_job(&worker_job_id);
    });

    Ok(FbJobStarted { job_id })
}

fn run_transfer_worker(
    app: &AppHandle,
    job_id: &str,
    op: &str,
    request: &FbTransferRequest,
    flags: JobFlags,
) -> Result<(Option<FbUndo>, usize), OpAbort> {
    let cancel = flags.cancel;
    let paused = flags.paused;
    let target_dir = PathBuf::from(&request.target_dir);
    let default_conflict = request
        .default_conflict
        .clone()
        .unwrap_or_else(|| "rename".to_string());

    struct PlanItem {
        source: PathBuf,
        target: PathBuf,
        replace: bool,
        skip: bool,
    }

    let mut plan: Vec<PlanItem> = Vec::new();
    let mut planned_targets: HashSet<String> = HashSet::new();
    let mut total_files = 0u64;
    let mut total_bytes = 0u64;
    let mut replaced_any = false;

    for source_str in &request.sources {
        let source = PathBuf::from(source_str);
        if !source.exists() {
            return Err(OpAbort::Failed(format!("源文件不存在：{source_str}")));
        }
        let Some(name) = source.file_name() else {
            return Err(OpAbort::Failed(format!("无法读取文件名：{source_str}")));
        };
        let base_target = target_dir.join(name);
        let key = base_target.to_string_lossy().to_lowercase();
        let exists = base_target.exists() || planned_targets.contains(&key);
        let mut target = base_target.clone();
        let mut replace = false;
        let mut skip = false;
        if exists {
            let decision = request
                .decisions
                .get(source_str)
                .cloned()
                .unwrap_or_else(|| default_conflict.clone());
            match decision.as_str() {
                "replace" => {
                    replace = true;
                    replaced_any = true;
                }
                "skip" => skip = true,
                _ => {
                    target = unique_against(&base_target, &planned_targets);
                }
            }
        }
        if !skip {
            planned_targets.insert(target.to_string_lossy().to_lowercase());
            let (files, bytes) = scan_tree(&source);
            total_files += files;
            total_bytes += bytes;
        }
        plan.push(PlanItem {
            source,
            target,
            replace,
            skip,
        });
    }

    let ctx = OpCtx {
        app: app.clone(),
        job_id: job_id.to_string(),
        op: op.to_string(),
        cancel,
        paused,
        total_files,
        total_bytes,
        done_files: AtomicU64::new(0),
        done_bytes: AtomicU64::new(0),
        last_emit: Mutex::new(Instant::now()),
    };
    ctx.emit("", true);

    let mut undo_entries: Vec<FbUndoEntry> = Vec::new();
    let mut affected = 0usize;
    for item in &plan {
        if item.skip {
            continue;
        }
        ctx.wait_if_paused();
        if ctx.cancelled() {
            return Err(OpAbort::Cancelled);
        }
        if item.replace && item.target.exists() {
            let meta = std::fs::symlink_metadata(&item.target)
                .map_err(|e| OpAbort::Failed(format!("读取目标失败：{e}")))?;
            if meta.is_dir() {
                std::fs::remove_dir_all(&item.target).map_err(|e| {
                    OpAbort::Failed(format!("替换目录失败 {}：{e}", item.target.display()))
                })?;
            } else {
                remove_file_force(&item.target).map_err(|e| {
                    OpAbort::Failed(format!("替换文件失败 {}：{e}", item.target.display()))
                })?;
            }
        }
        if op == "copy" {
            let meta = std::fs::symlink_metadata(&item.source)
                .map_err(|e| OpAbort::Failed(format!("读取源失败：{e}")))?;
            if meta.is_dir() {
                copy_dir_recursive(&ctx, &item.source, &item.target)?;
            } else {
                copy_file_with_progress(&ctx, &item.source, &item.target)?;
                ctx.finish_file(&item.source.to_string_lossy());
            }
            undo_entries.push(FbUndoEntry {
                from: None,
                to: item.target.to_string_lossy().to_string(),
            });
        } else {
            move_entry(&ctx, &item.source, &item.target)?;
            undo_entries.push(FbUndoEntry {
                from: Some(item.source.to_string_lossy().to_string()),
                to: item.target.to_string_lossy().to_string(),
            });
        }
        affected += 1;
    }

    let undo = if replaced_any || undo_entries.is_empty() {
        None
    } else {
        Some(FbUndo {
            kind: if op == "copy" {
                "delete_created".to_string()
            } else {
                "move_back".to_string()
            },
            entries: undo_entries,
        })
    };
    Ok((undo, affected))
}

fn unique_against(base: &Path, planned: &HashSet<String>) -> PathBuf {
    let parent = base.parent().unwrap_or_else(|| Path::new(""));
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let extension = base.extension().and_then(|s| s.to_str());
    let mut counter = 1u32;
    loop {
        let new_name = match extension {
            Some(ext) => format!("{stem} ({counter}).{ext}"),
            None => format!("{stem} ({counter})"),
        };
        let candidate = parent.join(new_name);
        if !candidate.exists() && !planned.contains(&candidate.to_string_lossy().to_lowercase()) {
            return candidate;
        }
        counter = counter.saturating_add(1);
        if counter > 100_000 {
            return candidate;
        }
    }
}

// ---------------------------------------------------------------------------
// 删除任务（回收站 / 永久）
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbDeleteRequest {
    pub paths: Vec<String>,
    #[serde(default)]
    pub permanent: bool,
}

#[tauri::command]
pub async fn fb_delete_start(
    app: AppHandle,
    request: FbDeleteRequest,
) -> Result<FbJobStarted, String> {
    if request.paths.is_empty() {
        return Err("没有要删除的文件".into());
    }
    let job_id = uuid::Uuid::new_v4().to_string();
    let flags = register_job(&job_id);
    let worker_job_id = job_id.clone();
    let app_handle = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let op = if request.permanent {
            "delete_permanent"
        } else {
            "delete"
        };
        let result = run_delete_worker(&app_handle, &worker_job_id, op, &request, flags);
        let (ok, cancelled, message, affected) = match result {
            Ok(count) => (true, false, None, count),
            Err(OpAbort::Cancelled) => (false, true, Some("操作已取消".to_string()), 0),
            Err(OpAbort::Failed(message)) => (false, false, Some(message), 0),
        };
        let done = FbOpDoneEvent {
            job_id: worker_job_id.clone(),
            op: op.to_string(),
            ok,
            cancelled,
            message,
            undo: None,
            affected,
        };
        let _ = app_handle.emit(OP_DONE_EVENT, done);
        unregister_job(&worker_job_id);
    });

    Ok(FbJobStarted { job_id })
}

fn run_delete_worker(
    app: &AppHandle,
    job_id: &str,
    op: &str,
    request: &FbDeleteRequest,
    flags: JobFlags,
) -> Result<usize, OpAbort> {
    let cancel = flags.cancel;
    let paused = flags.paused;
    let paths: Vec<PathBuf> = request.paths.iter().map(PathBuf::from).collect();
    if !request.permanent {
        // 回收站：一次 Shell 操作处理全部路径
        let ctx = OpCtx {
            app: app.clone(),
            job_id: job_id.to_string(),
            op: op.to_string(),
            cancel,
            paused: paused.clone(),
            total_files: paths.len() as u64,
            total_bytes: 0,
            done_files: AtomicU64::new(0),
            done_bytes: AtomicU64::new(0),
            last_emit: Mutex::new(Instant::now()),
        };
        ctx.emit("", true);
        #[cfg(windows)]
        {
            recycle_paths(&paths).map_err(OpAbort::Failed)?;
            for _ in 0..paths.len() {
                ctx.done_files.fetch_add(1, AtomicOrdering::Relaxed);
            }
            ctx.emit("", true);
            return Ok(paths.len());
        }
        #[cfg(not(windows))]
        {
            let _ = &ctx;
            return Err(OpAbort::Failed("当前系统不支持回收站".into()));
        }
    }

    let mut files: Vec<PathBuf> = Vec::new();
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut total_bytes = 0u64;
    for path in &paths {
        collect_for_delete(path, &mut files, &mut dirs, &mut total_bytes);
    }
    dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));

    let ctx = OpCtx {
        app: app.clone(),
        job_id: job_id.to_string(),
        op: op.to_string(),
        cancel,
        paused,
        total_files: files.len() as u64,
        total_bytes,
        done_files: AtomicU64::new(0),
        done_bytes: AtomicU64::new(0),
        last_emit: Mutex::new(Instant::now()),
    };
    ctx.emit("", true);

    for file in &files {
        ctx.wait_if_paused();
        if ctx.cancelled() {
            return Err(OpAbort::Cancelled);
        }
        let len = std::fs::symlink_metadata(file)
            .map(|m| m.len())
            .unwrap_or(0);
        remove_file_force(file)
            .map_err(|e| OpAbort::Failed(format!("删除失败 {}：{e}", file.display())))?;
        ctx.add_bytes(len);
        ctx.finish_file(&file.to_string_lossy());
    }
    for dir in &dirs {
        if ctx.cancelled() {
            return Err(OpAbort::Cancelled);
        }
        let _ = std::fs::remove_dir(dir);
    }
    Ok(paths.len())
}

fn collect_for_delete(
    root: &Path,
    files: &mut Vec<PathBuf>,
    dirs: &mut Vec<PathBuf>,
    bytes: &mut u64,
) {
    let Ok(meta) = std::fs::symlink_metadata(root) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        *bytes += meta.len();
        files.push(root.to_path_buf());
        return;
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        dirs.push(dir.clone());
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if ft.is_dir() && !ft.is_symlink() {
                stack.push(path);
            } else {
                if let Ok(meta) = std::fs::symlink_metadata(&path) {
                    *bytes += meta.len();
                }
                files.push(path);
            }
        }
    }
}

#[cfg(windows)]
fn recycle_paths(paths: &[PathBuf]) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName, FOF_ALLOWUNDO,
        FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
    };

    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = init.is_ok();
        let result = (|| -> Result<(), String> {
            let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)
                .map_err(|e| format!("回收站初始化失败：{e}"))?;
            operation
                .SetOperationFlags(FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI)
                .map_err(|e| format!("回收站设置失败：{e}"))?;
            for path in paths {
                let wide: Vec<u16> = shell_path_string(path)
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let item: IShellItem =
                    SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wide.as_ptr()), None)
                        .map_err(|e| format!("无法访问 {}：{e}", path.display()))?;
                operation
                    .DeleteItem(&item, None)
                    .map_err(|e| format!("删除到回收站失败 {}：{e}", path.display()))?;
            }
            operation
                .PerformOperations()
                .map_err(|e| format!("回收站操作失败：{e}"))?;
            let aborted = operation
                .GetAnyOperationsAborted()
                .map(|flag| flag.as_bool())
                .unwrap_or(false);
            if aborted {
                return Err("回收站操作已中止".into());
            }
            Ok(())
        })();
        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

#[tauri::command]
pub async fn fb_op_cancel(request: FbCancelRequest) -> Result<bool, String> {
    let guard = lock_jobs();
    if let Some(flags) = guard.get(&request.job_id) {
        flags.cancel.store(true, AtomicOrdering::Relaxed);
        flags.paused.store(false, AtomicOrdering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn fb_op_pause(request: FbPauseRequest) -> Result<bool, String> {
    let guard = lock_jobs();
    if let Some(flags) = guard.get(&request.job_id) {
        flags.paused.store(request.paused, AtomicOrdering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbCancelRequest {
    pub job_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbPauseRequest {
    pub job_id: String,
    pub paused: bool,
}

// ---------------------------------------------------------------------------
// 属性 / 文件夹大小
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbPropertiesRequest {
    pub path: String,
    #[serde(default)]
    pub hash: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbProperties {
    pub path: String,
    pub name: String,
    pub is_directory: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub created_ms: i64,
    pub modified_ms: i64,
    pub accessed_ms: i64,
    pub is_readonly: bool,
    pub is_hidden: bool,
    pub extension: Option<String>,
    pub link_target: Option<String>,
    pub sha256: Option<String>,
}

fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path).map_err(|e| format!("打开文件失败：{e}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; COPY_BUFFER_BYTES];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|e| format!("读取失败：{e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[tauri::command]
pub async fn fb_properties(request: FbPropertiesRequest) -> Result<FbProperties, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&request.path);
        let link_meta =
            std::fs::symlink_metadata(&path).map_err(|e| format!("无法读取属性：{e}"))?;
        let is_symlink = link_meta.file_type().is_symlink();
        let meta = if is_symlink {
            std::fs::metadata(&path).unwrap_or(link_meta)
        } else {
            link_meta
        };
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string());
        let is_directory = meta.is_dir();
        let extension = if is_directory {
            None
        } else {
            path.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase())
        };
        let link_target = if is_symlink {
            std::fs::read_link(&path)
                .ok()
                .map(|p| p.to_string_lossy().to_string())
        } else {
            None
        };
        let sha256 = if request.hash && !is_directory && meta.is_file() {
            sha256_file(&path).ok()
        } else {
            None
        };
        Ok(FbProperties {
            path: path.to_string_lossy().to_string(),
            name,
            is_directory,
            is_symlink,
            size: meta.len(),
            created_ms: metadata_ms(&meta, "created"),
            modified_ms: metadata_ms(&meta, "modified"),
            accessed_ms: metadata_ms(&meta, "accessed"),
            is_readonly: meta.permissions().readonly(),
            is_hidden: false,
            extension,
            link_target,
            sha256,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbPathRequest {
    pub path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbFolderSize {
    pub bytes: u64,
    pub files: u64,
    pub dirs: u64,
}

#[tauri::command]
pub async fn fb_folder_size(request: FbPathRequest) -> Result<FbFolderSize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(&request.path);
        let meta = std::fs::metadata(&root).map_err(|e| format!("无法访问：{e}"))?;
        if !meta.is_dir() {
            return Ok(FbFolderSize {
                bytes: meta.len(),
                files: 1,
                dirs: 0,
            });
        }
        let mut bytes = 0u64;
        let mut files = 0u64;
        let mut dirs = 0u64;
        let mut stack = vec![root];
        while let Some(dir) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                if ft.is_dir() {
                    dirs += 1;
                    stack.push(entry.path());
                } else if let Ok(meta) = entry.metadata() {
                    files += 1;
                    bytes += meta.len();
                }
            }
        }
        Ok(FbFolderSize { bytes, files, dirs })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// 缩略图（图片解码 + Windows 系统缩略图）
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbThumbnailRequest {
    pub path: String,
    #[serde(default)]
    pub size: Option<u32>,
}

fn thumbs_dir(path_manager: &PathManager) -> PathBuf {
    path_manager.user_data_dir().join("file-browser-thumbs")
}

fn image_thumbnail(path: &Path, size: u32) -> Option<image::DynamicImage> {
    let (width, height) = image::image_dimensions(path).ok()?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_THUMB_SOURCE_PIXELS {
        return None;
    }
    let img = image::open(path).ok()?;
    Some(img.thumbnail(size, size))
}

#[tauri::command]
pub async fn fb_thumbnail(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    request: FbThumbnailRequest,
) -> Result<Option<String>, String> {
    let size = request.size.unwrap_or(256).clamp(32, 1024);
    let cache_dir = thumbs_dir(path_manager.inner());
    let path = PathBuf::from(&request.path);
    let Ok(meta) = std::fs::metadata(&path) else {
        return Ok(None);
    };
    if !meta.is_file() && !meta.is_dir() {
        return Ok(None);
    }
    let modified_ms = metadata_ms(&meta, "modified");
    let key_source = format!(
        "{}|{}|{}|{}|{}",
        path.to_string_lossy(),
        size,
        modified_ms,
        meta.len(),
        THUMB_VERSION
    );
    let digest = {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(key_source.as_bytes());
        hex::encode(hasher.finalize())
    };
    let cached = cache_dir.join(format!("{}.png", &digest[..32]));
    if cached.exists() {
        return Ok(Some(cached.to_string_lossy().to_string()));
    }

    tauri::async_runtime::spawn_blocking(move || -> Option<String> {
        if let Some(parent) = cached.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let thumb = if path.is_dir() {
            folder_collage_thumbnail(&path, size).or_else(|| shell_thumbnail_image(&path, size))
        } else {
            image_thumbnail(&path, size).or_else(|| shell_thumbnail_image(&path, size))
        };
        let thumb = thumb?;
        let temp = cached.with_extension(format!("tmp{}.png", std::process::id()));
        thumb
            .save_with_format(&temp, image::ImageFormat::Png)
            .ok()?;
        if std::fs::rename(&temp, &cached).is_err() {
            let _ = std::fs::remove_file(&temp);
            return None;
        }
        Some(cached.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())
}

fn folder_collage_thumbnail(dir: &Path, size: u32) -> Option<image::DynamicImage> {
    const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"];
    let mut images: Vec<PathBuf> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if IMAGE_EXTS.contains(&ext.as_str()) {
                images.push(path);
                if images.len() >= 4 {
                    break;
                }
            }
        }
    }
    if images.is_empty() {
        return None;
    }
    images.sort();
    let canvas_size = size.max(64);
    let mut canvas =
        image::RgbaImage::from_pixel(canvas_size, canvas_size, image::Rgba([0, 0, 0, 0]));
    if images.len() == 1 {
        let thumb = image_thumbnail(&images[0], canvas_size.saturating_sub(8))?.to_rgba8();
        let x = i64::from((canvas_size.saturating_sub(thumb.width())) / 2);
        let y = i64::from((canvas_size.saturating_sub(thumb.height())) / 2);
        image::imageops::overlay(&mut canvas, &thumb, x, y);
        return Some(image::DynamicImage::ImageRgba8(canvas));
    }
    let cell = canvas_size / 2;
    let gap = (canvas_size / 32).max(2);
    let inner = cell.saturating_sub(gap);
    for (index, image_path) in images.iter().take(4).enumerate() {
        let Some(thumb) = image_thumbnail(image_path, inner) else {
            continue;
        };
        let rgba = thumb.to_rgba8();
        let col = (index % 2) as u32;
        let row = (index / 2) as u32;
        let ox = col * cell + gap / 2 + inner.saturating_sub(rgba.width()) / 2;
        let oy = row * cell + gap / 2 + inner.saturating_sub(rgba.height()) / 2;
        image::imageops::overlay(&mut canvas, &rgba, i64::from(ox), i64::from(oy));
    }
    Some(image::DynamicImage::ImageRgba8(canvas))
}

#[cfg(windows)]
fn shell_thumbnail_image(path: &Path, size: u32) -> Option<image::DynamicImage> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC,
        BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK,
        SIIGBF_THUMBNAILONLY,
    };

    unsafe fn hbitmap_to_image(hbitmap: HBITMAP) -> Option<image::DynamicImage> {
        let mut bitmap = BITMAP::default();
        let got = GetObjectW(
            HGDIOBJ(hbitmap.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bitmap as *mut BITMAP as *mut std::ffi::c_void),
        );
        if got == 0 {
            return None;
        }
        let width = u32::try_from(bitmap.bmWidth).ok()?;
        let height = u32::try_from(bitmap.bmHeight).ok()?;
        if width == 0 || height == 0 || width > 4096 || height > 4096 {
            return None;
        }
        let screen_dc = GetDC(None);
        if screen_dc.0.is_null() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: i32::try_from(width).ok()?,
                biHeight: -i32::try_from(height).ok()?,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: 0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buffer = vec![0u8; (width as usize) * (height as usize) * 4];
        let lines = GetDIBits(
            mem_dc,
            hbitmap,
            0,
            height,
            Some(buffer.as_mut_ptr() as *mut std::ffi::c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        if lines == 0 {
            return None;
        }
        let mut has_alpha = false;
        for pixel in buffer.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            if pixel[3] != 0 {
                has_alpha = true;
            }
        }
        if !has_alpha {
            for pixel in buffer.chunks_exact_mut(4) {
                pixel[3] = 255;
            }
        }
        image::RgbaImage::from_raw(width, height, buffer).map(image::DynamicImage::ImageRgba8)
    }

    let wide: Vec<u16> = shell_path_string(path)
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = init.is_ok();
        let result = (|| -> Option<image::DynamicImage> {
            let factory: IShellItemImageFactory = SHCreateItemFromParsingName::<
                _,
                _,
                IShellItemImageFactory,
            >(PCWSTR(wide.as_ptr()), None)
            .ok()?;
            let hbitmap = factory
                .GetImage(
                    SIZE {
                        cx: i32::try_from(size).unwrap_or(256),
                        cy: i32::try_from(size).unwrap_or(256),
                    },
                    SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK,
                )
                .ok()?;
            let image = hbitmap_to_image(hbitmap);
            let _ = DeleteObject(HGDIOBJ(hbitmap.0));
            image
        })();
        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(windows))]
fn shell_thumbnail_image(_path: &Path, _size: u32) -> Option<image::DynamicImage> {
    None
}

#[tauri::command]
pub async fn fb_open_with(request: FbPathRequest) -> Result<(), String> {
    let path = PathBuf::from(&request.path);
    if !path.exists() {
        return Err("文件不存在".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("rundll32.exe")
            .arg("shell32.dll,OpenAs_RunDLL")
            .arg(shell_path_string(&path))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开“打开方式”对话框：{e}"))
    }
    #[cfg(not(windows))]
    {
        Err("仅 Windows 支持打开方式选择".into())
    }
}

#[tauri::command]
pub async fn fb_open_recycle_bin() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg("shell:RecycleBinFolder")
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开回收站：{e}"))
    }
    #[cfg(not(windows))]
    {
        Err("仅 Windows 支持回收站".into())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRunCommandRequest {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
}

/// 运行用户自定义命令（外部程序/脚本），参数与占位符由前端展开。
#[tauri::command]
pub async fn fb_run_command(request: FbRunCommandRequest) -> Result<(), String> {
    let program = request.program.trim().to_string();
    if program.is_empty() {
        return Err("命令为空".into());
    }
    let mut command = std::process::Command::new(&program);
    command.args(&request.args);
    if let Some(cwd) = request.cwd.filter(|value| !value.trim().is_empty()) {
        let dir = PathBuf::from(cwd);
        if dir.is_dir() {
            command.current_dir(dir);
        }
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("启动命令失败：{e}"))
}

// ---------------------------------------------------------------------------
// 内联单测
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_name_rejects_illegal() {
        assert!(validate_name("").is_err());
        assert!(validate_name("a/b").is_err());
        assert!(validate_name("a:b").is_err());
        assert!(validate_name("CON").is_err());
        assert!(validate_name("com1.txt").is_err());
        assert!(validate_name("trailing.").is_err());
        assert_eq!(validate_name("  hello.txt ").unwrap(), "hello.txt");
    }

    #[test]
    fn natural_order_sorts_numbers() {
        let mut names = vec!["file10.txt", "file2.txt", "file1.txt"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, vec!["file1.txt", "file2.txt", "file10.txt"]);
    }

    #[test]
    fn sort_entries_puts_dirs_first_and_respects_direction() {
        let entry = |name: &str, is_directory: bool, size: u64, modified_ms: i64| FbEntry {
            name: name.to_string(),
            path: name.to_string(),
            is_directory,
            is_symlink: false,
            is_hidden: false,
            is_readonly: false,
            size,
            modified_ms,
            created_ms: 0,
            extension: None,
        };
        let mut entries = vec![
            entry("b.txt", false, 10, 5),
            entry("a_dir", true, 0, 1),
            entry("a.txt", false, 30, 2),
        ];
        sort_entries(&mut entries, "size", "desc");
        assert_eq!(entries[0].name, "a_dir");
        assert_eq!(entries[1].name, "a.txt");
        assert_eq!(entries[2].name, "b.txt");
    }

    #[test]
    fn unique_against_avoids_existing_and_planned() {
        let base = Path::new("C:\\definitely\\not\\existing\\report.txt");
        let candidate = unique_against(base, &HashSet::new());
        assert!(candidate.to_string_lossy().ends_with("report (1).txt"));
    }
}
