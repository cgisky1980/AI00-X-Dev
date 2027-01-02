//! Archive listing (entries, sizes, timestamps) without extracting.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use chrono::{NaiveDate, NaiveTime};

use super::detect::detect_format;
use super::error::{ArchiveError, ArchiveResult};
use super::safety::normalize_entry_path;
use super::types::{ArchiveEntry, ArchiveFormat, ArchiveListing};

/// List entries of an existing archive.
pub fn list_archive(path: &Path) -> ArchiveResult<ArchiveListing> {
    let metadata = fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(ArchiveError::InvalidArchive(format!(
            "not a regular file: {}",
            path.display()
        )));
    }
    let format = detect_format(path)?;
    match format {
        ArchiveFormat::Zip => list_zip(path, format),
        ArchiveFormat::Tar => {
            let file = File::open(path)?;
            list_tar(file, format, path)
        }
        ArchiveFormat::TarGz => {
            let file = File::open(path)?;
            let decoder = flate2::read::GzDecoder::new(file);
            list_tar(decoder, format, path)
        }
        ArchiveFormat::Gz => list_gz(path, format, &metadata),
    }
}

fn list_zip(path: &Path, format: ArchiveFormat) -> ArchiveResult<ArchiveListing> {
    let file = File::open(path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let mut entries = Vec::with_capacity(archive.len());
    let mut total_size = 0u64;
    let mut total_compressed = 0u64;
    for index in 0..archive.len() {
        let entry = archive.by_index(index)?;
        let is_directory = entry.is_dir();
        let size = if is_directory { 0 } else { entry.size() };
        let compressed = entry.compressed_size();
        entries.push(ArchiveEntry {
            path: normalize_entry_path(entry.name()),
            is_directory,
            size,
            compressed_size: Some(compressed),
            modified: entry.last_modified().and_then(zip_datetime_to_unix),
            encrypted: entry.encrypted(),
            is_symlink: is_symlink_mode(entry.unix_mode()),
        });
        total_size = total_size.saturating_add(size);
        total_compressed = total_compressed.saturating_add(compressed);
    }
    Ok(ArchiveListing {
        path: path.to_string_lossy().to_string(),
        format,
        entries,
        total_size,
        total_compressed_size: Some(total_compressed),
    })
}

fn list_tar<R: Read>(
    reader: R,
    format: ArchiveFormat,
    path: &Path,
) -> ArchiveResult<ArchiveListing> {
    let mut archive = tar::Archive::new(reader);
    let mut entries = Vec::new();
    let mut total_size = 0u64;
    for entry in archive.entries()? {
        let entry = entry?;
        let header = entry.header();
        let entry_type = header.entry_type();
        let is_directory = entry_type.is_dir();
        let is_symlink = entry_type.is_symlink() || entry_type.is_hard_link();
        let size = if is_directory { 0 } else { entry.size() };
        let raw_path = String::from_utf8_lossy(&entry.path_bytes()).to_string();
        let modified = header
            .mtime()
            .ok()
            .and_then(|secs| i64::try_from(secs).ok());
        entries.push(ArchiveEntry {
            path: normalize_entry_path(&raw_path),
            is_directory,
            size,
            compressed_size: None,
            modified,
            encrypted: false,
            is_symlink,
        });
        total_size = total_size.saturating_add(size);
    }
    Ok(ArchiveListing {
        path: path.to_string_lossy().to_string(),
        format,
        entries,
        total_size,
        total_compressed_size: None,
    })
}

fn list_gz(
    path: &Path,
    format: ArchiveFormat,
    metadata: &fs::Metadata,
) -> ArchiveResult<ArchiveListing> {
    let compressed = metadata.len();
    let size = read_gzip_isize(path)?.unwrap_or(0);
    let entry = ArchiveEntry {
        path: gz_output_name(path),
        is_directory: false,
        size,
        compressed_size: Some(compressed),
        modified: metadata_modified_unix(metadata),
        encrypted: false,
        is_symlink: false,
    };
    Ok(ArchiveListing {
        path: path.to_string_lossy().to_string(),
        format,
        entries: vec![entry],
        total_size: size,
        total_compressed_size: Some(compressed),
    })
}

/// Output file name when extracting a single-file `.gz` archive.
pub(crate) fn gz_output_name(path: &Path) -> String {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("archive");
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".gz") && name.len() > 3 {
        return name[..name.len() - 3].to_string();
    }
    format!("{name}.out")
}

/// Read the gzip ISIZE trailer (uncompressed size modulo 2^32).
pub(crate) fn read_gzip_isize(path: &Path) -> ArchiveResult<Option<u64>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    if len < 18 {
        return Ok(None);
    }
    file.seek(SeekFrom::End(-4))?;
    let mut buffer = [0u8; 4];
    file.read_exact(&mut buffer)?;
    Ok(Some(u64::from(u32::from_le_bytes(buffer))))
}

/// Modification time from filesystem metadata as Unix seconds.
pub(crate) fn metadata_modified_unix(metadata: &fs::Metadata) -> Option<i64> {
    let modified = metadata.modified().ok()?;
    let duration = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    i64::try_from(duration.as_secs()).ok()
}

/// Convert a ZIP DOS timestamp into Unix seconds (treated as UTC).
pub(crate) fn zip_datetime_to_unix(datetime: zip::DateTime) -> Option<i64> {
    let date = NaiveDate::from_ymd_opt(
        i32::from(datetime.year()),
        u32::from(datetime.month()),
        u32::from(datetime.day()),
    )?;
    let time = NaiveTime::from_hms_opt(
        u32::from(datetime.hour()),
        u32::from(datetime.minute()),
        u32::from(datetime.second()),
    )?;
    Some(date.and_time(time).and_utc().timestamp())
}

pub(crate) fn is_symlink_mode(mode: Option<u32>) -> bool {
    matches!(mode, Some(mode) if mode & 0o170000 == 0o120000)
}
