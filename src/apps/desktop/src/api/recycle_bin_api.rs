//! 回收站页面后端：直接解析各盘 `$Recycle.Bin\<SID>\$I*` 元数据文件与对应 `$R*` 数据，
//! 提供列表、恢复到原位置、永久删除单项与清空回收站。
//!
//! `$I` 文件格式：
//! - v1：8 字节版本（=1）+ 8 字节原大小 + 8 字节删除时间（FILETIME）+ UTF-16LE 原始路径（以 0 结尾）
//! - v2（Win10 1903+）：版本（=2）+ 大小 + 删除时间 + 4 字节路径字符数 + UTF-16LE 原始路径

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRecycleItem {
    /// `$I` 元数据文件完整路径（作为条目唯一标识）。
    pub id: String,
    pub name: String,
    pub original_path: String,
    pub deleted_ms: i64,
    pub size: u64,
    pub is_directory: bool,
    pub exists: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRecycleRequest {
    pub ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRecycleError {
    pub path: String,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbRecycleOutcome {
    pub done: Vec<String>,
    pub failed: Vec<FbRecycleError>,
}

fn utf16le_to_string(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

fn filetime_to_unix_ms(filetime: i64) -> i64 {
    if filetime <= 0 {
        return 0;
    }
    // FILETIME：自 1601-01-01 起的 100ns 计数；Unix 纪元偏移 11644473600 秒。
    filetime / 10_000 - 11_644_473_600_000
}

/// 解析 `$I` 文件内容，返回（删除时间 ms，原始路径）。
fn parse_recycle_info(data: &[u8]) -> Option<(i64, String)> {
    if data.len() < 24 {
        return None;
    }
    let version = i64::from_le_bytes(data[0..8].try_into().ok()?);
    let filetime = i64::from_le_bytes(data[16..24].try_into().ok()?);
    let deleted_ms = filetime_to_unix_ms(filetime);
    let original = if version >= 2 {
        if data.len() < 28 {
            return None;
        }
        let len = u32::from_le_bytes(data[24..28].try_into().ok()?) as usize;
        let start: usize = 28;
        let end = start.checked_add(len.checked_mul(2)?)?;
        if data.len() < end {
            return None;
        }
        utf16le_to_string(&data[start..end])
    } else {
        let mut end = data.len();
        let mut index = 24;
        while index + 1 < data.len() {
            if data[index] == 0 && data[index + 1] == 0 {
                end = index;
                break;
            }
            index += 2;
        }
        utf16le_to_string(&data[24..end])
    };
    let original = original.trim_end_matches('\0').to_string();
    if original.is_empty() {
        return None;
    }
    Some((deleted_ms, original))
}

fn normalize_separators(path: &str) -> String {
    path.replace('/', "\\")
}

#[cfg(windows)]
fn file_name_of(path: &str) -> String {
    path.trim_end_matches(['\\', '/'])
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
        .to_string()
}

/// 若目标已存在，生成 `name (1).ext` 形式的不冲突路径。
fn unique_target(target: &Path) -> PathBuf {
    if !target.exists() {
        return target.to_path_buf();
    }
    let parent = target.parent().map(Path::to_path_buf).unwrap_or_default();
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    let (stem, extension) = match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name.as_str(), ""),
    };
    for counter in 1..10_000 {
        let candidate = parent.join(format!("{stem} ({counter}){extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(format!("{stem} (copy){extension}"))
}

fn clear_readonly(path: &Path) {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = std::fs::set_permissions(path, perms);
        }
    }
}

fn force_remove_path(path: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        let entries = std::fs::read_dir(path).map_err(|e| e.to_string())?;
        for entry in entries.flatten() {
            force_remove_path(&entry.path())?;
        }
        clear_readonly(path);
        std::fs::remove_dir(path).map_err(|e| e.to_string())
    } else {
        clear_readonly(path);
        std::fs::remove_file(path).map_err(|e| e.to_string())
    }
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        std::fs::create_dir_all(target).map_err(|e| e.to_string())?;
        for entry in std::fs::read_dir(source)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            copy_tree(&entry.path(), &target.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(source, target)
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

fn list_recycle_items() -> Vec<FbRecycleItem> {
    let mut items: Vec<FbRecycleItem> = Vec::new();
    #[cfg(windows)]
    {
        for letter in b'A'..=b'Z' {
            let bin = PathBuf::from(format!("{}:\\$Recycle.Bin", char::from(letter)));
            if !bin.is_dir() {
                continue;
            }
            let Ok(sids) = std::fs::read_dir(&bin) else {
                continue;
            };
            for sid in sids.flatten() {
                let sid_path = sid.path();
                if !sid_path.is_dir() {
                    continue;
                }
                let Ok(files) = std::fs::read_dir(&sid_path) else {
                    continue;
                };
                for file in files.flatten() {
                    let file_name = file.file_name().to_string_lossy().to_string();
                    let lower = file_name.to_lowercase();
                    if !lower.starts_with("$i") || file_name.len() < 3 {
                        continue;
                    }
                    let info_path = file.path();
                    let Ok(data) = std::fs::read(&info_path) else {
                        continue;
                    };
                    let Some((deleted_ms, original)) = parse_recycle_info(&data) else {
                        continue;
                    };
                    let original_path = normalize_separators(&original);
                    let data_path = sid_path.join(format!("$R{}", &file_name[2..]));
                    let meta = std::fs::metadata(&data_path).ok();
                    let exists = meta.is_some();
                    let is_directory = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                    let size = meta
                        .as_ref()
                        .map(|m| if m.is_dir() { 0 } else { m.len() })
                        .unwrap_or(0);
                    items.push(FbRecycleItem {
                        id: normalize_separators(&info_path.to_string_lossy()),
                        name: file_name_of(&original_path),
                        original_path,
                        deleted_ms,
                        size,
                        is_directory,
                        exists,
                    });
                }
            }
        }
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.deleted_ms));
    items
}

fn data_path_of(info_path: &Path) -> Result<PathBuf, String> {
    let file_name = info_path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .ok_or_else(|| "无效的回收站记录".to_string())?;
    if !file_name.to_lowercase().starts_with("$i") || file_name.len() < 3 {
        return Err("无效的回收站记录".into());
    }
    Ok(info_path.with_file_name(format!("$R{}", &file_name[2..])))
}

fn restore_item(id: &str) -> Result<String, String> {
    let info_path = PathBuf::from(id);
    if !info_path.is_file() {
        return Err("回收站记录不存在".into());
    }
    let data = std::fs::read(&info_path).map_err(|e| format!("无法读取回收站记录：{e}"))?;
    let (_, original) =
        parse_recycle_info(&data).ok_or_else(|| "无法解析回收站记录".to_string())?;
    let data_path = data_path_of(&info_path)?;
    if !data_path.exists() {
        return Err("回收站中的数据已不存在".into());
    }
    let target = unique_target(Path::new(&normalize_separators(&original)));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建原目录：{e}"))?;
    }
    if std::fs::rename(&data_path, &target).is_err() {
        copy_tree(&data_path, &target)?;
        force_remove_path(&data_path)?;
    }
    let _ = std::fs::remove_file(&info_path);
    Ok(normalize_separators(&target.to_string_lossy()))
}

fn delete_item(id: &str) -> Result<(), String> {
    let info_path = PathBuf::from(id);
    if !info_path.is_file() {
        return Err("回收站记录不存在".into());
    }
    let data_path = data_path_of(&info_path)?;
    if data_path.exists() {
        force_remove_path(&data_path)?;
    }
    let _ = std::fs::remove_file(&info_path);
    Ok(())
}

#[tauri::command]
pub async fn fb_recycle_list() -> Result<Vec<FbRecycleItem>, String> {
    tauri::async_runtime::spawn_blocking(list_recycle_items)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fb_recycle_restore(request: FbRecycleRequest) -> Result<FbRecycleOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut done = Vec::new();
        let mut failed = Vec::new();
        for id in &request.ids {
            match restore_item(id) {
                Ok(target) => done.push(target),
                Err(message) => failed.push(FbRecycleError {
                    path: id.clone(),
                    message,
                }),
            }
        }
        FbRecycleOutcome { done, failed }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fb_recycle_delete(request: FbRecycleRequest) -> Result<FbRecycleOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut done = Vec::new();
        let mut failed = Vec::new();
        for id in &request.ids {
            match delete_item(id) {
                Ok(()) => done.push(id.clone()),
                Err(message) => failed.push(FbRecycleError {
                    path: id.clone(),
                    message,
                }),
            }
        }
        FbRecycleOutcome { done, failed }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fb_recycle_empty() -> Result<FbRecycleOutcome, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let items = list_recycle_items();
        let mut done = Vec::new();
        let mut failed = Vec::new();
        for item in items {
            match delete_item(&item.id) {
                Ok(()) => done.push(item.id),
                Err(message) => failed.push(FbRecycleError {
                    path: item.id,
                    message,
                }),
            }
        }
        FbRecycleOutcome { done, failed }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_v1(original: &str) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(&1i64.to_le_bytes());
        data.extend_from_slice(&123u64.to_le_bytes());
        // 2027-01-02 00:00:00 UTC 左右的任意 FILETIME
        data.extend_from_slice(&134_000_000_000_000_000i64.to_le_bytes());
        for unit in original.encode_utf16() {
            data.extend_from_slice(&unit.to_le_bytes());
        }
        data.extend_from_slice(&0u16.to_le_bytes());
        data
    }

    fn make_v2(original: &str) -> Vec<u8> {
        let units: Vec<u16> = original.encode_utf16().collect();
        let mut data = Vec::new();
        data.extend_from_slice(&2i64.to_le_bytes());
        data.extend_from_slice(&123u64.to_le_bytes());
        data.extend_from_slice(&134_000_000_000_000_000i64.to_le_bytes());
        data.extend_from_slice(&(units.len() as u32).to_le_bytes());
        for unit in units {
            data.extend_from_slice(&unit.to_le_bytes());
        }
        data
    }

    #[test]
    fn parse_recycle_info_reads_v1_and_v2_paths() {
        let v1 = parse_recycle_info(&make_v1("C:\\Users\\demo\\note.txt")).unwrap();
        assert_eq!(v1.1, "C:\\Users\\demo\\note.txt");
        assert!(v1.0 > 0);
        let v2 = parse_recycle_info(&make_v2("D:\\资料\\报告.docx")).unwrap();
        assert_eq!(v2.1, "D:\\资料\\报告.docx");
        assert!(parse_recycle_info(&[0u8; 8]).is_none());
    }

    #[test]
    fn unique_target_appends_counter() {
        let dir = std::env::temp_dir().join(format!("ai00x-recycle-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let existing = dir.join("report.txt");
        let _ = std::fs::write(&existing, b"x");
        let candidate = unique_target(&existing);
        assert_eq!(
            candidate.file_name().unwrap().to_string_lossy(),
            "report (1).txt"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
