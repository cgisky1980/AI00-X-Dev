//! Read a single archive entry into memory for previewing.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use super::codecs::{
    map_sevenz_error, map_unrar_error, normalize_password, read_limited, sevenz_password,
    single_file_output_name, single_file_suffix,
};
use super::detect::detect_format;
use super::error::{ArchiveError, ArchiveResult};
use super::safety::normalize_entry_path;
use super::types::{ArchiveEntryData, ArchiveFormat};

/// Default cap for preview reads (2 MiB).
pub const DEFAULT_ENTRY_PREVIEW_BYTES: usize = 2 * 1024 * 1024;

/// Read up to `max_bytes` of a single entry for previewing.
pub fn read_archive_entry(
    path: &Path,
    entry_path: &str,
    password: Option<&str>,
    max_bytes: usize,
) -> ArchiveResult<ArchiveEntryData> {
    let metadata = fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(ArchiveError::InvalidArchive(format!(
            "not a regular file: {}",
            path.display()
        )));
    }
    let format = detect_format(path)?;
    let wanted = normalize_entry_path(entry_path);
    let limit = max_bytes.max(1);
    match format {
        ArchiveFormat::Zip => read_zip_entry(path, &wanted, password, limit),
        ArchiveFormat::SevenZ => read_sevenz_entry(path, &wanted, password, limit),
        ArchiveFormat::Tar => {
            let file = File::open(path)?;
            read_tar_entry(file, &wanted, limit)
        }
        ArchiveFormat::TarGz => {
            let file = File::open(path)?;
            read_tar_entry(flate2::read::GzDecoder::new(file), &wanted, limit)
        }
        ArchiveFormat::TarBz2 => {
            let file = File::open(path)?;
            read_tar_entry(bzip2::read::BzDecoder::new(file), &wanted, limit)
        }
        ArchiveFormat::TarXz => {
            let file = File::open(path)?;
            read_tar_entry(lzma_rust2::XzReader::new(file, true), &wanted, limit)
        }
        ArchiveFormat::TarZst => {
            let file = File::open(path)?;
            let decoder = zstd::stream::read::Decoder::new(file)?;
            read_tar_entry(decoder, &wanted, limit)
        }
        ArchiveFormat::Gz | ArchiveFormat::Bz2 | ArchiveFormat::Xz | ArchiveFormat::Zst => {
            read_single_file_entry(path, format, &wanted, limit)
        }
        ArchiveFormat::Rar => read_rar_entry(path, &wanted, password, limit),
    }
}

fn entry_not_found(wanted: &str) -> ArchiveError {
    ArchiveError::InvalidRequest(format!("entry not found in archive: {wanted}"))
}

fn read_zip_entry(
    path: &Path,
    wanted: &str,
    password: Option<&str>,
    limit: usize,
) -> ArchiveResult<ArchiveEntryData> {
    let file = File::open(path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    for index in 0..archive.len() {
        let probe = archive.by_index_raw(index)?;
        let normalized = normalize_entry_path(probe.name());
        if normalized != wanted || probe.is_dir() {
            continue;
        }
        let encrypted = probe.encrypted();
        let declared = probe.size();
        drop(probe);
        let mut entry = if encrypted {
            let Some(pw) = normalize_password(password) else {
                return Err(ArchiveError::PasswordRequired(wanted.to_string()));
            };
            archive.by_index_decrypt(index, pw.as_bytes())?
        } else {
            archive.by_index(index)?
        };
        let (bytes, truncated) = read_limited(&mut entry, limit).map_err(|err| {
            if encrypted {
                ArchiveError::InvalidPassword(format!("zip: {err}"))
            } else {
                ArchiveError::Io(err)
            }
        })?;
        return Ok(ArchiveEntryData {
            path: wanted.to_string(),
            size: declared,
            truncated,
            bytes,
        });
    }
    Err(entry_not_found(wanted))
}

fn read_tar_entry<R: Read>(
    reader: R,
    wanted: &str,
    limit: usize,
) -> ArchiveResult<ArchiveEntryData> {
    let mut archive = tar::Archive::new(reader);
    for entry in archive.entries()? {
        let mut entry = entry?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let raw_name = String::from_utf8_lossy(&entry.path_bytes()).to_string();
        if normalize_entry_path(&raw_name) != wanted {
            continue;
        }
        let declared = entry.size();
        let (bytes, truncated) = read_limited(&mut entry, limit)?;
        return Ok(ArchiveEntryData {
            path: wanted.to_string(),
            size: declared,
            truncated,
            bytes,
        });
    }
    Err(entry_not_found(wanted))
}

fn read_sevenz_entry(
    path: &Path,
    wanted: &str,
    password: Option<&str>,
    limit: usize,
) -> ArchiveResult<ArchiveEntryData> {
    let mut reader = sevenz_rust2::ArchiveReader::open(path, sevenz_password(password))
        .map_err(map_sevenz_error)?;
    let mut found: Option<ArchiveEntryData> = None;
    let mut our_error: Option<ArchiveError> = None;
    let result = reader.for_each_entries(|entry, data| {
        if entry.is_directory || normalize_entry_path(&entry.name) != wanted {
            return Ok(true);
        }
        match read_limited(data, limit) {
            Ok((bytes, truncated)) => {
                found = Some(ArchiveEntryData {
                    path: wanted.to_string(),
                    size: entry.size,
                    truncated,
                    bytes,
                });
                Ok(false)
            }
            Err(err) => {
                our_error = Some(ArchiveError::Io(err));
                Ok(false)
            }
        }
    });
    if let Some(err) = our_error {
        return Err(err);
    }
    result.map_err(map_sevenz_error)?;
    found.ok_or_else(|| entry_not_found(wanted))
}

fn read_rar_entry(
    path: &Path,
    wanted: &str,
    password: Option<&str>,
    limit: usize,
) -> ArchiveResult<ArchiveEntryData> {
    let path_buf = path.to_path_buf();
    let archive = match normalize_password(password) {
        Some(pw) => unrar::Archive::with_password(&path_buf, pw),
        None => unrar::Archive::new(&path_buf),
    };
    let mut open = archive.open_for_processing().map_err(map_unrar_error)?;
    loop {
        let Some(header) = open.read_header().map_err(map_unrar_error)? else {
            break;
        };
        let raw_name = header.entry().filename.to_string_lossy().to_string();
        let is_dir = header.entry().is_directory();
        let declared = header.entry().unpacked_size;
        let encrypted = header.entry().is_encrypted();
        if is_dir || normalize_entry_path(&raw_name) != wanted {
            open = header.skip().map_err(map_unrar_error)?;
            continue;
        }
        if encrypted && normalize_password(password).is_none() {
            return Err(ArchiveError::PasswordRequired(wanted.to_string()));
        }
        let (mut bytes, _next) = header.read().map_err(map_unrar_error)?;
        let truncated = bytes.len() > limit;
        if truncated {
            bytes.truncate(limit);
        }
        return Ok(ArchiveEntryData {
            path: wanted.to_string(),
            size: declared,
            truncated,
            bytes,
        });
    }
    Err(entry_not_found(wanted))
}

fn read_single_file_entry(
    path: &Path,
    format: ArchiveFormat,
    wanted: &str,
    limit: usize,
) -> ArchiveResult<ArchiveEntryData> {
    let output_name = single_file_output_name(path, single_file_suffix(format));
    let normalized = normalize_entry_path(&output_name);
    if !wanted.is_empty() && wanted != normalized {
        return Err(entry_not_found(wanted));
    }
    let file = File::open(path)?;
    let (bytes, truncated) = match format {
        ArchiveFormat::Gz => read_limited(&mut flate2::read::GzDecoder::new(file), limit)?,
        ArchiveFormat::Bz2 => read_limited(&mut bzip2::read::BzDecoder::new(file), limit)?,
        ArchiveFormat::Xz => read_limited(&mut lzma_rust2::XzReader::new(file, true), limit)?,
        ArchiveFormat::Zst => read_limited(&mut zstd::stream::read::Decoder::new(file)?, limit)?,
        other => return Err(ArchiveError::UnsupportedFormat(other.label().to_string())),
    };
    Ok(ArchiveEntryData {
        path: normalized,
        size: 0,
        truncated,
        bytes,
    })
}
