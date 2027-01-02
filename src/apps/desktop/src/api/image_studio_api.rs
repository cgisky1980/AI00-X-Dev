//! 内置看图系统（image-studio）桌面 API。
//!
//! 提供：默认相册（应用自有目录 `<data>/album`）、目录图片/子目录列表、
//! 任意路径打开、缩略图磁盘缓存（`<data>/image-thumbs`）、基础元数据与直方图。
//! 后续 P2/P3 的图库索引、向量编码、编辑落盘等在同一模块扩展。

use ai00_x_core::infrastructure::PathManager;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

/// 首期可展示的图片扩展名（WebView2 可直接渲染的格式）。
const IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif",
];

/// 缩略图缓存版本（算法/尺寸语义变更时递增，使旧缓存自然失效）。
const THUMB_VERSION: &str = "v1";
/// 超过该像素数的源图不做缩略图（避免解码超大图占用大量内存）。
const MAX_THUMB_SOURCE_PIXELS: u64 = 64_000_000;
/// 直方图分箱数。
const HISTOGRAM_BINS: usize = 32;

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
pub struct FolderEntry {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFolderListing {
    pub dir: String,
    pub name: String,
    pub parent: Option<String>,
    pub folders: Vec<FolderEntry>,
    pub images: Vec<ImageFileEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageHistogram {
    pub red: Vec<u32>,
    pub green: Vec<u32>,
    pub blue: Vec<u32>,
    pub luma: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetadata {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub modified_ms: i64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_alpha: Option<bool>,
    pub average_color: Option<[u8; 3]>,
    pub histogram: Option<ImageHistogram>,
}

fn album_dir(path_manager: &PathManager) -> PathBuf {
    path_manager.user_data_dir().join("album")
}

fn thumbs_dir(path_manager: &PathManager) -> PathBuf {
    path_manager.user_data_dir().join("image-thumbs")
}

fn modified_ms_of(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn is_hidden_name(name: &str) -> bool {
    name.starts_with('.') || name.starts_with('$')
}

fn list_folder(dir: &Path) -> Result<ImageFolderListing, String> {
    let canonical = std::fs::canonicalize(dir).map_err(|e| format!("无法访问目录：{e}"))?;
    if !canonical.is_dir() {
        return Err("路径不是目录".into());
    }
    let entries = std::fs::read_dir(&canonical).map_err(|e| format!("无法读取目录：{e}"))?;
    let mut images = Vec::new();
    let mut folders = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        if name.is_empty() || is_hidden_name(&name) {
            continue;
        }
        if meta.is_dir() {
            folders.push(FolderEntry {
                path: path.to_string_lossy().to_string(),
                name,
            });
            continue;
        }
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
        images.push(ImageFileEntry {
            path: path.to_string_lossy().to_string(),
            name,
            ext,
            size: meta.len(),
            modified_ms: modified_ms_of(&meta),
        });
    }
    images.sort_by_key(|item| item.name.to_lowercase());
    folders.sort_by_key(|item| item.name.to_lowercase());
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
        folders,
        images,
    })
}

fn thumb_key(path: &Path, size: u32, mtime_ms: i64, file_size: u64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(THUMB_VERSION.as_bytes());
    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(mtime_ms.to_le_bytes());
    hasher.update(file_size.to_le_bytes());
    hasher.update(size.to_le_bytes());
    format!("{:x}", hasher.finalize())
}

fn thumb_targets(dir: &Path, key: &str) -> (PathBuf, PathBuf) {
    let base = dir.join(&key[..2]);
    (
        base.join(format!("{key}.jpg")),
        base.join(format!("{key}.png")),
    )
}

/// 生成或复用缩略图缓存，返回缓存文件路径。
fn ensure_thumb(dir: &Path, source: &Path, size: u32) -> Result<PathBuf, String> {
    let meta = std::fs::metadata(source).map_err(|e| format!("无法读取文件信息：{e}"))?;
    if !meta.is_file() {
        return Err("不是文件".into());
    }
    let mtime_ms = modified_ms_of(&meta);
    let key = thumb_key(source, size, mtime_ms, meta.len());
    let (jpg_target, png_target) = thumb_targets(dir, &key);
    if jpg_target.is_file() {
        return Ok(jpg_target);
    }
    if png_target.is_file() {
        return Ok(png_target);
    }
    let (width, height) =
        image::image_dimensions(source).map_err(|_| "无法读取图片尺寸".to_string())?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_THUMB_SOURCE_PIXELS {
        return Err("图片过大，跳过缩略图".into());
    }
    let reader = image::io::Reader::open(source)
        .map_err(|_| "无法打开图片".to_string())?
        .with_guessed_format()
        .map_err(|_| "无法识别图片格式".to_string())?;
    let img = reader.decode().map_err(|_| "无法解码图片".to_string())?;
    let has_alpha = img.color().has_alpha();
    let thumb = img.thumbnail(size, size);
    let shard_dir = jpg_target.parent().ok_or("缩略图目录无效")?;
    std::fs::create_dir_all(shard_dir).map_err(|e| format!("无法创建缩略图目录：{e}"))?;
    let target = if has_alpha { &png_target } else { &jpg_target };
    let tmp = target.with_extension(format!("tmp{}", std::process::id()));
    let write_result = if has_alpha {
        thumb
            .save_with_format(&tmp, image::ImageFormat::Png)
            .map_err(|e| format!("无法写入缩略图：{e}"))
    } else {
        let rgb = thumb.to_rgb8();
        let file = std::fs::File::create(&tmp).map_err(|e| format!("无法创建缩略图：{e}"))?;
        let mut writer = std::io::BufWriter::new(file);
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 82);
        encoder
            .encode(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                image::ColorType::Rgb8,
            )
            .map_err(|e| format!("无法编码缩略图：{e}"))
    };
    if let Err(err) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    std::fs::rename(&tmp, target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("无法保存缩略图：{e}")
    })?;
    Ok(target.clone())
}

fn compute_histogram(img: &image::DynamicImage) -> (ImageHistogram, [u8; 3]) {
    let rgb = img.to_rgb8();
    let mut red = vec![0u32; HISTOGRAM_BINS];
    let mut green = vec![0u32; HISTOGRAM_BINS];
    let mut blue = vec![0u32; HISTOGRAM_BINS];
    let mut luma = vec![0u32; HISTOGRAM_BINS];
    let mut sum_r: u64 = 0;
    let mut sum_g: u64 = 0;
    let mut sum_b: u64 = 0;
    let mut count: u64 = 0;
    for px in rgb.pixels() {
        let [r, g, b] = px.0;
        red[(usize::from(r) * HISTOGRAM_BINS) >> 8] += 1;
        green[(usize::from(g) * HISTOGRAM_BINS) >> 8] += 1;
        blue[(usize::from(b) * HISTOGRAM_BINS) >> 8] += 1;
        let y = (299 * u32::from(r) + 587 * u32::from(g) + 114 * u32::from(b)) / 1000;
        luma[(usize::try_from(y).unwrap_or(0) * HISTOGRAM_BINS) >> 8] += 1;
        sum_r += u64::from(r);
        sum_g += u64::from(g);
        sum_b += u64::from(b);
        count += 1;
    }
    let average = [
        sum_r
            .checked_div(count)
            .and_then(|v| u8::try_from(v).ok())
            .unwrap_or(0),
        sum_g
            .checked_div(count)
            .and_then(|v| u8::try_from(v).ok())
            .unwrap_or(0),
        sum_b
            .checked_div(count)
            .and_then(|v| u8::try_from(v).ok())
            .unwrap_or(0),
    ];
    (
        ImageHistogram {
            red,
            green,
            blue,
            luma,
        },
        average,
    )
}

/// 打开默认相册：应用自有目录 `<data>/album`（不存在则创建），返回目录内容。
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

/// 列出指定目录内的图片与子目录（按名称排序）。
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

/// 获取/生成缩略图缓存路径（尺寸 64–1024，按最长边缩放）。
#[tauri::command]
pub async fn image_studio_thumb(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    path: String,
    size: u32,
) -> Result<String, String> {
    let dir = thumbs_dir(path_manager.inner());
    let size = size.clamp(64, 1024);
    tokio::task::spawn_blocking(move || {
        ensure_thumb(&dir, Path::new(&path), size).map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|_| "缩略图生成失败".to_string())?
}

/// 基础元数据 + 直方图（基于缩略图缓存计算，避免反复解码大图）。
#[tauri::command]
pub async fn image_studio_metadata(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    path: String,
) -> Result<ImageMetadata, String> {
    let dir = thumbs_dir(path_manager.inner());
    tokio::task::spawn_blocking(move || {
        let source = PathBuf::from(&path);
        let meta = std::fs::metadata(&source).map_err(|e| format!("无法读取文件信息：{e}"))?;
        if !meta.is_file() {
            return Err("不是文件".into());
        }
        let ext = source
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        let name = source
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        let (width, height) = image::image_dimensions(&source)
            .map(|(w, h)| (Some(w), Some(h)))
            .unwrap_or((None, None));
        let (has_alpha, average_color, histogram) = match ensure_thumb(&dir, &source, 256)
            .ok()
            .and_then(|thumb_path| image::open(thumb_path).ok())
        {
            Some(thumb) => {
                let has_alpha = Some(thumb.color().has_alpha());
                let (histogram, average) = compute_histogram(&thumb);
                (has_alpha, Some(average), Some(histogram))
            }
            None => (None, None, None),
        };
        Ok(ImageMetadata {
            path,
            name,
            ext,
            size: meta.len(),
            modified_ms: modified_ms_of(&meta),
            width,
            height,
            has_alpha,
            average_color,
            histogram,
        })
    })
    .await
    .map_err(|_| "元数据读取失败".to_string())?
}
