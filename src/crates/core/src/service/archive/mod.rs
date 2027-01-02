//! Archive service: format detection, listing, extraction and creation.
//!
//! P1 supports ZIP / TAR / TAR.GZ / GZ. Entry paths are validated before any
//! filesystem write, extraction streams through a temporary file in the target
//! directory and size/entry/ratio limits guard against archive bombs.
//!
//! All operations are blocking IO: callers on async runtimes should invoke
//! them inside `spawn_blocking`.

pub mod create;
pub mod detect;
pub mod error;
pub mod extract;
pub mod list;
pub mod progress;
pub mod safety;
pub mod types;

use std::path::Path;
use std::sync::Arc;

use dashmap::DashMap;

pub use create::create_archive;
pub use detect::{detect_format, detect_format_for_destination};
pub use error::{ArchiveError, ArchiveResult};
pub use extract::extract_archive;
pub use list::list_archive;
pub use progress::{CancelFlag, ProgressSink};
pub use types::{
    ArchiveEntry, ArchiveFormat, ArchiveLimits, ArchiveListing, ArchivePhase, ArchiveProgress,
    ConflictPolicy, CreateOutcome, CreateRequest, ExtractOutcome, ExtractRequest,
};

/// Registry of running archive jobs (job id + cancel token).
#[derive(Default)]
pub struct ArchiveService {
    jobs: Arc<DashMap<String, CancelFlag>>,
}

impl ArchiveService {
    pub fn new() -> Self {
        Self::default()
    }

    /// Create a job and register its cancel token under a fresh id.
    pub fn create_job(&self) -> ArchiveJob {
        let id = uuid::Uuid::new_v4().to_string();
        let cancel = CancelFlag::new();
        self.jobs.insert(id.clone(), cancel.clone());
        ArchiveJob {
            id,
            cancel,
            jobs: Arc::clone(&self.jobs),
        }
    }

    /// Cancel a running job; returns `false` when the job is unknown or finished.
    pub fn cancel_job(&self, job_id: &str) -> bool {
        match self.jobs.get(job_id) {
            Some(flag) => {
                flag.cancel();
                true
            }
            None => false,
        }
    }

    pub fn list(&self, archive_path: &Path) -> ArchiveResult<ArchiveListing> {
        list_archive(archive_path)
    }

    pub fn extract(
        &self,
        job: &ArchiveJob,
        request: &ExtractRequest,
        sink: Option<&ProgressSink>,
    ) -> ArchiveResult<ExtractOutcome> {
        extract_archive(request, &job.cancel, sink)
    }

    pub fn create(
        &self,
        job: &ArchiveJob,
        request: &CreateRequest,
        sink: Option<&ProgressSink>,
    ) -> ArchiveResult<CreateOutcome> {
        create_archive(request, &job.cancel, sink)
    }
}

/// Handle to a registered archive job. Dropping it unregisters the job.
pub struct ArchiveJob {
    id: String,
    cancel: CancelFlag,
    jobs: Arc<DashMap<String, CancelFlag>>,
}

impl ArchiveJob {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn cancel(&self) {
        self.cancel.cancel();
    }

    pub fn cancel_flag(&self) -> CancelFlag {
        self.cancel.clone()
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }
}

impl Drop for ArchiveJob {
    fn drop(&mut self) {
        self.jobs.remove(&self.id);
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)] // 测试断言便利

    use super::*;
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    struct TempWorkspace {
        root: PathBuf,
    }

    impl TempWorkspace {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("ai00x-archive-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&root).unwrap();
            Self { root }
        }

        fn path(&self, relative: &str) -> PathBuf {
            self.root.join(relative)
        }

        fn write_file(&self, relative: &str, content: &str) -> PathBuf {
            let path = self.path(relative);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(&path, content).unwrap();
            path
        }
    }

    impl Drop for TempWorkspace {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn contains_temp_files(root: &Path) -> bool {
        if !root.exists() {
            return false;
        }
        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    if entry.file_name().to_string_lossy().contains("ai00tmp") {
                        return true;
                    }
                    let path = entry.path();
                    if path.is_dir() {
                        stack.push(path);
                    }
                }
            }
        }
        false
    }

    #[test]
    fn zip_roundtrip_create_list_extract() {
        let ws = TempWorkspace::new();
        ws.write_file("src/alpha.txt", "hello alpha");
        ws.write_file("src/nested/beta.txt", "hello beta");
        let archive = ws.path("out.zip");

        let outcome = create_archive(
            &CreateRequest::new(vec![ws.path("src")], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(outcome.format, ArchiveFormat::Zip);
        assert_eq!(outcome.entries, 4);
        assert!(outcome.archive_bytes > 0);
        assert_eq!(detect_format(&archive).unwrap(), ArchiveFormat::Zip);

        let listing = list_archive(&archive).unwrap();
        assert_eq!(listing.format, ArchiveFormat::Zip);
        let paths: Vec<&str> = listing.entries.iter().map(|e| e.path.as_str()).collect();
        assert!(paths.contains(&"src/alpha.txt"));
        assert!(paths.contains(&"src/nested/beta.txt"));
        assert_eq!(listing.total_size, 21);

        let dest = ws.path("extracted");
        let extracted = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(extracted.extracted_files, 2);
        assert_eq!(
            fs::read_to_string(dest.join("src/alpha.txt")).unwrap(),
            "hello alpha"
        );
        assert_eq!(
            fs::read_to_string(dest.join("src/nested/beta.txt")).unwrap(),
            "hello beta"
        );
    }

    #[test]
    fn tar_roundtrip() {
        let ws = TempWorkspace::new();
        ws.write_file("data/one.txt", "one");
        ws.write_file("data/two.txt", "two");
        let archive = ws.path("bundle.tar");

        let outcome = create_archive(
            &CreateRequest::new(vec![ws.path("data")], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(outcome.format, ArchiveFormat::Tar);
        assert_eq!(detect_format(&archive).unwrap(), ArchiveFormat::Tar);

        let listing = list_archive(&archive).unwrap();
        assert_eq!(listing.format, ArchiveFormat::Tar);
        assert!(listing
            .entries
            .iter()
            .any(|entry| entry.path == "data/one.txt" && entry.size == 3));

        let dest = ws.path("out");
        let extracted = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(extracted.extracted_files, 2);
        assert_eq!(
            fs::read_to_string(dest.join("data/two.txt")).unwrap(),
            "two"
        );
    }

    #[test]
    fn tar_gz_roundtrip() {
        let ws = TempWorkspace::new();
        ws.write_file("data/one.txt", "one");
        ws.write_file("data/two.txt", "two");
        let archive = ws.path("bundle.tar.gz");

        let outcome = create_archive(
            &CreateRequest::new(vec![ws.path("data")], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(outcome.format, ArchiveFormat::TarGz);
        assert_eq!(detect_format(&archive).unwrap(), ArchiveFormat::TarGz);

        let listing = list_archive(&archive).unwrap();
        assert_eq!(listing.format, ArchiveFormat::TarGz);
        assert!(listing
            .entries
            .iter()
            .any(|entry| entry.path == "data/two.txt"));

        let dest = ws.path("out");
        let extracted = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(extracted.extracted_files, 2);
        assert_eq!(
            fs::read_to_string(dest.join("data/one.txt")).unwrap(),
            "one"
        );
    }

    #[test]
    fn gz_roundtrip() {
        let ws = TempWorkspace::new();
        let source = ws.write_file("note.txt", "compressed payload");
        let archive = ws.path("note.txt.gz");

        let outcome = create_archive(
            &CreateRequest::new(vec![source], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(outcome.format, ArchiveFormat::Gz);
        assert_eq!(detect_format(&archive).unwrap(), ArchiveFormat::Gz);

        let listing = list_archive(&archive).unwrap();
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(listing.entries[0].path, "note.txt");
        assert_eq!(listing.entries[0].size, 18);

        let dest = ws.path("out");
        let extracted = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(extracted.extracted_files, 1);
        assert_eq!(
            fs::read_to_string(dest.join("note.txt")).unwrap(),
            "compressed payload"
        );
    }

    #[test]
    fn zip_rejects_path_traversal() {
        let ws = TempWorkspace::new();
        let archive = ws.path("evil.zip");
        {
            let file = fs::File::create(&archive).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default();
            writer.start_file("../escape.txt", options).unwrap();
            writer.write_all(b"escaped").unwrap();
            writer.finish().unwrap();
        }
        let dest = ws.path("dest");
        let result = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        );
        assert!(matches!(result, Err(ArchiveError::UnsafePath(_))));
        assert!(!ws.path("escape.txt").exists());
    }

    #[test]
    fn tar_rejects_path_traversal() {
        let ws = TempWorkspace::new();
        let archive = ws.path("evil.tar");
        {
            let file = fs::File::create(&archive).unwrap();
            let mut builder = tar::Builder::new(file);
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Regular);
            header.set_size(7);
            header.set_mode(0o644);
            // Bypass `set_path` (which rejects `..`) to craft a hostile entry.
            let raw_name = b"../escape.txt";
            header.as_old_mut().name[..raw_name.len()].copy_from_slice(raw_name);
            header.set_cksum();
            builder.append(&header, &b"escaped"[..]).unwrap();
            builder.finish().unwrap();
        }
        let dest = ws.path("dest");
        let result = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        );
        assert!(matches!(result, Err(ArchiveError::UnsafePath(_))));
        assert!(!ws.path("escape.txt").exists());
    }

    #[test]
    fn conflict_policies_rename_skip_overwrite() {
        let ws = TempWorkspace::new();
        let source = ws.write_file("file.txt", "first");
        let archive = ws.path("a.zip");
        create_archive(
            &CreateRequest::new(vec![source], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        let dest = ws.path("dest");

        extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(fs::read_to_string(dest.join("file.txt")).unwrap(), "first");

        // Default policy: Rename
        let renamed = extract_archive(
            &ExtractRequest::new(&archive, &dest),
            &CancelFlag::new(),
            None,
        )
        .unwrap();
        assert_eq!(renamed.extracted_files, 1);
        assert_eq!(
            fs::read_to_string(dest.join("file (1).txt")).unwrap(),
            "first"
        );

        // Skip
        let mut skip_request = ExtractRequest::new(&archive, &dest);
        skip_request.conflict = ConflictPolicy::Skip;
        let skipped = extract_archive(&skip_request, &CancelFlag::new(), None).unwrap();
        assert_eq!(skipped.skipped_entries, 1);
        assert_eq!(skipped.extracted_files, 0);

        // Overwrite
        fs::write(dest.join("file.txt"), "old").unwrap();
        let mut overwrite_request = ExtractRequest::new(&archive, &dest);
        overwrite_request.conflict = ConflictPolicy::Overwrite;
        extract_archive(&overwrite_request, &CancelFlag::new(), None).unwrap();
        assert_eq!(fs::read_to_string(dest.join("file.txt")).unwrap(), "first");
    }

    #[test]
    fn cancel_stops_extraction_and_cleans_temp_files() {
        let ws = TempWorkspace::new();
        ws.write_file("bundle/one.txt", "one");
        ws.write_file("bundle/two.txt", "two");
        let archive = ws.path("bundle.zip");
        create_archive(
            &CreateRequest::new(vec![ws.path("bundle")], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();

        let cancel = CancelFlag::new();
        let cancel_from_sink = cancel.clone();
        let sink: ProgressSink = Arc::new(move |progress| {
            if progress.processed_entries >= 2 {
                cancel_from_sink.cancel();
            }
        });
        let dest = ws.path("dest");
        let result = extract_archive(&ExtractRequest::new(&archive, &dest), &cancel, Some(&sink));
        assert!(matches!(result, Err(ArchiveError::Cancelled)));
        assert!(!contains_temp_files(&dest));
    }

    #[test]
    fn limits_reject_oversized_and_too_many_entries() {
        let ws = TempWorkspace::new();
        ws.write_file("big/payload.bin", &"x".repeat(1024));
        ws.write_file("big/extra.txt", "y");
        let archive = ws.path("big.zip");
        create_archive(
            &CreateRequest::new(vec![ws.path("big")], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();

        let mut oversized = ExtractRequest::new(&archive, ws.path("dest1"));
        oversized.limits.max_file_bytes = 16;
        let result = extract_archive(&oversized, &CancelFlag::new(), None);
        assert!(matches!(result, Err(ArchiveError::LimitExceeded(_))));
        assert!(!contains_temp_files(&ws.path("dest1")));

        let mut too_many = ExtractRequest::new(&archive, ws.path("dest2"));
        too_many.limits.max_entries = 1;
        let result = extract_archive(&too_many, &CancelFlag::new(), None);
        assert!(matches!(result, Err(ArchiveError::LimitExceeded(_))));
    }

    #[test]
    fn create_destination_conflict_policies() {
        let ws = TempWorkspace::new();
        let source = ws.write_file("a.txt", "data");
        let archive = ws.path("out.zip");
        create_archive(
            &CreateRequest::new(vec![source.clone()], &archive),
            &CancelFlag::new(),
            None,
        )
        .unwrap();

        let mut skip = CreateRequest::new(vec![source.clone()], &archive);
        skip.conflict = ConflictPolicy::Skip;
        let skipped = create_archive(&skip, &CancelFlag::new(), None).unwrap();
        assert_eq!(skipped.entries, 0);

        let mut rename = CreateRequest::new(vec![source], &archive);
        rename.conflict = ConflictPolicy::Rename;
        let renamed = create_archive(&rename, &CancelFlag::new(), None).unwrap();
        assert!(renamed.archive_path.ends_with("out (1).zip"));
        assert!(ws.path("out (1).zip").exists());
    }

    #[test]
    fn service_tracks_jobs_and_cancellation() {
        let service = ArchiveService::new();
        let job = service.create_job();
        let id = job.id().to_string();
        assert!(!job.is_cancelled());
        assert!(service.cancel_job(&id));
        assert!(job.is_cancelled());
        drop(job);
        assert!(!service.cancel_job(&id));
    }
}
