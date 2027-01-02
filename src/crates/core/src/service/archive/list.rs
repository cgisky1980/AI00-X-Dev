//! Archive listing (entries, sizes, timestamps) without extracting.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use chrono::{NaiveDate, NaiveTime};

use super::codecs::{
    map_sevenz_error, map_unrar_error, normalize_password, sevenz_password,
    single_file_output_name, single_file_suffix,
};
use super::detect::detect_format;
use super::error::{ArchiveError, ArchiveResult};
use super::safety::normalize_entry_path;
use super::types::{ArchiveEntry, ArchiveFormat, ArchiveListing};

/// List entries of an existing archive.
pub fn list_archive(path: &Path) -> ArchiveResult<ArchiveListing> {
    list_archive_with_password(path, None)
}

/// List entries of an existing archive, unlocking encrypted headers with `password`.
pub fn list_archive_with_password(
    path: &Path,
    password: Option<&str>,
) -> ArchiveResult<ArchiveListing> {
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
        ArchiveFormat::SevenZ => list_sevenz(path, format, password),
        ArchiveFormat::Tar => {
            let file = File::open(path)?;
            list_tar(file, format, path)
        }
        ArchiveFormat::TarGz => {
            let file = File::open(path)?;
            list_tar(flate2::read::GzDecoder::new(file), format, path)
        }
        ArchiveFormat::TarBz2 => {
            let file = File::open(path)?;
            list_tar(bzip2::read::BzDecoder::new(file), format, path)
        }
        ArchiveFormat::TarXz => {
            let file = File::open(path)?;
            list_tar(lzma_rust2::XzReader::new(file, true), format, path)
        }
        ArchiveFormat::TarZst => {
            let file = File::open(path)?;
            let decoder = zstd::stream::read::Decoder::new(file)?;
            list_tar(decoder, format, path)
        }
        ArchiveFormat::Gz | ArchiveFormat::Bz2 | ArchiveFormat::Xz | ArchiveFormat::Zst => {
            list_single_file(path, format, &metadata)
        }
        ArchiveFormat::Rar => list_rar(path, format, password),
    }
}

fn list_zip(path: &Path, format: ArchiveFormat) -> ArchiveResult<ArchiveListing> {
    let file = File::open(path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let mut entries = Vec::with_capacity(archive.len());
    let mut total_size = 0u64;
    let mut total_compressed = 0u64;
    for index in 0..archive.len() {
        // Raw probe reads metadata only, so encrypted entries stay listable without a password.
        let entry = archive.by_index_raw(index)?;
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

fn list_sevenz(
    path: &Path,
    format: ArchiveFormat,
    password: Option<&str>,
) -> ArchiveResult<ArchiveListing> {
    let mut reader = sevenz_rust2::ArchiveReader::open(path, sevenz_password(password))
        .map_err(map_sevenz_error)?;
    let mut entries = Vec::new();
    let mut total_size = 0u64;
    let mut total_compressed = 0u64;
    reader
        .for_each_entries(|entry, _data| {
            let is_directory = entry.is_directory;
            let size = if is_directory { 0 } else { entry.size };
            let compressed = entry.compressed_size;
            entries.push(ArchiveEntry {
                path: normalize_entry_path(&entry.name),
                is_directory,
                size,
                compressed_size: Some(compressed),
                modified: None,
                encrypted: false,
                is_symlink: false,
            });
            total_size = total_size.saturating_add(size);
            total_compressed = total_compressed.saturating_add(compressed);
            Ok(true)
        })
        .map_err(map_sevenz_error)?;
    Ok(ArchiveListing {
        path: path.to_string_lossy().to_string(),
        format,
        entries,
        total_size,
        total_compressed_size: Some(total_compressed),
    })
}

fn list_rar(
    path: &Path,
    format: ArchiveFormat,
    password: Option<&str>,
) -> ArchiveResult<ArchiveListing> {
    let path_buf = path.to_path_buf();
    let listing = match normalize_password(password) {
        Some(pw) => unrar::Archive::with_password(&path_buf, pw).open_for_listing(),
        None => unrar::Archive::new(&path_buf).open_for_listing(),
    }
    .map_err(map_unrar_error)?;
    let mut entries = Vec::new();
    let mut total_size = 0u64;
    for item in listing {
        let header = item.map_err(map_unrar_error)?;
        let is_directory = header.is_directory();
        let size = if is_directory {
            0
        } else {
            header.unpacked_size
        };
        entries.push(ArchiveEntry {
            path: normalize_entry_path(&header.filename.to_string_lossy()),
            is_directory,
            size,
            compressed_size: None,
            modified: Some(i64::from(header.file_time)),
            encrypted: header.is_encrypted(),
            is_symlink: false,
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

fn list_single_file(
    path: &Path,
    format: ArchiveFormat,
    metadata: &fs::Metadata,
) -> ArchiveResult<ArchiveListing> {
    let compressed = metadata.len();
    let size = if format == ArchiveFormat::Gz {
        read_gzip_isize(path)?.unwrap_or(0)
    } else {
        0
    };
    let entry = ArchiveEntry {
        path: single_file_output_name(path, single_file_suffix(format)),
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
