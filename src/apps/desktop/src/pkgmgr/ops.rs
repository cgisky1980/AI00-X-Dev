//! 卸载操作队列与操作记录：单并发、事件广播、可取消。

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::Emitter;
use tokio::sync::Mutex as AsyncMutex;

use super::types::{OperationEvent, OperationRecord};

pub(crate) const EVENT_NAME: &str = "pkgmgr://operation";
const MAX_LOG: usize = 100;

#[derive(Debug, Clone)]
pub(crate) enum ExecOutcome {
    Succeeded {
        exit_code: Option<i32>,
        command_preview: String,
    },
    Failed {
        exit_code: Option<i32>,
        error: String,
        command_preview: Option<String>,
    },
    Cancelled {
        command_preview: Option<String>,
    },
}

struct OpsState {
    queue_lock: Arc<AsyncMutex<()>>,
    records: VecDeque<OperationRecord>,
    cancels: HashMap<String, Arc<AtomicBool>>,
    next_id: u64,
}

fn state() -> &'static Mutex<OpsState> {
    static STATE: OnceLock<Mutex<OpsState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(OpsState {
            queue_lock: Arc::new(AsyncMutex::new(())),
            records: VecDeque::new(),
            cancels: HashMap::new(),
            next_id: 1,
        })
    })
}

fn lock_state() -> MutexGuard<'static, OpsState> {
    state()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn emit(app: &tauri::AppHandle, event: &OperationEvent) {
    if let Err(error) = app.emit(EVENT_NAME, event) {
        log::warn!("pkgmgr: emit operation event failed: {error}");
    }
}

fn push_record(record: OperationRecord) {
    let mut guard = lock_state();
    guard.records.push_back(record);
    while guard.records.len() > MAX_LOG {
        guard.records.pop_front();
    }
}

/// 返回最近的卸载操作记录（按时间先后）。
pub(crate) fn log() -> Vec<OperationRecord> {
    lock_state().records.iter().cloned().collect()
}

/// 请求取消指定操作（当前正在执行的卸载进程会被结束）。
pub(crate) fn cancel(op_id: &str) -> Result<(), String> {
    let guard = lock_state();
    let Some(flag) = guard.cancels.get(op_id) else {
        return Err("没有找到进行中的操作".to_string());
    };
    flag.store(true, Ordering::SeqCst);
    Ok(())
}

/// 发起一批卸载：排队后按顺序逐个执行，整批完成后广播 finished 事件。
pub(crate) fn start_uninstall(
    app: tauri::AppHandle,
    package_ids: Vec<String>,
    mode: String,
) -> Result<String, String> {
    if package_ids.is_empty() {
        return Err("未选择要卸载的软件".to_string());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    let op_id = {
        let mut guard = lock_state();
        let id = format!("op-{}", guard.next_id);
        guard.next_id += 1;
        guard.cancels.insert(id.clone(), cancel.clone());
        id
    };
    let queue_lock = lock_state().queue_lock.clone();
    let task_op_id = op_id.clone();

    tauri::async_runtime::spawn(async move {
        let _queue_guard = queue_lock.lock().await;
        for package_id in package_ids {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            run_one(&app, &task_op_id, &package_id, &mode, &cancel).await;
        }
        lock_state().cancels.remove(&task_op_id);
        emit(
            &app,
            &OperationEvent {
                op_id: task_op_id,
                package_id: String::new(),
                package_name: String::new(),
                phase: "finished".to_string(),
                exit_code: None,
                error: None,
                command_preview: None,
                timestamp_ms: now_ms(),
            },
        );
    });

    Ok(op_id)
}

async fn run_one(
    app: &tauri::AppHandle,
    op_id: &str,
    package_id: &str,
    mode: &str,
    cancel: &Arc<AtomicBool>,
) {
    let started_at = now_ms();
    let name = super::package_display_name(package_id);
    emit(
        app,
        &OperationEvent {
            op_id: op_id.to_string(),
            package_id: package_id.to_string(),
            package_name: name.clone(),
            phase: "running".to_string(),
            exit_code: None,
            error: None,
            command_preview: None,
            timestamp_ms: started_at,
        },
    );

    let outcome = super::execute_uninstall(package_id, mode, cancel).await;
    let (phase, exit_code, error, preview) = match outcome {
        ExecOutcome::Succeeded {
            exit_code,
            command_preview,
        } => (
            "succeeded".to_string(),
            exit_code,
            None,
            Some(command_preview),
        ),
        ExecOutcome::Failed {
            exit_code,
            error,
            command_preview,
        } => (
            "failed".to_string(),
            exit_code,
            Some(error),
            command_preview,
        ),
        ExecOutcome::Cancelled { command_preview } => (
            "cancelled".to_string(),
            None,
            Some("已取消".to_string()),
            command_preview,
        ),
    };
    let finished_at = now_ms();
    emit(
        app,
        &OperationEvent {
            op_id: op_id.to_string(),
            package_id: package_id.to_string(),
            package_name: name.clone(),
            phase: phase.clone(),
            exit_code,
            error: error.clone(),
            command_preview: preview.clone(),
            timestamp_ms: finished_at,
        },
    );
    push_record(OperationRecord {
        op_id: op_id.to_string(),
        package_id: package_id.to_string(),
        package_name: name,
        phase,
        exit_code,
        error,
        command_preview: preview,
        started_at_ms: started_at,
        finished_at_ms: Some(finished_at),
    });
}
