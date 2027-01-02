//! Cancellation token and progress reporting for archive jobs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::error::{ArchiveError, ArchiveResult};
use super::types::{ArchivePhase, ArchiveProgress};

/// Minimum interval between byte-driven progress callbacks.
const EMIT_INTERVAL: Duration = Duration::from_millis(100);

/// Thread-safe cancellation flag shared between a job handle and its worker.
#[derive(Debug, Clone, Default)]
pub struct CancelFlag(Arc<AtomicBool>);

impl CancelFlag {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    /// Returns [`ArchiveError::Cancelled`] once cancellation has been requested.
    pub fn check(&self) -> ArchiveResult<()> {
        if self.is_cancelled() {
            Err(ArchiveError::Cancelled)
        } else {
            Ok(())
        }
    }
}

/// Progress callback type used by extract/create operations.
pub type ProgressSink = Arc<dyn Fn(ArchiveProgress) + Send + Sync>;

/// Tracks progress and throttles callbacks to [`EMIT_INTERVAL`].
pub(crate) struct ProgressTracker {
    phase: ArchivePhase,
    sink: Option<ProgressSink>,
    total_entries: usize,
    total_bytes: u64,
    processed_entries: usize,
    processed_bytes: u64,
    current_entry: Option<String>,
    last_emit: Instant,
}

impl ProgressTracker {
    pub(crate) fn new(
        phase: ArchivePhase,
        sink: Option<&ProgressSink>,
        total_entries: usize,
        total_bytes: u64,
    ) -> Self {
        Self {
            phase,
            sink: sink.cloned(),
            total_entries,
            total_bytes,
            processed_entries: 0,
            processed_bytes: 0,
            current_entry: None,
            last_emit: Instant::now(),
        }
    }

    pub(crate) fn begin_entry(&mut self, name: &str) {
        self.current_entry = Some(name.to_string());
        self.emit(true);
    }

    pub(crate) fn add_bytes(&mut self, bytes: u64) {
        self.processed_bytes = self.processed_bytes.saturating_add(bytes);
        self.emit(false);
    }

    pub(crate) fn finish_entry(&mut self) {
        self.processed_entries = self.processed_entries.saturating_add(1);
        self.current_entry = None;
        self.emit(true);
    }

    fn emit(&mut self, force: bool) {
        let Some(sink) = &self.sink else {
            return;
        };
        if !force && self.last_emit.elapsed() < EMIT_INTERVAL {
            return;
        }
        self.last_emit = Instant::now();
        sink(ArchiveProgress {
            phase: self.phase,
            processed_entries: self.processed_entries,
            total_entries: self.total_entries,
            processed_bytes: self.processed_bytes,
            total_bytes: self.total_bytes,
            current_entry: self.current_entry.clone(),
        });
    }
}
