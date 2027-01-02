//! Codec error mapping and shared helpers for 7z / RAR / single-file formats.

use std::io::{self, Read};
use std::path::Path;

use super::error::{ArchiveError, ArchiveResult};
use super::types::ArchiveFormat;

/// Build a sevenz password from an optional plain string.
pub(crate) fn sevenz_password(password: Option<&str>) -> sevenz_rust2::Password {
    match password {
        Some(value) if !value.is_empty() => sevenz_rust2::Password::from(value),
        _ => sevenz_rust2::Password::empty(),
    }
}

pub(crate) fn map_sevenz_error(err: sevenz_rust2::Error) -> ArchiveError {
    match err {
        sevenz_rust2::Error::PasswordRequired => ArchiveError::PasswordRequired("7z".to_string()),
        sevenz_rust2::Error::MaybeBadPassword(_) => ArchiveError::InvalidPassword("7z".to_string()),
        sevenz_rust2::Error::Io(io_err, _) => ArchiveError::Io(io_err),
        sevenz_rust2::Error::FileOpen(io_err, _) => ArchiveError::Io(io_err),
        sevenz_rust2::Error::EntryLimitExceeded { max, actual } => {
            ArchiveError::LimitExceeded(format!("7z declares {actual} entries (limit {max})"))
        }
        sevenz_rust2::Error::TotalSizeLimitExceeded { max, actual } => {
            ArchiveError::LimitExceeded(format!("7z declares {actual} bytes (limit {max})"))
        }
        other => ArchiveError::InvalidArchive(format!("7z: {other}")),
    }
}

pub(crate) fn map_unrar_error(err: unrar::error::UnrarError) -> ArchiveError {
    use unrar::error::Code;
    match err.code {
        Code::BadPassword => ArchiveError::InvalidPassword("rar".to_string()),
        Code::BadData | Code::BadArchive | Code::UnknownFormat => {
            ArchiveError::InvalidArchive(format!("rar: {err}"))
        }
        Code::EOpen => ArchiveError::Io(io::Error::other(format!("rar: {err}"))),
        _ => ArchiveError::InvalidArchive(format!("rar: {err}")),
    }
}

/// Suffix stripped when extracting a single-file compressed archive.
pub(crate) fn single_file_suffix(format: ArchiveFormat) -> &'static str {
    match format {
        ArchiveFormat::Gz => ".gz",
        ArchiveFormat::Bz2 => ".bz2",
        ArchiveFormat::Xz => ".xz",
        ArchiveFormat::Zst => ".zst",
        _ => "",
    }
}

/// Output file name when extracting a single-file compressed archive.
pub(crate) fn single_file_output_name(path: &Path, suffix: &str) -> String {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("archive");
    let lower = name.to_ascii_lowercase();
    if !suffix.is_empty() && lower.ends_with(suffix) && name.len() > suffix.len() {
        return name[..name.len() - suffix.len()].to_string();
    }
    format!("{name}.out")
}

/// Read at most `max_bytes` from `reader`, reporting whether more data remained.
pub(crate) fn read_limited<R: Read + ?Sized>(
    reader: &mut R,
    max_bytes: usize,
) -> io::Result<(Vec<u8>, bool)> {
    let limit = max_bytes.saturating_add(1);
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    while buffer.len() < limit {
        let remaining = limit - buffer.len();
        let max = remaining.min(chunk.len());
        let read = reader.read(&mut chunk[..max])?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    if buffer.len() > max_bytes {
        buffer.truncate(max_bytes);
        Ok((buffer, true))
    } else {
        Ok((buffer, false))
    }
}

/// Normalize a caller-provided password: empty strings count as absent.
pub(crate) fn normalize_password(password: Option<&str>) -> Option<&str> {
    password.filter(|value| !value.is_empty())
}

/// Validate and normalize an archive entry path filter.
pub(crate) fn normalize_entry_filter(entries: Option<&[String]>) -> Option<Vec<String>> {
    entries.map(|list| {
        list.iter()
            .map(|entry| super::safety::normalize_entry_path(entry))
            .filter(|entry| !entry.is_empty())
            .collect()
    })
}

/// Whether `normalized` is selected by the filter prefixes.
pub(crate) fn filter_matches(filter: &Option<Vec<String>>, normalized: &str) -> bool {
    match filter {
        None => true,
        Some(prefixes) => prefixes
            .iter()
            .any(|prefix| super::safety::is_under_prefix(normalized, prefix)),
    }
}

/// Ensure a password is only supplied for formats that support it.
pub(crate) fn ensure_password_supported(
    format: ArchiveFormat,
    password: Option<&str>,
) -> ArchiveResult<()> {
    if normalize_password(password).is_some() && !format.supports_password() {
        return Err(ArchiveError::InvalidRequest(format!(
            "password is not supported for {}",
            format.label()
        )));
    }
    Ok(())
}
