//! 内置看图系统（image-studio）桌面 API。
//!
//! P0 仅提供：默认相册（应用自有目录 `<data>/album`）与目录图片列表。
//! 只做目录枚举与 stat，不解码整图（尺寸由前端图片加载后读取）。
//! 后续 P1/P2 的缩略图缓存、图库索引、编辑落盘等在同一模块扩展。

use ai00_x_core::infrastructure::PathManager;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

/// 首期可展示的图片扩展名（WebView2 可直接渲染的格式）。
const IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFileEntry {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub modified_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFolderListing {
    pub dir: String,
    pub name: String,
    pub parent: Option<String>,
    pub images: Vec<ImageFileEntry>,
}

fn album_dir(path_manager: &PathManager) -> PathBuf {
    path_manager.user_data_dir().join("album")
}

fn list_folder(dir: &Path) -> Result<ImageFolderListing, String> {
    let canonical = std::fs::canonicalize(dir).map_err(|e| format!("无法访问目录：{e}"))?;
    if !canonical.is_dir() {
        return Err("路径不是目录".into());
    }
    let entries = std::fs::read_dir(&canonical).map_err(|e| format!("无法读取目录：{e}"))?;
    let mut images = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(ext) = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
        else {
            continue;
        };
        if !IMAGE_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| i64::try_from(d.as_millis()).ok())
            .unwrap_or(0);
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        images.push(ImageFileEntry {
            path: path.to_string_lossy().to_string(),
            name,
            ext,
            size: meta.len(),
            modified_ms,
        });
    }
    images.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let parent = canonical.parent().map(|p| p.to_string_lossy().to_string());
    Ok(ImageFolderListing {
        dir: canonical.to_string_lossy().to_string(),
        name,
        parent,
        images,
    })
}

/// 打开默认相册：应用自有目录 `<data>/album`（不存在则创建），返回目录内图片。
#[tauri::command]
pub async fn image_studio_open_album(
    path_manager: tauri::State<'_, Arc<PathManager>>,
) -> Result<ImageFolderListing, String> {
    let dir = album_dir(path_manager.inner());
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建相册目录：{e}"))?;
        list_folder(&dir)
    })
    .await
    .map_err(|_| "相册读取失败".to_string())?
}

/// 列出指定目录内的图片（按文件名排序）。
#[tauri::command]
pub async fn image_studio_list_folder(path: String) -> Result<ImageFolderListing, String> {
    let dir = PathBuf::from(path);
    tokio::task::spawn_blocking(move || list_folder(&dir))
        .await
        .map_err(|_| "目录读取失败".to_string())?
}

/// 打开任意路径：目录 → 列出该目录；文件 → 列出所在目录（由前端定位该文件）。
#[tauri::command]
pub async fn image_studio_open_path(path: String) -> Result<ImageFolderListing, String> {
    let target = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&target).map_err(|e| format!("无法访问路径：{e}"))?;
        if meta.is_dir() {
            list_folder(&target)
        } else {
            let parent = target.parent().ok_or("无法定位文件所在目录")?.to_path_buf();
            list_folder(&parent)
        }
    })
    .await
    .map_err(|_| "打开失败".to_string())?
}
