//! 内置看图系统：格式转换 / 压缩 / 批量转换（P3）。
//!
//! 编码支持：JPEG（质量 1–100）、PNG（无损，质量档位映射压缩级别）、
//! WebP（无损 VP8L，通过 `image-webp`）、BMP、GIF（单帧）、ICO（≤256px）。
//! 压缩 = 质量参数 + 可选最长边限制（等比缩小）。默认不覆盖已存在文件。

use image::{DynamicImage, ImageEncoder};
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;

const EVENT_CONVERT: &str = "image-studio://convert-progress";
const MAX_DECODE_PIXELS: u64 = 120_000_000;
const MAX_ICO_EDGE: u32 = 256;

static CONVERT_RUNNING: AtomicBool = AtomicBool::new(false);
static CONVERT_CANCEL: AtomicBool = AtomicBool::new(false);

struct BoolGuard(&'static AtomicBool);

impl Drop for BoolGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertRequest {
    pub path: String,
    /// 输出完整路径（单张由保存对话框给出；批量由后端拼接）。
    pub destination: String,
    /// jpeg | png | webp | bmp | gif | ico；缺省按目标扩展名推断。
    #[serde(default)]
    pub format: Option<String>,
    /// 1–100：JPEG 质量；PNG 压缩档位；其余格式忽略。
    #[serde(default)]
    pub quality: Option<u8>,
    /// 可选最长边限制（等比缩小，用于压缩体积）。
    #[serde(default)]
    pub max_edge: Option<u32>,
    /// 目标已存在时是否覆盖（默认 false）。
    #[serde(default)]
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertResult {
    pub source: String,
    pub destination: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub source_bytes: u64,
    pub output_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchConvertRequest {
    pub paths: Vec<String>,
    pub output_dir: String,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub quality: Option<u8>,
    #[serde(default)]
    pub max_edge: Option<u32>,
    /// 输出文件名追加后缀（缺省 `_converted`，避免与源文件同名冲突）。
    #[serde(default)]
    pub name_suffix: Option<String>,
    #[serde(default)]
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertProgress {
    /// running | done | cancelled | error
    pub phase: String,
    pub total: u64,
    pub processed: u64,
    pub succeeded: u64,
    pub failed: u64,
    pub current: Option<String>,
    pub output: Option<String>,
    pub error: Option<String>,
}

fn canonical_format(name: &str) -> Option<&'static str> {
    match name
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => Some("jpeg"),
        "png" => Some("png"),
        "webp" => Some("webp"),
        "bmp" => Some("bmp"),
        "gif" => Some("gif"),
        "ico" => Some("ico"),
        _ => None,
    }
}

fn format_extension(format: &str) -> &'static str {
    match format {
        "jpeg" => "jpg",
        "png" => "png",
        "webp" => "webp",
        "bmp" => "bmp",
        "gif" => "gif",
        "ico" => "ico",
        _ => "jpg",
    }
}

fn resolve_format(
    request_format: Option<&str>,
    destination: &Path,
) -> Result<&'static str, String> {
    if let Some(fmt) = request_format.and_then(canonical_format) {
        return Ok(fmt);
    }
    destination
        .extension()
        .and_then(|ext| ext.to_str())
        .and_then(canonical_format)
        .ok_or_else(|| "不支持的目标格式（支持 JPG / PNG / WebP / BMP / GIF / ICO）".to_string())
}

fn decode_image(path: &Path) -> Result<DynamicImage, String> {
    let (width, height) =
        image::image_dimensions(path).map_err(|_| "无法读取图片尺寸".to_string())?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_DECODE_PIXELS {
        return Err("图片过大，无法转换".into());
    }
    let reader = image::io::Reader::open(path)
        .map_err(|_| "无法打开图片".to_string())?
        .with_guessed_format()
        .map_err(|_| "无法识别图片格式".to_string())?;
    reader.decode().map_err(|_| "无法解码图片".to_string())
}

fn resize_to_max_edge(img: DynamicImage, max_edge: Option<u32>) -> DynamicImage {
    let Some(limit) = max_edge.filter(|limit| *limit >= 16) else {
        return img;
    };
    let (w, h) = (img.width(), img.height());
    if w.max(h) <= limit {
        return img;
    }
    if w >= h {
        let nh = u32::try_from((u64::from(h) * u64::from(limit)) / u64::from(w))
            .unwrap_or(limit)
            .max(1);
        img.resize_exact(limit, nh, image::imageops::FilterType::Lanczos3)
    } else {
        let nw = u32::try_from((u64::from(w) * u64::from(limit)) / u64::from(h))
            .unwrap_or(limit)
            .max(1);
        img.resize_exact(nw, limit, image::imageops::FilterType::Lanczos3)
    }
}

/// 把带透明通道的图合成到白底上（JPEG / BMP 不支持透明）。
fn flatten_on_white(img: &DynamicImage) -> image::RgbImage {
    if !img.color().has_alpha() {
        return img.to_rgb8();
    }
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = image::RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let [r, g, b, a] = px.0;
        let alpha = u32::from(a);
        let blend = |c: u8| -> u8 {
            let v = (u32::from(c) * alpha + 255 * (255 - alpha) + 127) / 255;
            u8::try_from(v.min(255)).unwrap_or(255)
        };
        out.put_pixel(x, y, image::Rgb([blend(r), blend(g), blend(b)]));
    }
    out
}

fn encode_image(
    img: DynamicImage,
    format: &str,
    quality: u8,
) -> Result<(Vec<u8>, u32, u32), String> {
    let mut buf: Vec<u8> = Vec::new();
    let quality = quality.clamp(1, 100);
    match format {
        "jpeg" => {
            let rgb = flatten_on_white(&img);
            let (w, h) = rgb.dimensions();
            let mut encoder =
                image::codecs::jpeg::JpegEncoder::new_with_quality(Cursor::new(&mut buf), quality);
            encoder
                .encode(rgb.as_raw(), w, h, image::ColorType::Rgb8)
                .map_err(|e| format!("JPEG 编码失败：{e}"))?;
            Ok((buf, w, h))
        }
        "png" => {
            let rgba = img.to_rgba8();
            let (w, h) = rgba.dimensions();
            let compression = match quality {
                0..=40 => image::codecs::png::CompressionType::Fast,
                41..=80 => image::codecs::png::CompressionType::Default,
                _ => image::codecs::png::CompressionType::Best,
            };
            let encoder = image::codecs::png::PngEncoder::new_with_quality(
                Cursor::new(&mut buf),
                compression,
                image::codecs::png::FilterType::Adaptive,
            );
            encoder
                .write_image(rgba.as_raw(), w, h, image::ColorType::Rgba8)
                .map_err(|e| format!("PNG 编码失败：{e}"))?;
            Ok((buf, w, h))
        }
        "webp" => {
            // image-webp 仅提供无损 VP8L 编码（不支持有损质量档位）。
            let rgba = img.to_rgba8();
            let (w, h) = rgba.dimensions();
            image_webp::WebPEncoder::new(&mut buf)
                .encode(rgba.as_raw(), w, h, image_webp::ColorType::Rgba8)
                .map_err(|e| format!("WebP 编码失败：{e}"))?;
            Ok((buf, w, h))
        }
        "bmp" => {
            let rgb = flatten_on_white(&img);
            let (w, h) = rgb.dimensions();
            let mut encoder = image::codecs::bmp::BmpEncoder::new(&mut buf);
            encoder
                .encode(rgb.as_raw(), w, h, image::ColorType::Rgb8)
                .map_err(|e| format!("BMP 编码失败：{e}"))?;
            Ok((buf, w, h))
        }
        "gif" => {
            let rgba = img.to_rgba8();
            let (w, h) = rgba.dimensions();
            {
                let mut encoder = image::codecs::gif::GifEncoder::new(Cursor::new(&mut buf));
                encoder
                    .encode_frame(image::Frame::new(rgba))
                    .map_err(|e| format!("GIF 编码失败：{e}"))?;
            }
            Ok((buf, w, h))
        }
        "ico" => {
            let capped = resize_to_max_edge(img, Some(MAX_ICO_EDGE));
            let rgba = capped.to_rgba8();
            let (w, h) = rgba.dimensions();
            image::codecs::ico::IcoEncoder::new(Cursor::new(&mut buf))
                .write_image(rgba.as_raw(), w, h, image::ColorType::Rgba8)
                .map_err(|e| format!("ICO 编码失败：{e}"))?;
            Ok((buf, w, h))
        }
        other => Err(format!("不支持的目标格式：{other}")),
    }
}

fn convert_one(request: &ConvertRequest) -> Result<ConvertResult, String> {
    let source = PathBuf::from(&request.path);
    let destination = PathBuf::from(&request.destination);
    if !source.is_file() {
        return Err("源文件不存在".into());
    }
    let source_bytes = std::fs::metadata(&source).map(|m| m.len()).unwrap_or(0);
    let format = resolve_format(request.format.as_deref(), &destination)?;
    let overwrite = request.overwrite.unwrap_or(false);
    if destination.exists() && !overwrite {
        return Err("目标文件已存在".into());
    }
    if let (Ok(a), Ok(b)) = (
        std::fs::canonicalize(&source),
        std::fs::canonicalize(&destination),
    ) {
        if a == b {
            return Err("源文件与目标文件相同".into());
        }
    }
    let img = decode_image(&source)?;
    let img = resize_to_max_edge(img, request.max_edge);
    let (bytes, width, height) = encode_image(img, format, request.quality.unwrap_or(85))?;
    if let Some(parent) = destination.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建输出目录：{e}"))?;
        }
    }
    let tmp = destination.with_extension(format!(
        "{}tmp{}",
        destination
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!("{e}."))
            .unwrap_or_default(),
        std::process::id()
    ));
    std::fs::write(&tmp, &bytes).map_err(|e| format!("无法写入输出文件：{e}"))?;
    if let Err(err) = std::fs::rename(&tmp, &destination) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("无法保存输出文件：{err}"));
    }
    Ok(ConvertResult {
        source: source.to_string_lossy().to_string(),
        destination: destination.to_string_lossy().to_string(),
        format: format.to_string(),
        width,
        height,
        source_bytes,
        output_bytes: u64::try_from(bytes.len()).unwrap_or(0),
    })
}

/// 单张转换 / 压缩。
#[tauri::command]
pub async fn image_studio_convert(request: ConvertRequest) -> Result<ConvertResult, String> {
    tokio::task::spawn_blocking(move || convert_one(&request))
        .await
        .map_err(|_| "转换失败".to_string())?
}

fn batch_target(output_dir: &Path, source: &Path, format: &str, suffix: &str) -> PathBuf {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let ext = format_extension(format);
    output_dir.join(format!("{stem}{suffix}.{ext}"))
}

/// 批量转换 / 压缩：立即返回，进度与结果通过 `image-studio://convert-progress` 广播。
#[tauri::command]
pub async fn image_studio_batch_convert(
    app: tauri::AppHandle,
    request: BatchConvertRequest,
) -> Result<(), String> {
    if CONVERT_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有转换任务进行中".into());
    }
    CONVERT_CANCEL.store(false, Ordering::SeqCst);
    std::thread::spawn(move || {
        let _guard = BoolGuard(&CONVERT_RUNNING);
        let mut emit = |progress: &ConvertProgress| {
            let _ = app.emit(EVENT_CONVERT, progress);
        };
        if let Err(err) = run_batch_convert(&request, &mut emit) {
            let _ = app.emit(
                EVENT_CONVERT,
                &ConvertProgress {
                    phase: "error".into(),
                    total: 0,
                    processed: 0,
                    succeeded: 0,
                    failed: 0,
                    current: None,
                    output: None,
                    error: Some(err),
                },
            );
        }
    });
    Ok(())
}

fn run_batch_convert(
    request: &BatchConvertRequest,
    emit: &mut dyn FnMut(&ConvertProgress),
) -> Result<(), String> {
    if request.paths.is_empty() {
        return Err("没有可转换的图片".into());
    }
    let output_dir = PathBuf::from(&request.output_dir);
    if output_dir.as_os_str().is_empty() {
        return Err("缺少输出目录".into());
    }
    std::fs::create_dir_all(&output_dir).map_err(|e| format!("无法创建输出目录：{e}"))?;
    let format = resolve_format(
        request.format.as_deref(),
        &output_dir.join(format!("out.{}", format_extension("jpeg"))),
    )?;
    let suffix = request.name_suffix.as_deref().unwrap_or("_converted");
    let overwrite = request.overwrite.unwrap_or(false);
    let total = u64::try_from(request.paths.len()).unwrap_or(u64::MAX);
    let mut progress = ConvertProgress {
        phase: "running".into(),
        total,
        processed: 0,
        succeeded: 0,
        failed: 0,
        current: None,
        output: None,
        error: None,
    };
    emit(&progress);

    for path in &request.paths {
        if CONVERT_CANCEL.load(Ordering::SeqCst) {
            break;
        }
        let source = PathBuf::from(path);
        let destination = batch_target(&output_dir, &source, format, suffix);
        progress.current = Some(path.clone());
        let single = ConvertRequest {
            path: path.clone(),
            destination: destination.to_string_lossy().to_string(),
            format: Some(format.to_string()),
            quality: request.quality,
            max_edge: request.max_edge,
            overwrite: Some(overwrite),
        };
        match convert_one(&single) {
            Ok(result) => {
                progress.succeeded += 1;
                progress.output = Some(result.destination);
            }
            Err(_) => progress.failed += 1,
        }
        progress.processed += 1;
        emit(&progress);
    }

    progress.phase = if CONVERT_CANCEL.load(Ordering::SeqCst) {
        "cancelled".into()
    } else {
        "done".into()
    };
    progress.current = None;
    emit(&progress);
    Ok(())
}

#[tauri::command]
pub fn image_studio_cancel_convert() {
    CONVERT_CANCEL.store(true, Ordering::SeqCst);
}
