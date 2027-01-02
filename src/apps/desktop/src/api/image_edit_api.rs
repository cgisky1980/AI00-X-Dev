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

// ---------------------------------------------------------------------------
// 基础编辑（P3-2）：裁剪 / 旋转 / 翻转 / 缩放 / 调色 / 锐化
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ResizeSpec {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AdjustSpec {
    /// -100..100
    pub brightness: f32,
    /// -100..100
    pub contrast: f32,
    /// -100..100
    pub saturation: f32,
    /// -180..180 度
    pub hue: f32,
    /// 0.1..3.0（1 为不变，>1 提亮，<1 压暗；0 视为 1）
    pub gamma: f32,
    /// 0..100
    pub sharpen: f32,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct EditRequest {
    pub path: String,
    pub destination: String,
    #[serde(default)]
    pub overwrite: Option<bool>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub quality: Option<u8>,
    #[serde(default)]
    pub crop: Option<CropRect>,
    /// 顺时针旋转角度（取 90 的倍数：90 / 180 / 270）
    #[serde(default)]
    pub rotate: Option<i32>,
    #[serde(default)]
    pub flip_horizontal: Option<bool>,
    #[serde(default)]
    pub flip_vertical: Option<bool>,
    #[serde(default)]
    pub resize: Option<ResizeSpec>,
    #[serde(default)]
    pub adjust: Option<AdjustSpec>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditResult {
    pub destination: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub output_bytes: u64,
}

fn to_u8(value: f32) -> u8 {
    value.clamp(0.0, 255.0).round() as u8
}

fn rgb_to_hsv(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let delta = max - min;
    let h = if delta <= f32::EPSILON {
        0.0
    } else if (max - r).abs() < f32::EPSILON {
        60.0 * (((g - b) / delta) % 6.0)
    } else if (max - g).abs() < f32::EPSILON {
        60.0 * ((b - r) / delta + 2.0)
    } else {
        60.0 * ((r - g) / delta + 4.0)
    };
    let s = if max <= f32::EPSILON {
        0.0
    } else {
        delta / max
    };
    (if h < 0.0 { h + 360.0 } else { h }, s, max / 255.0)
}

fn hsv_to_rgb(h: f32, s: f32, v: f32) -> (f32, f32, f32) {
    let h = h.rem_euclid(360.0);
    let c = v * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = v - c;
    let (r, g, b) = match (h / 60.0) as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    ((r + m) * 255.0, (g + m) * 255.0, (b + m) * 255.0)
}

fn apply_adjust(img: DynamicImage, spec: &AdjustSpec) -> DynamicImage {
    let brightness = spec.brightness.clamp(-100.0, 100.0) / 100.0 * 255.0;
    let contrast = 1.0 + spec.contrast.clamp(-100.0, 100.0) / 100.0;
    let saturation = (1.0 + spec.saturation.clamp(-100.0, 100.0) / 100.0).max(0.0);
    let hue = spec.hue.clamp(-180.0, 180.0);
    let gamma = if spec.gamma > 0.0 {
        spec.gamma.clamp(0.1, 3.0)
    } else {
        1.0
    };
    let sharpen = spec.sharpen.clamp(0.0, 100.0) / 100.0;
    let has_color = brightness.abs() > f32::EPSILON
        || (contrast - 1.0).abs() > 1e-3
        || (saturation - 1.0).abs() > 1e-3
        || hue.abs() > 0.01
        || (gamma - 1.0).abs() > 1e-3;

    let mut rgba = img.to_rgba8();
    if has_color {
        let gamma_inv = 1.0 / gamma;
        for px in rgba.pixels_mut() {
            let [r8, g8, b8, a] = px.0;
            let mut r = f32::from(r8);
            let mut g = f32::from(g8);
            let mut b = f32::from(b8);
            r += brightness;
            g += brightness;
            b += brightness;
            r = (r - 128.0) * contrast + 128.0;
            g = (g - 128.0) * contrast + 128.0;
            b = (b - 128.0) * contrast + 128.0;
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            r = luma + (r - luma) * saturation;
            g = luma + (g - luma) * saturation;
            b = luma + (b - luma) * saturation;
            if hue.abs() > 0.01 {
                let (h, s, v) = rgb_to_hsv(
                    r.clamp(0.0, 255.0),
                    g.clamp(0.0, 255.0),
                    b.clamp(0.0, 255.0),
                );
                let (nr, ng, nb) = hsv_to_rgb(h + hue, s, v);
                r = nr;
                g = ng;
                b = nb;
            }
            r = 255.0 * (r.clamp(0.0, 255.0) / 255.0).powf(gamma_inv);
            g = 255.0 * (g.clamp(0.0, 255.0) / 255.0).powf(gamma_inv);
            b = 255.0 * (b.clamp(0.0, 255.0) / 255.0).powf(gamma_inv);
            px.0 = [to_u8(r), to_u8(g), to_u8(b), a];
        }
    }
    if sharpen > 0.0 {
        let (w, h) = rgba.dimensions();
        let src = rgba.clone();
        let amount = sharpen * 1.5;
        for y in 0..h {
            for x in 0..w {
                let center = src.get_pixel(x, y).0;
                let left = src.get_pixel(x.saturating_sub(1), y).0;
                let right = src.get_pixel((x + 1).min(w - 1), y).0;
                let up = src.get_pixel(x, y.saturating_sub(1)).0;
                let down = src.get_pixel(x, (y + 1).min(h - 1)).0;
                let mut out = [0u8; 3];
                for c in 0..3 {
                    let v = f32::from(center[c]) * (1.0 + 4.0 * amount)
                        - amount
                            * (f32::from(left[c])
                                + f32::from(right[c])
                                + f32::from(up[c])
                                + f32::from(down[c]));
                    out[c] = to_u8(v);
                }
                rgba.put_pixel(x, y, image::Rgba([out[0], out[1], out[2], center[3]]));
            }
        }
    }
    DynamicImage::ImageRgba8(rgba)
}

fn apply_edit(request: &EditRequest) -> Result<EditResult, String> {
    let source = PathBuf::from(&request.path);
    if !source.is_file() {
        return Err("源文件不存在".into());
    }
    let destination = PathBuf::from(&request.destination);
    if destination.as_os_str().is_empty() {
        return Err("缺少输出路径".into());
    }
    let overwrite = request.overwrite.unwrap_or(false);
    if destination.exists() && !overwrite {
        return Err("目标文件已存在".into());
    }
    let format = resolve_format(request.format.as_deref(), &destination)?;
    let mut img = decode_image(&source)?;

    if let Some(crop) = request.crop {
        let (w, h) = (img.width(), img.height());
        if crop.width == 0 || crop.height == 0 || crop.x >= w || crop.y >= h {
            return Err("裁剪区域无效".into());
        }
        let cw = crop.width.min(w - crop.x);
        let ch = crop.height.min(h - crop.y);
        img = img.crop_imm(crop.x, crop.y, cw, ch);
    }
    img = match request.rotate.unwrap_or(0).rem_euclid(360) {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };
    if request.flip_horizontal.unwrap_or(false) {
        img = img.fliph();
    }
    if request.flip_vertical.unwrap_or(false) {
        img = img.flipv();
    }
    if let Some(resize) = request.resize {
        let width = resize.width.max(1);
        let height = resize.height.max(1);
        if width != img.width() || height != img.height() {
            img = img.resize_exact(width, height, image::imageops::FilterType::Lanczos3);
        }
    }
    if let Some(adjust) = request.adjust {
        img = apply_adjust(img, &adjust);
    }

    let (bytes, width, height) = encode_image(img, format, request.quality.unwrap_or(92))?;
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
    Ok(EditResult {
        destination: destination.to_string_lossy().to_string(),
        format: format.to_string(),
        width,
        height,
        output_bytes: u64::try_from(bytes.len()).unwrap_or(0),
    })
}

/// 应用基础编辑并另存（顺序：裁剪 → 旋转 → 翻转 → 缩放 → 调色/锐化 → 编码）。
#[tauri::command]
pub async fn image_studio_edit_apply(request: EditRequest) -> Result<EditResult, String> {
    tokio::task::spawn_blocking(move || apply_edit(&request))
        .await
        .map_err(|_| "编辑失败".to_string())?
}
