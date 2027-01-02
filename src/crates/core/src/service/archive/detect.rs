//! Archive format detection from magic bytes with extension fallback.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use super::error::{ArchiveError, ArchiveResult};
use super::types::ArchiveFormat;

const ZIP_MAGICS: [&[u8]; 3] = [b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"];
const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];
const TAR_USTAR_OFFSET: usize = 257;
const TAR_MAGIC: &[u8] = b"ustar";

/// Detect an existing archive's format from its content, falling back to the file extension.
pub fn detect_format(path: &Path) -> ArchiveResult<ArchiveFormat> {
    if let Some(format) = detect_format_from_magic(path)? {
        return Ok(format);
    }
    ArchiveFormat::from_extension(path).ok_or_else(|| {
        let display_name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string());
        ArchiveError::UnsupportedFormat(display_name)
    })
}

/// Detect the archive format implied by an output file name.
pub fn detect_format_for_destination(path: &Path) -> ArchiveResult<ArchiveFormat> {
    ArchiveFormat::from_extension(path)
        .ok_or_else(|| ArchiveError::UnsupportedFormat(path.to_string_lossy().to_string()))
}

fn detect_format_from_magic(path: &Path) -> ArchiveResult<Option<ArchiveFormat>> {
    let mut file = File::open(path)?;
    let mut head = [0u8; 512];
    let read = read_up_to(&mut file, &mut head)?;
    let bytes = &head[..read];
    if bytes.is_empty() {
        return Ok(None);
    }
    if ZIP_MAGICS.iter().any(|magic| bytes.starts_with(magic)) {
        return Ok(Some(ArchiveFormat::Zip));
    }
    if bytes.starts_with(&GZIP_MAGIC) {
        // Peek into the gzip payload: a tar stream carries the "ustar" magic at offset 257.
        file.seek(SeekFrom::Start(0))?;
        let mut decoder = flate2::read::GzDecoder::new(file);
        let mut inner = [0u8; 512];
        let inner_read = read_up_to(&mut decoder, &mut inner)?;
        let is_tar = has_tar_magic(&inner[..inner_read]);
        return Ok(Some(if is_tar {
            ArchiveFormat::TarGz
        } else {
            ArchiveFormat::Gz
        }));
    }
    if has_tar_magic(bytes) {
        return Ok(Some(ArchiveFormat::Tar));
    }
    Ok(None)
}

fn has_tar_magic(bytes: &[u8]) -> bool {
    let end = TAR_USTAR_OFFSET + TAR_MAGIC.len();
    bytes.len() >= end && &bytes[TAR_USTAR_OFFSET..end] == TAR_MAGIC
}

/// Read until `buf` is full or EOF, retrying on interrupted reads.
pub(crate) fn read_up_to<R: Read>(reader: &mut R, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        match reader.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(read) => total += read,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
    Ok(total)
}
