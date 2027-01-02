//! Shared types for the archive service.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::path::PathBuf;

/// Archive container formats supported by the service.
///
/// `Rar` is extract-only (listing + extraction, no creation).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveFormat {
    Zip,
    #[serde(rename = "7z")]
    SevenZ,
    Tar,
    TarGz,
    TarBz2,
    TarXz,
    TarZst,
    Gz,
    Bz2,
    Xz,
    Zst,
    Rar,
}

impl ArchiveFormat {
    /// Stable lowercase label used in logs and API payloads.
    pub fn label(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::SevenZ => "7z",
            Self::Tar => "tar",
            Self::TarGz => "tar.gz",
            Self::TarBz2 => "tar.bz2",
            Self::TarXz => "tar.xz",
            Self::TarZst => "tar.zst",
            Self::Gz => "gz",
            Self::Bz2 => "bz2",
            Self::Xz => "xz",
            Self::Zst => "zst",
            Self::Rar => "rar",
        }
    }

    /// Extension-based detection (used for output paths and as a fallback).
    pub fn from_extension(path: &Path) -> Option<Self> {
        let name = path.file_name()?.to_str()?.to_ascii_lowercase();
        if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
            Some(Self::TarGz)
        } else if name.ends_with(".tar.bz2") || name.ends_with(".tbz2") || name.ends_with(".tbz") {
            Some(Self::TarBz2)
        } else if name.ends_with(".tar.xz") || name.ends_with(".txz") {
            Some(Self::TarXz)
        } else if name.ends_with(".tar.zst") || name.ends_with(".tzst") {
            Some(Self::TarZst)
        } else if name.ends_with(".tar") {
            Some(Self::Tar)
        } else if name.ends_with(".zip") {
            Some(Self::Zip)
        } else if name.ends_with(".7z") {
            Some(Self::SevenZ)
        } else if name.ends_with(".rar") {
            Some(Self::Rar)
        } else if name.ends_with(".gz") {
            Some(Self::Gz)
        } else if name.ends_with(".bz2") {
            Some(Self::Bz2)
        } else if name.ends_with(".xz") {
            Some(Self::Xz)
        } else if name.ends_with(".zst") {
            Some(Self::Zst)
        } else {
            None
        }
    }

    /// Single-file compression formats (no directory tree inside).
    pub fn is_single_file(self) -> bool {
        matches!(self, Self::Gz | Self::Bz2 | Self::Xz | Self::Zst)
    }

    /// Formats that can be listed/extracted but not created.
    pub fn is_extract_only(self) -> bool {
        matches!(self, Self::Rar)
    }

    /// Formats whose entries can be password-encrypted.
    pub fn supports_password(self) -> bool {
        matches!(self, Self::Zip | Self::SevenZ | Self::Rar)
    }
}

/// One entry inside an archive listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    /// Normalized entry path using `/` separators.
    pub path: String,
    pub is_directory: bool,
    /// Uncompressed size in bytes (0 when unknown or for directories).
    pub size: u64,
    /// Compressed size when the container records it.
    pub compressed_size: Option<u64>,
    /// Modification time as Unix seconds when available.
    pub modified: Option<i64>,
    pub encrypted: bool,
    pub is_symlink: bool,
}

/// Result of listing an archive without extracting it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListing {
    pub path: String,
    pub format: ArchiveFormat,
    pub entries: Vec<ArchiveEntry>,
    pub total_size: u64,
    pub total_compressed_size: Option<u64>,
}

/// Raw bytes of a single entry read for previewing.
#[derive(Debug, Clone)]
pub struct ArchiveEntryData {
    pub path: String,
    pub size: u64,
    pub truncated: bool,
    pub bytes: Vec<u8>,
}

/// How to handle a destination path that already exists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    /// Keep the existing file and pick `name (1).ext`, `name (2).ext`, ...
    #[default]
    Rename,
    /// Replace the existing file.
    Overwrite,
    /// Leave the existing file untouched and skip the new entry.
    Skip,
}

/// Safety limits applied while extracting.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ArchiveLimits {
    /// Maximum number of entries processed.
    pub max_entries: usize,
    /// Maximum total bytes written across the whole extraction.
    pub max_total_bytes: u64,
    /// Maximum bytes written for a single file.
    pub max_file_bytes: u64,
    /// Maximum declared uncompressed/compressed ratio for a single entry.
    pub max_compression_ratio: f64,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_entries: 100_000,
            max_total_bytes: 16 * 1024 * 1024 * 1024,
            max_file_bytes: 8 * 1024 * 1024 * 1024,
            max_compression_ratio: 1_000.0,
        }
    }
}

/// Request to extract an archive into a destination directory.
#[derive(Debug, Clone)]
pub struct ExtractRequest {
    pub archive_path: PathBuf,
    pub destination: PathBuf,
    pub conflict: ConflictPolicy,
    pub limits: ArchiveLimits,
    /// `None` lets the service detect the format from magic bytes/extension.
    pub format: Option<ArchiveFormat>,
    /// Password for encrypted entries (ZIP / 7Z / RAR).
    pub password: Option<String>,
    /// Optional whitelist of entry paths; directory paths also match their children.
    pub entries: Option<Vec<String>>,
}

impl ExtractRequest {
    pub fn new(archive_path: impl Into<PathBuf>, destination: impl Into<PathBuf>) -> Self {
        Self {
            archive_path: archive_path.into(),
            destination: destination.into(),
            conflict: ConflictPolicy::default(),
            limits: ArchiveLimits::default(),
            format: None,
            password: None,
            entries: None,
        }
    }
}

/// Summary returned after extraction.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractOutcome {
    pub destination: String,
    pub format: ArchiveFormat,
    /// Entries written or directories ensured.
    pub extracted_entries: usize,
    /// Regular files written.
    pub extracted_files: usize,
    /// Entries skipped because of the conflict policy or unsupported types.
    pub skipped_entries: usize,
    pub bytes_written: u64,
}

/// Request to create an archive from files and/or directories.
#[derive(Debug, Clone)]
pub struct CreateRequest {
    pub sources: Vec<PathBuf>,
    pub destination: PathBuf,
    /// `None` lets the service detect the format from the destination extension.
    pub format: Option<ArchiveFormat>,
    /// Compression level `0..=9` for ZIP / 7Z / TAR.* / GZ / BZ2 / XZ / ZST; `None` uses defaults.
    pub compression_level: Option<u32>,
    /// How to handle an existing destination file.
    pub conflict: ConflictPolicy,
    /// Password for ZIP (AES-256) / 7Z (AES-256) archives.
    pub password: Option<String>,
}

impl CreateRequest {
    pub fn new(sources: Vec<PathBuf>, destination: impl Into<PathBuf>) -> Self {
        Self {
            sources,
            destination: destination.into(),
            format: None,
            compression_level: None,
            conflict: ConflictPolicy::default(),
            password: None,
        }
    }
}

/// Summary returned after creating an archive.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOutcome {
    pub archive_path: String,
    pub format: ArchiveFormat,
    /// Entries written (files + directories). `0` means the destination existed and was skipped.
    pub entries: usize,
    /// Total bytes read from the source files.
    pub source_bytes: u64,
    /// Size of the resulting archive file.
    pub archive_bytes: u64,
}

/// Operation phase reported through progress callbacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchivePhase {
    Extracting,
    Compressing,
}

/// Progress snapshot emitted while extracting or compressing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveProgress {
    pub phase: ArchivePhase,
    pub processed_entries: usize,
    /// `0` means the total is unknown (streaming formats).
    pub total_entries: usize,
    pub processed_bytes: u64,
    /// `0` means the total is unknown (streaming formats).
    pub total_bytes: u64,
    pub current_entry: Option<String>,
}
