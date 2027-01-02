//! 归档压缩解压命令：列表、异步解压/压缩（进度事件 + 取消）。
//!
//! 对应 core `service::archive`。解压/压缩在阻塞线程执行，命令立即返回
//! `jobId`，进度与结果通过 `archive://progress` / `archive://done` /
//! `archive://error` 事件广播。

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use ai00_x_core::service::archive::{
    list_archive, ArchiveError, ArchiveFormat, ArchiveListing, ArchivePhase, ArchiveProgress,
    ArchiveService, ConflictPolicy, CreateOutcome, CreateRequest, ExtractOutcome, ExtractRequest,
    ProgressSink,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const ARCHIVE_PROGRESS_EVENT: &str = "archive://progress";
const ARCHIVE_DONE_EVENT: &str = "archive://done";
const ARCHIVE_ERROR_EVENT: &str = "archive://error";

fn archive_service() -> &'static ArchiveService {
    static SERVICE: OnceLock<ArchiveService> = OnceLock::new();
    SERVICE.get_or_init(ArchiveService::new)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListRequest {
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExtractRequest {
    pub archive_path: String,
    pub destination: String,
    #[serde(default)]
    pub conflict: Option<ConflictPolicy>,
    #[serde(default)]
    pub format: Option<ArchiveFormat>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCreateRequest {
    pub sources: Vec<String>,
    pub destination: String,
    #[serde(default)]
    pub format: Option<ArchiveFormat>,
    #[serde(default)]
    pub compression_level: Option<u32>,
    #[serde(default)]
    pub conflict: Option<ConflictPolicy>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCancelRequest {
    pub job_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveJobStarted {
    pub job_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCancelResponse {
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveProgressEvent {
    pub job_id: String,
    pub phase: ArchivePhase,
    pub processed_entries: usize,
    pub total_entries: usize,
    pub processed_bytes: u64,
    pub total_bytes: u64,
    pub current_entry: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveDoneEvent {
    pub job_id: String,
    /// "extract" | "create"
    pub operation: &'static str,
    pub extract: Option<ExtractOutcome>,
    pub create: Option<CreateOutcome>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveErrorEvent {
    pub job_id: String,
    pub message: String,
    pub cancelled: bool,
}

fn progress_to_event(job_id: &str, progress: ArchiveProgress) -> ArchiveProgressEvent {
    ArchiveProgressEvent {
        job_id: job_id.to_string(),
        phase: progress.phase,
        processed_entries: progress.processed_entries,
        total_entries: progress.total_entries,
        processed_bytes: progress.processed_bytes,
        total_bytes: progress.total_bytes,
        current_entry: progress.current_entry,
    }
}

fn emit_done(
    app: &AppHandle,
    job_id: String,
    operation: &'static str,
    extract: Option<ExtractOutcome>,
    create: Option<CreateOutcome>,
) {
    let _ = app.emit(
        ARCHIVE_DONE_EVENT,
        ArchiveDoneEvent {
            job_id,
            operation,
            extract,
            create,
        },
    );
}

fn emit_error(app: &AppHandle, job_id: String, err: ArchiveError) {
    let cancelled = matches!(err, ArchiveError::Cancelled);
    let _ = app.emit(
        ARCHIVE_ERROR_EVENT,
        ArchiveErrorEvent {
            job_id,
            message: err.to_string(),
            cancelled,
        },
    );
}

/// 列出归档条目（不解压）。
#[tauri::command]
pub async fn archive_list(request: ArchiveListRequest) -> Result<ArchiveListing, String> {
    let path = PathBuf::from(request.path);
    tokio::task::spawn_blocking(move || list_archive(&path))
        .await
        .map_err(|err| format!("archive_list task failed: {err}"))?
        .map_err(|err| err.to_string())
}

/// 启动异步解压任务，立即返回 `jobId`；结果通过事件广播。
#[tauri::command]
pub async fn archive_extract_start(
    app: AppHandle,
    request: ArchiveExtractRequest,
) -> Result<ArchiveJobStarted, String> {
    let service = archive_service();
    let job = service.create_job();
    let job_id = job.id().to_string();
    let extract_request = ExtractRequest {
        archive_path: PathBuf::from(request.archive_path),
        destination: PathBuf::from(request.destination),
        conflict: request.conflict.unwrap_or_default(),
        limits: Default::default(),
        format: request.format,
    };

    let progress_app = app.clone();
    let progress_job_id = job_id.clone();
    let sink: ProgressSink = Arc::new(move |progress| {
        let payload = progress_to_event(&progress_job_id, progress);
        let _ = progress_app.emit(ARCHIVE_PROGRESS_EVENT, payload);
    });
    let task_job_id = job_id.clone();

    tokio::task::spawn_blocking(move || {
        let result = service.extract(&job, &extract_request, Some(&sink));
        drop(job);
        match result {
            Ok(outcome) => emit_done(&app, task_job_id, "extract", Some(outcome), None),
            Err(err) => emit_error(&app, task_job_id, err),
        }
    });

    Ok(ArchiveJobStarted { job_id })
}

/// 启动异步压缩任务，立即返回 `jobId`；结果通过事件广播。
#[tauri::command]
pub async fn archive_create_start(
    app: AppHandle,
    request: ArchiveCreateRequest,
) -> Result<ArchiveJobStarted, String> {
    if request.sources.is_empty() {
        return Err("no source files provided".to_string());
    }
    let service = archive_service();
    let job = service.create_job();
    let job_id = job.id().to_string();
    let create_request = CreateRequest {
        sources: request.sources.into_iter().map(PathBuf::from).collect(),
        destination: PathBuf::from(request.destination),
        format: request.format,
        compression_level: request.compression_level,
        conflict: request.conflict.unwrap_or_default(),
    };

    let progress_app = app.clone();
    let progress_job_id = job_id.clone();
    let sink: ProgressSink = Arc::new(move |progress| {
        let payload = progress_to_event(&progress_job_id, progress);
        let _ = progress_app.emit(ARCHIVE_PROGRESS_EVENT, payload);
    });
    let task_job_id = job_id.clone();

    tokio::task::spawn_blocking(move || {
        let result = service.create(&job, &create_request, Some(&sink));
        drop(job);
        match result {
            Ok(outcome) => emit_done(&app, task_job_id, "create", None, Some(outcome)),
            Err(err) => emit_error(&app, task_job_id, err),
        }
    });

    Ok(ArchiveJobStarted { job_id })
}

/// 取消正在运行的归档任务。
#[tauri::command]
pub async fn archive_cancel(
    request: ArchiveCancelRequest,
) -> Result<ArchiveCancelResponse, String> {
    Ok(ArchiveCancelResponse {
        cancelled: archive_service().cancel_job(&request.job_id),
    })
}
