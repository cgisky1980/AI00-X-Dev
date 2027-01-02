//! Archive creation for ZIP / 7Z / TAR.* / GZ / BZ2 / XZ / ZST.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use flate2::write::GzEncoder;
use flate2::Compression;
use tar::{EntryType, Header};

use super::codecs::{ensure_password_supported, normalize_password};
use super::detect::detect_format_for_destination;
use super::error::{ArchiveError, ArchiveResult};
use super::list::metadata_modified_unix;
use super::progress::{CancelFlag, ProgressSink, ProgressTracker};
use super::safety::{replace_file, split_name_extension, temp_path_for, unique_path};
use super::types::{ArchiveFormat, ArchivePhase, ConflictPolicy, CreateOutcome, CreateRequest};

const DEFAULT_COMPRESSION_LEVEL: u32 = 6;

/// Create an archive from files and/or directories with progress and cancellation.
///
/// Blocking IO: call from a blocking thread when used inside an async runtime.
pub fn create_archive(
    request: &CreateRequest,
    cancel: &CancelFlag,
    sink: Option<&ProgressSink>,
) -> ArchiveResult<CreateOutcome> {
    if request.sources.is_empty() {
        return Err(ArchiveError::InvalidRequest(
            "no source files provided".to_string(),
        ));
    }
    let format = match request.format {
        Some(format) => format,
        None => detect_format_for_destination(&request.destination)?,
    };
    if format.is_extract_only() {
        return Err(ArchiveError::UnsupportedFormat(format!(
            "{} creation is not supported",
            format.label()
        )));
    }
    if let Some(level) = request.compression_level {
        if level > 9 {
            return Err(ArchiveError::InvalidRequest(format!(
                "compression level {level} is out of range 0..=9"
            )));
        }
    }
    let password = normalize_password(request.password.as_deref());
    if request.password.is_some() && password.is_none() {
        return Err(ArchiveError::InvalidRequest(
            "password must not be empty".to_string(),
        ));
    }
    ensure_password_supported(format, password)?;
    if let Some(parent) = request.destination.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    let destination = match fs::symlink_metadata(&request.destination) {
        Ok(_) => match request.conflict {
            ConflictPolicy::Overwrite => request.destination.clone(),
            ConflictPolicy::Skip => {
                let archive_bytes = fs::metadata(&request.destination)
                    .map(|meta| meta.len())
                    .unwrap_or(0);
                return Ok(CreateOutcome {
                    archive_path: request.destination.to_string_lossy().to_string(),
                    format,
                    entries: 0,
                    source_bytes: 0,
                    archive_bytes,
                });
            }
            ConflictPolicy::Rename => unique_path(&request.destination),
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => request.destination.clone(),
        Err(err) => return Err(err.into()),
    };

    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let skip_key = compare_key(&destination, &cwd);
    let mut planner = Planner {
        cwd,
        skip_key,
        cancel,
        entries: Vec::new(),
        used_root_names: HashSet::new(),
    };
    for source in &request.sources {
        planner.plan_source(source)?;
    }
    if format.is_single_file() && (planner.entries.len() != 1 || planner.entries[0].is_dir) {
        return Err(ArchiveError::InvalidRequest(
            "single-file compression supports exactly one regular file source".to_string(),
        ));
    }

    let entries = planner.entries;
    let total_bytes = entries
        .iter()
        .filter(|entry| !entry.is_dir)
        .fold(0u64, |acc, entry| acc.saturating_add(entry.size));
    let mut tracker =
        ProgressTracker::new(ArchivePhase::Compressing, sink, entries.len(), total_bytes);
    match format {
        ArchiveFormat::Zip => write_zip(
            &entries,
            &destination,
            request.compression_level,
            password,
            cancel,
            &mut tracker,
        )?,
        ArchiveFormat::SevenZ => write_sevenz(
            &entries,
            &destination,
            request.compression_level,
            password,
            cancel,
            &mut tracker,
        )?,
        ArchiveFormat::Tar
        | ArchiveFormat::TarGz
        | ArchiveFormat::TarBz2
        | ArchiveFormat::TarXz
        | ArchiveFormat::TarZst => write_tar_family(
            &entries,
            &destination,
            format,
            request.compression_level,
            cancel,
            &mut tracker,
        )?,
        ArchiveFormat::Gz | ArchiveFormat::Bz2 | ArchiveFormat::Xz | ArchiveFormat::Zst => {
            write_single_file(
                &entries,
                &destination,
                format,
                request.compression_level,
                cancel,
                &mut tracker,
            )?
        }
        ArchiveFormat::Rar => {
            return Err(ArchiveError::UnsupportedFormat(
                "rar creation is not supported".to_string(),
            ))
        }
    }
    let archive_bytes = fs::metadata(&destination)
        .map(|meta| meta.len())
        .unwrap_or(0);
    Ok(CreateOutcome {
        archive_path: destination.to_string_lossy().to_string(),
        format,
        entries: entries.len(),
        source_bytes: total_bytes,
        archive_bytes,
    })
}

struct PlannedEntry {
    source: PathBuf,
    archive_path: String,
    is_dir: bool,
    size: u64,
    modified: Option<i64>,
}

struct Planner<'a> {
    cwd: PathBuf,
    skip_key: String,
    cancel: &'a CancelFlag,
    entries: Vec<PlannedEntry>,
    used_root_names: HashSet<String>,
}

impl Planner<'_> {
    fn plan_source(&mut self, source: &Path) -> ArchiveResult<()> {
        self.cancel.check()?;
        let meta = fs::symlink_metadata(source)?;
        if meta.file_type().is_symlink() {
            return Err(ArchiveError::UnsupportedFormat(format!(
                "symlink source is not supported: {}",
                source.display()
            )));
        }
        let raw_name = source
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                ArchiveError::InvalidRequest(format!(
                    "source has no file name: {}",
                    source.display()
                ))
            })?;
        let root_name = dedupe_root_name(&raw_name, &mut self.used_root_names);
        if meta.is_dir() {
            self.plan_directory(source, &root_name)?;
        } else if meta.is_file() {
            if compare_key(source, &self.cwd) == self.skip_key {
                return Ok(());
            }
            self.entries.push(PlannedEntry {
                source: source.to_path_buf(),
                archive_path: root_name,
                is_dir: false,
                size: meta.len(),
                modified: metadata_modified_unix(&meta),
            });
        } else {
            return Err(ArchiveError::UnsupportedFormat(format!(
                "unsupported source type: {}",
                source.display()
            )));
        }
        Ok(())
    }

    fn plan_directory(&mut self, dir: &Path, archive_prefix: &str) -> ArchiveResult<()> {
        self.cancel.check()?;
        let meta = fs::symlink_metadata(dir)?;
        self.entries.push(PlannedEntry {
            source: dir.to_path_buf(),
            archive_path: archive_prefix.to_string(),
            is_dir: true,
            size: 0,
            modified: metadata_modified_unix(&meta),
        });
        let mut children: Vec<PathBuf> = Vec::new();
        for child in fs::read_dir(dir)? {
            children.push(child?.path());
        }
        children.sort();
        for child in children {
            self.cancel.check()?;
            let meta = fs::symlink_metadata(&child)?;
            if meta.file_type().is_symlink() {
                log::debug!("archive: skip symlink source {}", child.display());
                continue;
            }
            if compare_key(&child, &self.cwd) == self.skip_key {
                continue;
            }
            let name = child
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let archive_path = format!("{archive_prefix}/{name}");
            if meta.is_dir() {
                self.plan_directory(&child, &archive_path)?;
            } else if meta.is_file() {
                self.entries.push(PlannedEntry {
                    source: child,
                    archive_path,
                    is_dir: false,
                    size: meta.len(),
                    modified: metadata_modified_unix(&meta),
                });
            }
        }
        Ok(())
    }
}

fn compare_key(path: &Path, cwd: &Path) -> String {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    let normalized = absolute.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        normalized.to_ascii_lowercase()
    } else {
        normalized
    }
}

fn dedupe_root_name(name: &str, used: &mut HashSet<String>) -> String {
    if used.insert(name.to_string()) {
        return name.to_string();
    }
    let (stem, extension) = split_name_extension(name);
    for index in 1..10_000u32 {
        let candidate = match extension {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    let fallback = format!("{name}-{}", uuid::Uuid::new_v4());
    used.insert(fallback.clone());
    fallback
}

struct ProgressReader<'a, R: Read> {
    inner: R,
    tracker: &'a mut ProgressTracker,
    cancel: &'a CancelFlag,
}

impl<'a, R: Read> ProgressReader<'a, R> {
    fn new(inner: R, tracker: &'a mut ProgressTracker, cancel: &'a CancelFlag) -> Self {
        Self {
            inner,
            tracker,
            cancel,
        }
    }
}

impl<R: Read> Read for ProgressReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.cancel.is_cancelled() {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "archive cancelled",
            ));
        }
        let read = self.inner.read(buf)?;
        if read > 0 {
            let read_u64 =
                u64::try_from(read).map_err(|_| io::Error::other("read size overflow"))?;
            self.tracker.add_bytes(read_u64);
        }
        Ok(read)
    }
}

fn map_copy_error(err: io::Error, cancel: &CancelFlag) -> ArchiveError {
    if cancel.is_cancelled() {
        ArchiveError::Cancelled
    } else {
        ArchiveError::Io(err)
    }
}

fn open_temp_file(temp: &Path) -> ArchiveResult<File> {
    Ok(fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp)?)
}

fn finish_buffered(
    buffered: BufWriter<File>,
    temp: &Path,
    destination: &Path,
) -> ArchiveResult<()> {
    let mut buffered = buffered;
    buffered.flush()?;
    let file = buffered
        .into_inner()
        .map_err(|err| ArchiveError::Io(err.into_error()))?;
    file.sync_all()?;
    drop(file);
    replace_file(temp, destination)?;
    Ok(())
}

fn write_zip(
    entries: &[PlannedEntry],
    destination: &Path,
    level: Option<u32>,
    password: Option<&str>,
    cancel: &CancelFlag,
    tracker: &mut ProgressTracker,
) -> ArchiveResult<()> {
    let temp = temp_path_for(destination);
    let result = (|| -> ArchiveResult<()> {
        let file = open_temp_file(&temp)?;
        let mut writer = zip::ZipWriter::new(BufWriter::new(file));
        let method = if level == Some(0) {
            zip::CompressionMethod::Stored
        } else {
            zip::CompressionMethod::Deflated
        };
        let compression_level = if method == zip::CompressionMethod::Deflated {
            level.map(i64::from)
        } else {
            None
        };
        for entry in entries {
            cancel.check()?;
            tracker.begin_entry(&entry.archive_path);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(method)
                .compression_level(compression_level)
                .last_modified_time(entry_zip_datetime(entry.modified))
                .unix_permissions(if entry.is_dir { 0o755 } else { 0o644 });
            if entry.is_dir {
                writer.add_directory(format!("{}/", entry.archive_path), options)?;
            } else {
                match password {
                    Some(pw) => {
                        let options = options.with_aes_encryption(zip::AesMode::Aes256, pw);
                        writer.start_file(entry.archive_path.as_str(), options)?;
                    }
                    None => {
                        writer.start_file(entry.archive_path.as_str(), options)?;
                    }
                }
                let source = File::open(&entry.source)?;
                let mut reader = ProgressReader::new(source, tracker, cancel);
                io::copy(&mut reader, &mut writer).map_err(|err| map_copy_error(err, cancel))?;
            }
            tracker.finish_entry();
        }
        let buffered = writer.finish()?;
        finish_buffered(buffered, &temp, destination)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn write_sevenz(
    entries: &[PlannedEntry],
    destination: &Path,
    level: Option<u32>,
    password: Option<&str>,
    cancel: &CancelFlag,
    tracker: &mut ProgressTracker,
) -> ArchiveResult<()> {
    use sevenz_rust2::encoder_options::{AesEncoderOptions, Lzma2Options};
    let temp = temp_path_for(destination);
    let result = (|| -> ArchiveResult<()> {
        let file = open_temp_file(&temp)?;
        let mut writer =
            sevenz_rust2::ArchiveWriter::new(file).map_err(super::codecs::map_sevenz_error)?;
        let compression_level = level.unwrap_or(DEFAULT_COMPRESSION_LEVEL).min(9);
        let mut methods: Vec<sevenz_rust2::EncoderConfiguration> = Vec::new();
        if let Some(pw) = password {
            methods.push(AesEncoderOptions::new(sevenz_rust2::Password::from(pw)).into());
        }
        methods.push(Lzma2Options::from_level(compression_level).into());
        writer.set_content_methods(methods);
        for entry in entries {
            cancel.check()?;
            tracker.begin_entry(&entry.archive_path);
            if entry.is_dir {
                let archive_entry = sevenz_rust2::ArchiveEntry::new_directory(&entry.archive_path);
                writer
                    .push_archive_entry::<io::Empty>(archive_entry, None)
                    .map_err(super::codecs::map_sevenz_error)?;
            } else {
                let archive_entry = sevenz_rust2::ArchiveEntry::new_file(&entry.archive_path);
                let source = File::open(&entry.source)?;
                let mut reader = ProgressReader::new(source, tracker, cancel);
                let push_result = writer.push_archive_entry(archive_entry, Some(&mut reader));
                if let Err(err) = push_result {
                    if cancel.is_cancelled() {
                        return Err(ArchiveError::Cancelled);
                    }
                    return Err(super::codecs::map_sevenz_error(err));
                }
            }
            tracker.finish_entry();
        }
        let file = writer.finish().map_err(ArchiveError::Io)?;
        file.sync_all()?;
        drop(file);
        replace_file(&temp, destination)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn write_tar_family(
    entries: &[PlannedEntry],
    destination: &Path,
    format: ArchiveFormat,
    level: Option<u32>,
    cancel: &CancelFlag,
    tracker: &mut ProgressTracker,
) -> ArchiveResult<()> {
    let temp = temp_path_for(destination);
    let result = (|| -> ArchiveResult<()> {
        let file = open_temp_file(&temp)?;
        let level = level.unwrap_or(DEFAULT_COMPRESSION_LEVEL);
        let buffered = match format {
            ArchiveFormat::Tar => write_tar_stream(entries, BufWriter::new(file), cancel, tracker)?,
            ArchiveFormat::TarGz => {
                let encoder = GzEncoder::new(BufWriter::new(file), Compression::new(level));
                let encoder = write_tar_stream(entries, encoder, cancel, tracker)?;
                encoder.finish()?
            }
            ArchiveFormat::TarBz2 => {
                let encoder = bzip2::write::BzEncoder::new(
                    BufWriter::new(file),
                    bzip2::Compression::new(level),
                );
                let encoder = write_tar_stream(entries, encoder, cancel, tracker)?;
                encoder.finish()?
            }
            ArchiveFormat::TarXz => {
                let encoder = lzma_rust2::XzWriter::new(
                    BufWriter::new(file),
                    lzma_rust2::XzOptions::with_preset(level),
                )?;
                let encoder = write_tar_stream(entries, encoder, cancel, tracker)?;
                encoder.finish()?
            }
            ArchiveFormat::TarZst => {
                let encoder = zstd::stream::write::Encoder::new(
                    BufWriter::new(file),
                    i32::try_from(level).unwrap_or(6),
                )?;
                let encoder = write_tar_stream(entries, encoder, cancel, tracker)?;
                encoder.finish()?
            }
            other => {
                return Err(ArchiveError::UnsupportedFormat(other.label().to_string()));
            }
        };
        finish_buffered(buffered, &temp, destination)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn write_tar_stream<W: Write>(
    entries: &[PlannedEntry],
    writer: W,
    cancel: &CancelFlag,
    tracker: &mut ProgressTracker,
) -> ArchiveResult<W> {
    let mut builder = tar::Builder::new(writer);
    for entry in entries {
        cancel.check()?;
        tracker.begin_entry(&entry.archive_path);
        let mut header = Header::new_gnu();
        if entry.is_dir {
            header.set_entry_type(EntryType::Directory);
            header.set_size(0);
            header.set_mode(0o755);
        } else {
            header.set_entry_type(EntryType::Regular);
            header.set_size(entry.size);
            header.set_mode(0o644);
        }
        if let Some(seconds) = entry.modified {
            if let Ok(mtime) = u64::try_from(seconds) {
                header.set_mtime(mtime);
            }
        }
        let archive_path = if entry.is_dir {
            format!("{}/", entry.archive_path)
        } else {
            entry.archive_path.clone()
        };
        if entry.is_dir {
            builder
                .append_data(&mut header, &archive_path, io::empty())
                .map_err(|err| map_copy_error(err, cancel))?;
        } else {
            let source = File::open(&entry.source)?;
            let mut reader = ProgressReader::new(source, tracker, cancel);
            builder
                .append_data(&mut header, &archive_path, &mut reader)
                .map_err(|err| map_copy_error(err, cancel))?;
        }
        tracker.finish_entry();
    }
    let inner = builder.into_inner()?;
    Ok(inner)
}

fn write_single_file(
    entries: &[PlannedEntry],
    destination: &Path,
    format: ArchiveFormat,
    level: Option<u32>,
    cancel: &CancelFlag,
    tracker: &mut ProgressTracker,
) -> ArchiveResult<()> {
    let entry = entries
        .first()
        .ok_or_else(|| ArchiveError::InvalidRequest("no source file provided".to_string()))?;
    if entries.len() != 1 || entry.is_dir {
        return Err(ArchiveError::InvalidRequest(format!(
            "{} supports exactly one regular file",
            format.label()
        )));
    }
    let temp = temp_path_for(destination);
    let result = (|| -> ArchiveResult<()> {
        let file = open_temp_file(&temp)?;
        let level = level.unwrap_or(DEFAULT_COMPRESSION_LEVEL);
        tracker.begin_entry(&entry.archive_path);
        let buffered = {
            let source = File::open(&entry.source)?;
            let mut reader = ProgressReader::new(source, tracker, cancel);
            match format {
                ArchiveFormat::Gz => {
                    let mut encoder = GzEncoder::new(BufWriter::new(file), Compression::new(level));
                    io::copy(&mut reader, &mut encoder)
                        .map_err(|err| map_copy_error(err, cancel))?;
                    encoder.finish()?
                }
                ArchiveFormat::Bz2 => {
                    let mut encoder = bzip2::write::BzEncoder::new(
                        BufWriter::new(file),
                        bzip2::Compression::new(level),
                    );
                    io::copy(&mut reader, &mut encoder)
                        .map_err(|err| map_copy_error(err, cancel))?;
                    encoder.finish()?
                }
                ArchiveFormat::Xz => {
                    let mut encoder = lzma_rust2::XzWriter::new(
                        BufWriter::new(file),
                        lzma_rust2::XzOptions::with_preset(level),
                    )?;
                    io::copy(&mut reader, &mut encoder)
                        .map_err(|err| map_copy_error(err, cancel))?;
                    encoder.finish()?
                }
                ArchiveFormat::Zst => {
                    let mut encoder = zstd::stream::write::Encoder::new(
                        BufWriter::new(file),
                        i32::try_from(level).unwrap_or(6),
                    )?;
                    io::copy(&mut reader, &mut encoder)
                        .map_err(|err| map_copy_error(err, cancel))?;
                    encoder.finish()?
                }
                other => {
                    return Err(ArchiveError::UnsupportedFormat(other.label().to_string()));
                }
            }
        };
        tracker.finish_entry();
        finish_buffered(buffered, &temp, destination)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn entry_zip_datetime(modified: Option<i64>) -> zip::DateTime {
    let Some(seconds) = modified else {
        return zip::DateTime::default();
    };
    let Some(datetime) = chrono::DateTime::from_timestamp(seconds, 0) else {
        return zip::DateTime::default();
    };
    use chrono::{Datelike, Timelike};
    let year = u16::try_from(datetime.year()).unwrap_or(1980);
    let month = u8::try_from(datetime.month()).unwrap_or(1);
    let day = u8::try_from(datetime.day()).unwrap_or(1);
    let hour = u8::try_from(datetime.hour()).unwrap_or(0);
    let minute = u8::try_from(datetime.minute()).unwrap_or(0);
    let second = u8::try_from(datetime.second()).unwrap_or(0);
    zip::DateTime::from_date_and_time(year, month, day, hour, minute, second).unwrap_or_default()
}
