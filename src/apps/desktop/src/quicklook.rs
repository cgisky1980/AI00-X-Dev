//! 桌面 QuickLook：文件探测（类型 / 文本首段 / 图片尺寸）、图片缩略图、桌面重命名、
//! 剪贴板截图落盘、用系统默认程序打开。
//!
//! 服务于 underlay 桌面文件专区与 overlay QuickLook 浮层；非 Windows 也可编译，
//! 只有「打开文件」在非 Windows 返回错误。

use base64::Engine;
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};

const TEXT_PREVIEW_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLookProbe {
    pub path: String,
    pub name: String,
    /// image | svg | video | audio | pdf | font | archive | code | text | unknown
    pub kind: String,
    pub size: u64,
    pub text: Option<String>,
    pub truncated: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

fn extension_of(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

fn classify(ext: &str) -> &'static str {
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "ico" | "tif" | "tiff" | "avif"
        | "heic" => "image",
        "svg" => "svg",
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "m4v" | "wmv" | "flv" => "video",
        "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "wma" | "opus" => "audio",
        "pdf" => "pdf",
        "ttf" | "otf" | "woff" | "woff2" => "font",
        "zip" | "rar" | "7z" | "tar" | "tgz" | "gz" | "bz2" | "xz" => "archive",
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "json" | "jsonc" | "toml" | "yaml"
        | "yml" | "html" | "htm" | "css" | "scss" | "less" | "md" | "markdown" | "py" | "sh"
        | "bash" | "ps1" | "bat" | "cmd" | "c" | "cc" | "cpp" | "h" | "hpp" | "java" | "go"
        | "rb" | "php" | "sql" | "xml" | "ini" | "cfg" | "conf" | "vue" | "svelte" => "code",
        "txt" | "log" | "csv" | "tsv" | "rtf" | "nfo" => "text",
        _ => "unknown",
    }
}

fn read_text_preview(path: &Path, size: u64) -> Result<(String, bool), String> {
    let file = std::fs::File::open(path).map_err(|e| format!("open failed: {e}"))?;
    let mut buffer = Vec::new();
    let mut limited = file.take(TEXT_PREVIEW_BYTES as u64);
    limited
        .read_to_end(&mut buffer)
        .map_err(|e| format!("read failed: {e}"))?;
    let truncated = size > TEXT_PREVIEW_BYTES as u64;
    let text = String::from_utf8_lossy(&buffer)
        .trim_start_matches('\u{feff}')
        .to_string();
    Ok((text, truncated))
}

/// 探测文件：类型、大小、文本/代码首段（≤256KB 截断）、图片尺寸。
#[tauri::command]
pub fn quicklook_probe(path: String) -> Result<QuickLookProbe, String> {
    let file_path = PathBuf::from(&path);
    let metadata = std::fs::metadata(&file_path).map_err(|e| format!("无法读取文件信息：{e}"))?;
    if metadata.is_dir() {
        return Err("目录不支持预览".into());
    }
    let ext = extension_of(&file_path);
    let kind = classify(&ext);
    let size = metadata.len();
    let name = file_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_string();
    let mut text = None;
    let mut truncated = false;
    if matches!(kind, "text" | "code") {
        let (content, cut) = read_text_preview(&file_path, size)?;
        text = Some(content);
        truncated = cut;
    }
    let (width, height) = if kind == "image" {
        match image::image_dimensions(&file_path) {
            Ok((w, h)) => (Some(w), Some(h)),
            Err(_) => (None, None),
        }
    } else {
        (None, None)
    };
    Ok(QuickLookProbe {
        path,
        name,
        kind: kind.to_string(),
        size,
        text,
        truncated,
        width,
        height,
    })
}

#[tauri::command]
pub async fn file_context_menu(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    if !cfg!(windows)
        || !matches!(window.label(), "files" | "underlays")
        || !std::path::Path::new(&path).is_absolute()
        || path.contains('\0')
    {
        return Err("当前窗口或路径不支持系统菜单".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let status = std::env::current_exe()
            .and_then(|exe| {
                std::process::Command::new(exe)
                    .arg("--file-menu")
                    .arg(path)
                    .status()
            })
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("无法显示系统菜单或执行操作".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 图片缩略图（png / jpeg；其他格式返回 None，由前端直接用原图 / 图标兜底）。
#[tauri::command]
pub fn quicklook_thumbnail(path: String, max_size: u32) -> Result<Option<String>, String> {
    let file_path = PathBuf::from(&path);
    let ext = extension_of(&file_path);
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg") {
        return Ok(None);
    }
    let Ok(img) = image::open(&file_path) else {
        return Ok(None);
    };
    let limit = max_size.max(32);
    let (w, h) = (img.width(), img.height());
    let thumb = if w > limit || h > limit {
        let scale = limit as f32 / w.max(h) as f32;
        img.thumbnail(
            ((w as f32 * scale).round() as u32).max(1),
            ((h as f32 * scale).round() as u32).max(1),
        )
    } else {
        img
    };
    let mut bytes = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut bytes);
    thumb
        .write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| format!("encode failed: {e}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(format!("data:image/png;base64,{encoded}")))
}

fn validate_file_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("文件名不能为空".into());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("非法文件名".into());
    }
    if trimmed.chars().any(|c| {
        matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
    }) {
        return Err("文件名包含非法字符".into());
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err("文件名不能以空格或点结尾".into());
    }
    Ok(trimmed.to_string())
}

/// 同目录重命名桌面文件；返回新路径。
#[tauri::command]
pub fn desktop_file_rename(path: String, new_name: String) -> Result<String, String> {
    let source = PathBuf::from(&path);
    let name = validate_file_name(&new_name)?;
    let parent = source
        .parent()
        .ok_or_else(|| "无法定位所在目录".to_string())?;
    let target = parent.join(&name);
    if target == source {
        return Ok(path);
    }
    if target.exists() {
        return Err("目标名称已存在".into());
    }
    std::fs::rename(&source, &target).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// 把剪贴板图片（PNG/JPEG 的 base64，可带 data URL 前缀）保存到桌面 `截图_yyyyMMdd_HHmmss.png`。
#[tauri::command]
pub fn desktop_save_clipboard_image(data_base64: String) -> Result<String, String> {
    let payload = data_base64
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(&data_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|e| format!("图片数据无效：{e}"))?;
    if bytes.is_empty() {
        return Err("剪贴板没有图片".into());
    }
    let desktop = dirs::desktop_dir().ok_or_else(|| "找不到桌面目录".to_string())?;
    std::fs::create_dir_all(&desktop).map_err(|e| format!("创建桌面目录失败：{e}"))?;
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
    let mut target = desktop.join(format!("截图_{stamp}.png"));
    let mut suffix = 1u32;
    while target.exists() {
        target = desktop.join(format!("截图_{stamp}_{suffix}.png"));
        suffix += 1;
    }
    std::fs::write(&target, &bytes).map_err(|e| format!("保存截图失败：{e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// 用系统默认程序打开文件（QuickLook 非内置格式的兜底）。
#[tauri::command]
pub fn quicklook_open_path(path: String) -> Result<(), String> {
    open_with_default_app(&path)
}

#[cfg(target_os = "windows")]
fn open_with_default_app(path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // rundll32 url.dll,FileProtocolHandler 等价于资源管理器双击，参数经 CreateProcess
    // 传引号，不经过 cmd 解释，路径里的 & 等字符不会出问题。
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", path])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法用系统默认程序打开：{e}"))
}

#[cfg(not(target_os = "windows"))]
fn open_with_default_app(_path: &str) -> Result<(), String> {
    Err("仅 Windows 支持用系统默认程序打开".into())
}
