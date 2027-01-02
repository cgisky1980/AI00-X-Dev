//! Safe streaming extraction for ZIP / TAR / TAR.GZ / GZ.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use flate2::read::GzDecoder;

use super::detect::detect_format;
use super::error::{ArchiveError, ArchiveResult};
use super::list::{gz_output_name, metadata_modified_unix, read_gzip_isize, zip_datetime_to_unix};
use super::progress::{CancelFlag, ProgressSink, ProgressTracker};
use super::safety::{
    ensure_no_symlink_components, is_under_prefix, normalize_entry_path, replace_file,
    sanitize_entry_path, temp_path_for, unique_path,
};
use super::types::{
    ArchiveFormat, ArchiveLimits, ArchivePhase, ConflictPolicy, ExtractOutcome, ExtractRequest,
};

const COPY_BUFFER_SIZE: usize = 64 * 1024;

/// Extract an archive into `request.destination` with safety checks, progress and cancellation.
///
/// Blocking IO: call from a blocking thread when used inside an async runtime.
pub fn extract_archive(
    request: &ExtractRequest,
    cancel: &CancelFlag,
    sink: Option<&ProgressSink>,
) -> ArchiveResult<ExtractOutcome> {
    let archive_path = request.archive_path.as_path();
    let metadata = fs::metadata(archive_path)?;
    if !metadata.is_file() {
        return Err(ArchiveError::InvalidArchive(format!(
            "not a regular file: {}",
            archive_path.display()
        )));
    }
    let format = match request.format {
        Some(format) => format,
        None => detect_format(archive_path)?,
    };
    fs::create_dir_all(&request.destination)?;

    let (total_entries, total_bytes) = match format {
        ArchiveFormat::Zip => zip_totals(archive_path)?,
        ArchiveFormat::Gz => (1, read_gzip_isize(archive_path)?.unwrap_or(0)),
        ArchiveFormat::Tar | ArchiveFormat::TarGz => (0, 0),
    };
    let mut extractor = Extractor::new(request, format, cancel, sink, total_entries, total_bytes);
    extractor.cancel.check()?;
    match format {
        ArchiveFormat::Zip => extractor.extract_zip(archive_path)?,
        ArchiveFormat::Tar => {
            let file = File::open(archive_path)?;
            extractor.extract_tar(file)?;
        }
        ArchiveFormat::TarGz => {
            let file = File::open(archive_path)?;
            extractor.extract_tar(GzDecoder::new(file))?;
        }
        ArchiveFormat::Gz => extractor.extract_gz(archive_path, &metadata)?,
    }
    Ok(extractor.outcome)
}

fn zip_totals(path: &Path) -> ArchiveResult<(usize, u64)> {
    let file = File::open(path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let mut total_bytes = 0u64;
    for index in 0..archive.len() {
        let entry = archive.by_index(index)?;
        if !entry.is_dir() {
            total_bytes = total_bytes.saturating_add(entry.size());
        }
    }
    Ok((archive.len(), total_bytes))
}

struct Extractor<'a> {
    root: PathBuf,
    policy: ConflictPolicy,
    limits: ArchiveLimits,
    cancel: &'a CancelFlag,
    tracker: ProgressTracker,
    entry_count: usize,
    total_written: u64,
    skipped_prefixes: Vec<String>,
    dir_remaps: Vec<(String, String)>,
    outcome: ExtractOutcome,
}

impl<'a> Extractor<'a> {
    fn new(
        request: &ExtractRequest,
        format: ArchiveFormat,
        cancel: &'a CancelFlag,
        sink: Option<&ProgressSink>,
        total_entries: usize,
        total_bytes: u64,
    ) -> Self {
        Self {
            root: request.destination.clone(),
            policy: request.conflict,
            limits: request.limits,
            cancel,
            tracker: ProgressTracker::new(
                ArchivePhase::Extracting,
                sink,
                total_entries,
                total_bytes,
            ),
            entry_count: 0,
            total_written: 0,
            skipped_prefixes: Vec::new(),
            dir_remaps: Vec::new(),
            outcome: ExtractOutcome {
                destination: request.destination.to_string_lossy().to_string(),
                format,
                extracted_entries: 0,
                extracted_files: 0,
                skipped_entries: 0,
                bytes_written: 0,
            },
        }
    }

    fn count_entry(&mut self) -> ArchiveResult<()> {
        self.entry_count = self.entry_count.saturating_add(1);
        if self.entry_count > self.limits.max_entries {
            return Err(ArchiveError::LimitExceeded(format!(
                "archive contains more than {} entries",
                self.limits.max_entries
            )));
        }
        Ok(())
    }

    fn check_declared_size(&self, declared: u64, compressed: Option<u64>) -> ArchiveResult<()> {
        if declared > self.limits.max_file_bytes {
            return Err(ArchiveError::LimitExceeded(format!(
                "entry size {declared} exceeds per-file limit {}",
                self.limits.max_file_bytes
            )));
        }
        if let Some(compressed) = compressed {
            if declared > 0 && compressed > 0 {
                let ratio = declared as f64 / compressed as f64;
                if ratio > self.limits.max_compression_ratio {
                    return Err(ArchiveError::LimitExceeded(format!(
                        "compression ratio {ratio:.1} exceeds limit {:.1}",
                        self.limits.max_compression_ratio
                    )));
                }
            }
        }
        Ok(())
    }

    fn apply_remaps(&self, normalized: &str) -> String {
        let mut best: Option<(&str, &str)> = None;
        for (from, to) in &self.dir_remaps {
            if is_under_prefix(normalized, from) {
                let better = match best {
                    Some((current, _)) => from.len() > current.len(),
                    None => true,
                };
                if better {
                    best = Some((from.as_str(), to.as_str()));
                }
            }
        }
        match best {
            Some((from, to)) => {
                if normalized == from {
                    to.to_string()
                } else {
                    format!("{to}{}", &normalized[from.len()..])
                }
            }
            None => normalized.to_string(),
        }
    }

    fn is_skipped(&self, normalized: &str) -> bool {
        self.skipped_prefixes
            .iter()
            .any(|prefix| is_under_prefix(normalized, prefix))
    }

    fn resolve_dir(&mut self, raw_path: &str) -> ArchiveResult<Option<PathBuf>> {
        let normalized = normalize_entry_path(raw_path);
        if normalized.is_empty() {
            return Ok(None);
        }
        sanitize_entry_path(&normalized)?;
        if self.is_skipped(&normalized) {
            return Ok(None);
        }
        let mapped = self.apply_remaps(&normalized);
        let relative = sanitize_entry_path(&mapped)?;
        ensure_no_symlink_components(&self.root, &relative, false)?;
        let target = self.root.join(&relative);

        match fs::symlink_metadata(&target) {
            Ok(meta) if meta.file_type().is_symlink() => Err(ArchiveError::UnsafePath(format!(
                "destination path is a symlink: {}",
                target.display()
            ))),
            Ok(meta) if meta.is_dir() => Ok(Some(target)),
            Ok(_) => match self.policy {
                ConflictPolicy::Overwrite => {
                    fs::remove_file(&target)?;
                    fs::create_dir_all(&target)?;
                    Ok(Some(target))
                }
                ConflictPolicy::Skip => {
                    self.skipped_prefixes.push(normalized);
                    Ok(None)
                }
                ConflictPolicy::Rename => {
                    let unique = unique_path(&target);
                    fs::create_dir_all(&unique)?;
                    let actual_relative = unique
                        .strip_prefix(&self.root)
                        .map(|path| path.to_string_lossy().replace('\\', "/"))
                        .unwrap_or_else(|_| mapped.clone());
                    self.dir_remaps.push((normalized, actual_relative));
                    Ok(Some(unique))
                }
            },
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                fs::create_dir_all(&target)?;
                Ok(Some(target))
            }
            Err(err) => Err(err.into()),
        }
    }

    fn resolve_file(&mut self, raw_path: &str) -> ArchiveResult<Option<PathBuf>> {
        let normalized = normalize_entry_path(raw_path);
        if normalized.is_empty() {
            return Ok(None);
        }
        sanitize_entry_path(&normalized)?;
        if self.is_skipped(&normalized) {
            return Ok(None);
        }
        let mapped = self.apply_remaps(&normalized);
        let relative = sanitize_entry_path(&mapped)?;
        ensure_no_symlink_components(&self.root, &relative, false)?;
        let target = self.root.join(&relative);

        let final_target = match fs::symlink_metadata(&target) {
            Ok(_) => match self.policy {
                ConflictPolicy::Overwrite => target,
                ConflictPolicy::Skip => return Ok(None),
                ConflictPolicy::Rename => unique_path(&target),
            },
            Err(err) if err.kind() == io::ErrorKind::NotFound => target,
            Err(err) => return Err(err.into()),
        };
        if let Some(parent) = final_target.parent() {
            fs::create_dir_all(parent)?;
        }
        Ok(Some(final_target))
    }

    fn write_stream<R: Read>(
        &mut self,
        target: &Path,
        reader: &mut R,
        modified: Option<i64>,
    ) -> ArchiveResult<u64> {
        let temp = temp_path_for(target);
        let result = self.write_stream_inner(&temp, target, reader, modified);
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    }

    fn write_stream_inner<R: Read>(
        &mut self,
        temp: &Path,
        target: &Path,
        reader: &mut R,
        modified: Option<i64>,
    ) -> ArchiveResult<u64> {
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(temp)?;
        let mut buffer = vec![0u8; COPY_BUFFER_SIZE];
        let mut written = 0u64;
        loop {
            self.cancel.check()?;
            let read = reader.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            let read_u64 = u64::try_from(read)
                .map_err(|_| ArchiveError::LimitExceeded("read size overflow".to_string()))?;
            written = written
                .checked_add(read_u64)
                .ok_or_else(|| ArchiveError::LimitExceeded("entry size overflow".to_string()))?;
            if written > self.limits.max_file_bytes {
                return Err(ArchiveError::LimitExceeded(format!(
                    "entry exceeds per-file limit {} bytes",
                    self.limits.max_file_bytes
                )));
            }
            if self.total_written.saturating_add(written) > self.limits.max_total_bytes {
                return Err(ArchiveError::LimitExceeded(format!(
                    "extracted size exceeds total limit {} bytes",
                    self.limits.max_total_bytes
                )));
            }
            output.write_all(&buffer[..read])?;
            self.tracker.add_bytes(read_u64);
        }
        output.flush()?;
        drop(output);
        if let Some(seconds) = modified {
            let _ = filetime::set_file_mtime(temp, filetime::FileTime::from_unix_time(seconds, 0));
        }
        replace_file(temp, target)?;
        self.total_written = self.total_written.saturating_add(written);
        Ok(written)
    }

    fn extract_zip(&mut self, archive_path: &Path) -> ArchiveResult<()> {
        let file = File::open(archive_path)?;
        let mut archive = zip::ZipArchive::new(file)?;
        for index in 0..archive.len() {
            self.cancel.check()?;
            self.count_entry()?;
            let mut entry = archive.by_index(index)?;
            let raw_name = entry.name().to_string();
            let is_directory = entry.is_dir();
            let encrypted = entry.encrypted();
            let is_symlink = super::list::is_symlink_mode(entry.unix_mode());
            let compressed = entry.compressed_size();
            let declared = entry.size();
            let modified = entry.last_modified().and_then(zip_datetime_to_unix);

            if encrypted {
                return Err(ArchiveError::EncryptedUnsupported(raw_name));
            }
            if is_symlink {
                self.outcome.skipped_entries += 1;
                log::debug!("archive: skip symlink entry {raw_name}");
                continue;
            }
            if is_directory {
                self.tracker.begin_entry(&raw_name);
                match self.resolve_dir(&raw_name)? {
                    Some(_) => self.outcome.extracted_entries += 1,
                    None => self.outcome.skipped_entries += 1,
                }
                self.tracker.finish_entry();
                continue;
            }
            self.check_declared_size(declared, Some(compressed))?;
            self.tracker.begin_entry(&raw_name);
            match self.resolve_file(&raw_name)? {
                Some(target) => {
                    let written = self.write_stream(&target, &mut entry, modified)?;
                    self.outcome.extracted_entries += 1;
                    self.outcome.extracted_files += 1;
                    self.outcome.bytes_written = self.outcome.bytes_written.saturating_add(written);
                }
                None => self.outcome.skipped_entries += 1,
            }
            self.tracker.finish_entry();
        }
        Ok(())
    }

    fn extract_tar<R: Read>(&mut self, reader: R) -> ArchiveResult<()> {
        let mut archive = tar::Archive::new(reader);
        for entry in archive.entries()? {
            self.cancel.check()?;
            self.count_entry()?;
            let mut entry = entry?;
            let entry_type = entry.header().entry_type();
            let raw_name = String::from_utf8_lossy(&entry.path_bytes()).to_string();
            let modified = entry
                .header()
                .mtime()
                .ok()
                .and_then(|secs| i64::try_from(secs).ok());
            if entry_type.is_dir() {
                self.tracker.begin_entry(&raw_name);
                match self.resolve_dir(&raw_name)? {
                    Some(_) => self.outcome.extracted_entries += 1,
                    None => self.outcome.skipped_entries += 1,
                }
                self.tracker.finish_entry();
            } else if entry_type.is_file() {
                let declared = entry.size();
                self.check_declared_size(declared, None)?;
                self.tracker.begin_entry(&raw_name);
                match self.resolve_file(&raw_name)? {
                    Some(target) => {
                        let written = self.write_stream(&target, &mut entry, modified)?;
                        self.outcome.extracted_entries += 1;
                        self.outcome.extracted_files += 1;
                        self.outcome.bytes_written =
                            self.outcome.bytes_written.saturating_add(written);
                    }
                    None => self.outcome.skipped_entries += 1,
                }
                self.tracker.finish_entry();
            } else {
                self.outcome.skipped_entries += 1;
                log::debug!("archive: skip unsupported tar entry type {entry_type:?} {raw_name}");
            }
        }
        Ok(())
    }

    fn extract_gz(&mut self, archive_path: &Path, metadata: &fs::Metadata) -> ArchiveResult<()> {
        self.count_entry()?;
        let compressed = metadata.len();
        let declared = read_gzip_isize(archive_path)?;
        if let Some(size) = declared {
            self.check_declared_size(size, Some(compressed))?;
        }
        let output_name = gz_output_name(archive_path);
        let modified = metadata_modified_unix(metadata);
        self.tracker.begin_entry(&output_name);
        match self.resolve_file(&output_name)? {
            Some(target) => {
                let file = File::open(archive_path)?;
                let mut decoder = GzDecoder::new(file);
                let written = self.write_stream(&target, &mut decoder, modified)?;
                self.outcome.extracted_entries += 1;
                self.outcome.extracted_files += 1;
                self.outcome.bytes_written = self.outcome.bytes_written.saturating_add(written);
            }
            None => self.outcome.skipped_entries += 1,
        }
        self.tracker.finish_entry();
        Ok(())
    }
}
