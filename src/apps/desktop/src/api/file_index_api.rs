//! 系统级文件名索引服务（SQLite + 后台扫描）。
//!
//! 文件窗口的 Ctrl+K 全局搜索走这里：后台线程遍历根目录写入 SQLite，
//! 查询按 `name_lower LIKE '%q%'` 匹配（可附加扩展名过滤），不阻塞界面。
//!
//! 事件：`fb://index-progress`（`FbIndexProgressEvent`）

use ai00_x_core::infrastructure::PathManager;
use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const INDEX_PROGRESS_EVENT: &str = "fb://index-progress";
const INDEX_UPDATED_EVENT: &str = "fb://index-updated";
const BATCH_SIZE: usize = 2000;
const MAX_DEPTH: usize = 32;
const PROGRESS_EMIT_INTERVAL_MS: u128 = 250;

type IndexRow = (String, String, String, String, bool, u64, i64);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbIndexStatus {
    pub state: String,
    pub indexed: u64,
    pub current: String,
    pub roots: Vec<String>,
    pub last_built_ms: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbIndexProgressEvent {
    pub state: String,
    pub indexed: u64,
    pub current: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbIndexEntry {
    pub path: String,
    pub name: String,
    pub is_directory: bool,
    pub size: u64,
    pub modified_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbIndexSearchResponse {
    pub results: Vec<FbIndexEntry>,
    pub total: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbIndexStartRequest {
    #[serde(default)]
    pub roots: Option<Vec<String>>,
    /// 额外排除的目录名（不区分大小写，仅匹配目录名）。
    #[serde(default)]
    pub exclude: Option<Vec<String>>,
}

fn normalize_excludes(list: &[String]) -> HashSet<String> {
    list.iter()
        .map(|name| name.trim().to_lowercase())
        .filter(|name| !name.is_empty())
        .collect()
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FbIndexSearchRequest {
    pub query: String,
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub offset: Option<u32>,
    #[serde(default)]
    pub extensions: Option<Vec<String>>,
    #[serde(default)]
    pub min_size: Option<u64>,
    #[serde(default)]
    pub max_size: Option<u64>,
    #[serde(default)]
    pub modified_after_ms: Option<i64>,
    #[serde(default)]
    pub modified_before_ms: Option<i64>,
    /// `file` / `folder`（空或未知值不过滤）。
    #[serde(default)]
    pub kind: Option<String>,
}

struct IndexQuery {
    clauses: String,
    values: Vec<SqlValue>,
}

/// 把搜索请求编译成 SQL 条件（`?1..` 占位符与值一一对应）；无任何条件时返回 `None`。
fn build_index_query(request: &FbIndexSearchRequest) -> Option<IndexQuery> {
    let query = request.query.trim().to_lowercase();
    let extensions: Vec<String> = request
        .extensions
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|ext| ext.trim().trim_start_matches('.').to_lowercase())
        .filter(|ext| !ext.is_empty())
        .collect();
    let kind = request
        .kind
        .as_deref()
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty());
    let has_filters = !extensions.is_empty()
        || request.min_size.is_some()
        || request.max_size.is_some()
        || request.modified_after_ms.is_some()
        || request.modified_before_ms.is_some()
        || kind.is_some();
    if query.is_empty() && !has_filters {
        return None;
    }
    let mut clauses: Vec<String> = Vec::new();
    let mut values: Vec<SqlValue> = Vec::new();
    if !query.is_empty() {
        values.push(SqlValue::Text(format!("%{}%", escape_like(&query))));
        clauses.push(format!("name_lower LIKE ?{} ESCAPE '\\'", values.len()));
    }
    if !extensions.is_empty() {
        let mut ext_clauses = Vec::new();
        for ext in &extensions {
            values.push(SqlValue::Text(format!("%.{}", escape_like(ext))));
            ext_clauses.push(format!("name_lower LIKE ?{} ESCAPE '\\'", values.len()));
        }
        clauses.push(format!("({})", ext_clauses.join(" OR ")));
    }
    if request.min_size.is_some() || request.max_size.is_some() {
        clauses.push("is_dir = 0".to_string());
        if let Some(min) = request.min_size {
            values.push(SqlValue::Integer(i64::try_from(min).unwrap_or(i64::MAX)));
            clauses.push(format!("size >= ?{}", values.len()));
        }
        if let Some(max) = request.max_size {
            values.push(SqlValue::Integer(i64::try_from(max).unwrap_or(i64::MAX)));
            clauses.push(format!("size <= ?{}", values.len()));
        }
    }
    if let Some(after) = request.modified_after_ms {
        values.push(SqlValue::Integer(after));
        clauses.push(format!("modified_ms >= ?{}", values.len()));
    }
    if let Some(before) = request.modified_before_ms {
        values.push(SqlValue::Integer(before));
        clauses.push(format!("modified_ms <= ?{}", values.len()));
    }
    match kind.as_deref() {
        Some("folder") | Some("dir") | Some("directory") => clauses.push("is_dir = 1".to_string()),
        Some("file") => clauses.push("is_dir = 0".to_string()),
        _ => {}
    }
    Some(IndexQuery {
        clauses: clauses.join(" AND "),
        values,
    })
}

struct IndexRuntime {
    scanning: AtomicBool,
    cancel: AtomicBool,
    indexed: AtomicU64,
    current: Mutex<String>,
    roots: Mutex<Vec<String>>,
}

fn runtime() -> &'static IndexRuntime {
    static RT: OnceLock<IndexRuntime> = OnceLock::new();
    RT.get_or_init(|| IndexRuntime {
        scanning: AtomicBool::new(false),
        cancel: AtomicBool::new(false),
        indexed: AtomicU64::new(0),
        current: Mutex::new(String::new()),
        roots: Mutex::new(Vec::new()),
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn system_time_ms(time: Option<SystemTime>) -> i64 {
    time.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn open_db(path_manager: &PathManager) -> Result<Connection, String> {
    let dir = path_manager.user_data_dir().join("file-index");
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建索引目录：{e}"))?;
    let conn =
        Connection::open(dir.join("index.db")).map_err(|e| format!("无法打开索引库：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS files (
            path TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            name_lower TEXT NOT NULL,
            dir TEXT NOT NULL,
            is_dir INTEGER NOT NULL,
            size INTEGER NOT NULL,
            modified_ms INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_files_name_lower ON files(name_lower);
         CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )
    .map_err(|e| format!("无法初始化索引库：{e}"))?;
    Ok(conn)
}

fn emit_progress(app: &AppHandle, state: &str, indexed: u64, current: &str, error: Option<String>) {
    let event = FbIndexProgressEvent {
        state: state.to_string(),
        indexed,
        current: current.to_string(),
        error,
    };
    let _ = app.emit(INDEX_PROGRESS_EVENT, event);
}

fn is_excluded_dir(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "windows"
            | "$recycle.bin"
            | "system volume information"
            | "programdata"
            | "recovery"
            | "perflogs"
            | "program files"
            | "program files (x86)"
            | "config.msi"
            | "msocache"
    )
}

fn default_roots() -> Vec<String> {
    #[cfg(windows)]
    {
        let mut roots = Vec::new();
        for letter in b'A'..=b'Z' {
            let root = format!("{}:\\", char::from(letter));
            if Path::new(&root).is_dir() {
                roots.push(root);
            }
        }
        roots
    }
    #[cfg(not(windows))]
    {
        vec!["/".to_string()]
    }
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '%' | '_' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn flush_batch(conn: &mut Connection, batch: &mut Vec<IndexRow>) -> Result<(), String> {
    if batch.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare_cached(
                "INSERT OR REPLACE INTO files(path, name, name_lower, dir, is_dir, size, modified_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|e| e.to_string())?;
        for row in batch.iter() {
            stmt.execute(params![
                row.0,
                row.1,
                row.2,
                row.3,
                if row.4 { 1i64 } else { 0i64 },
                i64::try_from(row.5).unwrap_or(i64::MAX),
                row.6,
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    batch.clear();
    Ok(())
}

fn run_index_worker(
    app: &AppHandle,
    path_manager: &PathManager,
    roots: &[String],
    extra_exclude: &HashSet<String>,
) -> Result<u64, String> {
    let rt = runtime();
    let mut conn = open_db(path_manager)?;
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM files", [])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    emit_progress(app, "scanning", 0, "", None);
    let mut last_emit = Instant::now();
    let mut indexed: u64 = 0;
    let mut batch: Vec<IndexRow> = Vec::with_capacity(BATCH_SIZE);
    let mut stack: Vec<(PathBuf, usize)> = roots.iter().map(|r| (PathBuf::from(r), 0)).collect();
    let mut cancelled = false;

    while let Some((dir, depth)) = stack.pop() {
        if rt.cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let dir_string = dir.to_string_lossy().to_string();
        for entry in entries.flatten() {
            if rt.cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let is_dir = file_type.is_dir();
            if is_dir
                && (is_excluded_dir(&name) || extra_exclude.contains(&name.to_ascii_lowercase()))
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            batch.push((
                path.to_string_lossy().to_string(),
                name.clone(),
                name.to_lowercase(),
                dir_string.clone(),
                is_dir,
                if is_dir { 0 } else { meta.len() },
                system_time_ms(meta.modified().ok()),
            ));
            indexed += 1;
            rt.indexed.store(indexed, Ordering::Relaxed);
            if is_dir && depth < MAX_DEPTH {
                stack.push((path, depth + 1));
            }
            if batch.len() >= BATCH_SIZE {
                flush_batch(&mut conn, &mut batch)?;
                if last_emit.elapsed().as_millis() >= PROGRESS_EMIT_INTERVAL_MS {
                    if let Ok(mut current) = rt.current.lock() {
                        *current = dir_string.clone();
                    }
                    emit_progress(app, "scanning", indexed, &dir_string, None);
                    last_emit = Instant::now();
                }
            }
        }
        if cancelled {
            break;
        }
    }
    flush_batch(&mut conn, &mut batch)?;
    if !cancelled {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO meta(key, value) VALUES ('last_built_ms', ?1)",
            params![now_ms().to_string()],
        );
    }
    if let Ok(mut current) = rt.current.lock() {
        current.clear();
    }
    Ok(indexed)
}

// ---------------------------------------------------------------------------
// 增量监听：索引完成后用 notify 监听根目录，变更去抖后增量更新 SQLite
// ---------------------------------------------------------------------------

fn index_watcher_slot() -> &'static Mutex<Option<RecommendedWatcher>> {
    static WATCHER: OnceLock<Mutex<Option<RecommendedWatcher>>> = OnceLock::new();
    WATCHER.get_or_init(|| Mutex::new(None))
}

fn stop_index_watcher() {
    if let Ok(mut guard) = index_watcher_slot().lock() {
        *guard = None;
    }
}

fn remove_index_path(conn: &Connection, path: &Path) -> Result<u64, String> {
    let path_string = path.to_string_lossy().to_string();
    let prefix = format!("{}%", escape_like(&format!("{path_string}\\")));
    conn.execute(
        "DELETE FROM files WHERE path = ?1 OR path LIKE ?2 ESCAPE '\\'",
        params![path_string, prefix],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.changes())
}

fn upsert_index_path(
    conn: &Connection,
    path: &Path,
    excludes: &HashSet<String>,
    depth: usize,
) -> Result<u64, String> {
    if depth > MAX_DEPTH {
        return Ok(0);
    }
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return Ok(0);
    };
    if meta.file_type().is_symlink() {
        return Ok(0);
    }
    let Some(name) = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
    else {
        return Ok(0);
    };
    let is_dir = meta.is_dir();
    if is_dir && (is_excluded_dir(&name) || excludes.contains(&name.to_ascii_lowercase())) {
        return Ok(0);
    }
    let dir_string = path
        .parent()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    conn.execute(
        "INSERT OR REPLACE INTO files(path, name, name_lower, dir, is_dir, size, modified_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            path.to_string_lossy().to_string(),
            name,
            name.to_lowercase(),
            dir_string,
            if is_dir { 1i64 } else { 0i64 },
            if is_dir {
                0i64
            } else {
                i64::try_from(meta.len()).unwrap_or(i64::MAX)
            },
            system_time_ms(meta.modified().ok()),
        ],
    )
    .map_err(|e| e.to_string())?;
    let mut changed = 1u64;
    if is_dir {
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                changed += upsert_index_path(conn, &entry.path(), excludes, depth + 1)?;
            }
        }
    }
    Ok(changed)
}

fn apply_index_events(
    path_manager: &PathManager,
    excludes: &HashSet<String>,
    events: &[Event],
) -> Result<u64, String> {
    let mut conn = open_db(path_manager)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut changed: u64 = 0;
    for event in events {
        match &event.kind {
            EventKind::Access(_) => continue,
            EventKind::Remove(_) => {
                for path in &event.paths {
                    changed += remove_index_path(&tx, path)?;
                }
            }
            EventKind::Modify(ModifyKind::Name(_)) if event.paths.len() >= 2 => {
                changed += remove_index_path(&tx, &event.paths[0])?;
                changed += upsert_index_path(&tx, &event.paths[1], excludes, 0)?;
            }
            EventKind::Modify(ModifyKind::Name(_)) => {
                for path in &event.paths {
                    if path.exists() {
                        changed += upsert_index_path(&tx, path, excludes, 0)?;
                    } else {
                        changed += remove_index_path(&tx, path)?;
                    }
                }
            }
            _ => {
                for path in &event.paths {
                    if path.exists() {
                        changed += upsert_index_path(&tx, path, excludes, 0)?;
                    } else {
                        changed += remove_index_path(&tx, path)?;
                    }
                }
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(changed)
}

fn emit_index_updated(app: &AppHandle, path_manager: &PathManager) {
    let Ok(conn) = open_db(path_manager) else {
        return;
    };
    let indexed: u64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
        .unwrap_or(0);
    let event = FbIndexProgressEvent {
        state: if indexed > 0 { "ready" } else { "idle" }.to_string(),
        indexed,
        current: String::new(),
        error: None,
    };
    let _ = app.emit(INDEX_UPDATED_EVENT, event);
}

fn start_index_watcher(
    app: &AppHandle,
    path_manager: &PathManager,
    roots: &[String],
    extra_exclude: &HashSet<String>,
) {
    stop_index_watcher();
    let (tx, rx) = mpsc::channel::<Event>();
    let watcher = match notify::recommended_watcher(move |result: notify::Result<Event>| {
        if let Ok(event) = result {
            let _ = tx.send(event);
        }
    }) {
        Ok(watcher) => watcher,
        Err(error) => {
            log::warn!("[file-index] watcher init failed: {error}");
            return;
        }
    };
    let mut watcher = watcher;
    for root in roots {
        let path = Path::new(root);
        if path.is_dir() {
            if let Err(error) = watcher.watch(path, RecursiveMode::Recursive) {
                log::warn!("[file-index] watch {} failed: {error}", path.display());
            }
        }
    }
    if let Ok(mut guard) = index_watcher_slot().lock() {
        *guard = Some(watcher);
    }
    let pm = path_manager.clone();
    let excludes = extra_exclude.clone();
    let app_handle = app.clone();
    thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut events = vec![first];
            while let Ok(event) = rx.recv_timeout(Duration::from_millis(400)) {
                events.push(event);
                if events.len() >= 4096 {
                    break;
                }
            }
            match apply_index_events(&pm, &excludes, &events) {
                Ok(changed) if changed > 0 => emit_index_updated(&app_handle, &pm),
                Ok(_) => {}
                Err(error) => log::warn!("[file-index] incremental update failed: {error}"),
            }
        }
    });
}

#[tauri::command]
pub async fn fb_index_status(
    path_manager: tauri::State<'_, Arc<PathManager>>,
) -> Result<FbIndexStatus, String> {
    let rt = runtime();
    let scanning = rt.scanning.load(Ordering::Relaxed);
    let pm = path_manager.inner().clone();
    let (count, last_built_ms) = tauri::async_runtime::spawn_blocking(move || -> (u64, i64) {
        let Ok(conn) = open_db(&pm) else {
            return (0, 0);
        };
        let count: u64 = conn
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
            .unwrap_or(0);
        let last: String = conn
            .query_row(
                "SELECT value FROM meta WHERE key='last_built_ms'",
                [],
                |row| row.get(0),
            )
            .unwrap_or_default();
        (count, last.parse::<i64>().unwrap_or(0))
    })
    .await
    .unwrap_or((0, 0));
    let indexed = if scanning {
        rt.indexed.load(Ordering::Relaxed)
    } else {
        count
    };
    let state = if scanning {
        "scanning"
    } else if count > 0 {
        "ready"
    } else {
        "idle"
    };
    let current = rt
        .current
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    let roots = rt
        .roots
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    Ok(FbIndexStatus {
        state: state.to_string(),
        indexed,
        current,
        roots,
        last_built_ms,
    })
}

#[tauri::command]
pub async fn fb_index_start(
    app: AppHandle,
    path_manager: tauri::State<'_, Arc<PathManager>>,
    request: FbIndexStartRequest,
) -> Result<(), String> {
    let rt = runtime();
    if rt.scanning.swap(true, Ordering::SeqCst) {
        return Err("索引正在构建中".into());
    }
    stop_index_watcher();
    rt.cancel.store(false, Ordering::Relaxed);
    rt.indexed.store(0, Ordering::Relaxed);
    if let Ok(mut current) = rt.current.lock() {
        current.clear();
    }
    let roots = request
        .roots
        .filter(|list| !list.is_empty())
        .unwrap_or_else(default_roots);
    if roots.is_empty() {
        rt.scanning.store(false, Ordering::SeqCst);
        return Err("没有可索引的根目录".into());
    }
    if let Ok(mut stored) = rt.roots.lock() {
        *stored = roots.clone();
    }
    let extra_exclude = normalize_excludes(request.exclude.as_deref().unwrap_or(&[]));
    let pm = path_manager.inner().clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = run_index_worker(&app_handle, &pm, &roots, &extra_exclude);
        rt.scanning.store(false, Ordering::SeqCst);
        match result {
            Ok(indexed) => {
                let final_state = if indexed > 0 { "ready" } else { "idle" };
                emit_progress(&app_handle, final_state, indexed, "", None);
                if indexed > 0 {
                    start_index_watcher(&app_handle, &pm, &roots, &extra_exclude);
                }
            }
            Err(message) => {
                emit_progress(
                    &app_handle,
                    "idle",
                    rt.indexed.load(Ordering::Relaxed),
                    "",
                    Some(message),
                );
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn fb_index_stop() -> Result<bool, String> {
    let rt = runtime();
    if !rt.scanning.load(Ordering::Relaxed) {
        return Ok(false);
    }
    rt.cancel.store(true, Ordering::Relaxed);
    Ok(true)
}

#[tauri::command]
pub async fn fb_index_clear(
    path_manager: tauri::State<'_, Arc<PathManager>>,
) -> Result<(), String> {
    let rt = runtime();
    if rt.scanning.load(Ordering::Relaxed) {
        return Err("索引正在构建中，请先停止".into());
    }
    stop_index_watcher();
    let pm = path_manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = open_db(&pm)?;
        conn.execute("DELETE FROM files", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM meta", [])
            .map_err(|e| e.to_string())?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn fb_index_search(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    request: FbIndexSearchRequest,
) -> Result<FbIndexSearchResponse, String> {
    let Some(built) = build_index_query(&request) else {
        return Ok(FbIndexSearchResponse {
            results: Vec::new(),
            total: 0,
        });
    };
    let limit = request.limit.unwrap_or(100).clamp(1, 500);
    let offset = request.offset.unwrap_or(0).min(1_000_000);
    let pm = path_manager.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let conn = open_db(&pm)?;
        let clauses = built.clauses;
        let values = built.values;
        let total: u64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM files WHERE {clauses}"),
                params_from_iter(values.iter()),
                |row| row.get(0),
            )
            .unwrap_or(0);
        let mut stmt = conn
            .prepare(&format!(
                "SELECT path, name, is_dir, size, modified_ms FROM files
                 WHERE {clauses}
                 ORDER BY is_dir DESC, name_lower ASC
                 LIMIT {limit} OFFSET {offset}"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(values.iter()), |row| {
                Ok(FbIndexEntry {
                    path: row.get(0)?,
                    name: row.get(1)?,
                    is_directory: row.get::<_, i64>(2)? != 0,
                    size: row.get::<_, i64>(3)?.max(0) as u64,
                    modified_ms: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut results = Vec::new();
        for row in rows.flatten() {
            results.push(row);
        }
        Ok(FbIndexSearchResponse { results, total })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_like_escapes_wildcards() {
        assert_eq!(escape_like("100%_a\\b"), "100\\%\\_a\\\\b");
        assert_eq!(escape_like("plain"), "plain");
    }

    #[test]
    fn excluded_dirs_match_case_insensitive() {
        assert!(is_excluded_dir("Windows"));
        assert!(is_excluded_dir("$RECYCLE.BIN"));
        assert!(is_excluded_dir("Program Files (x86)"));
        assert!(!is_excluded_dir("Projects"));
    }

    #[test]
    fn normalize_excludes_trims_and_lowercases() {
        let set = normalize_excludes(&[" Node_Modules ".into(), "".into(), "Dist".into()]);
        assert!(set.contains("node_modules"));
        assert!(set.contains("dist"));
        assert_eq!(set.len(), 2);
    }

    #[test]
    fn remove_index_path_deletes_directory_subtree() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE files (path TEXT PRIMARY KEY, name TEXT NOT NULL, name_lower TEXT NOT NULL, dir TEXT NOT NULL, is_dir INTEGER NOT NULL, size INTEGER NOT NULL, modified_ms INTEGER NOT NULL);",
        )
        .unwrap();
        for path in [
            "C:\\data\\dir",
            "C:\\data\\dir\\a.txt",
            "C:\\data\\dir\\sub\\b.txt",
            "C:\\data\\dir2\\c.txt",
        ] {
            conn.execute(
                "INSERT INTO files VALUES (?1, ?2, ?2, '', 0, 0, 0)",
                params![path, path],
            )
            .unwrap();
        }
        let removed = remove_index_path(&conn, Path::new("C:\\data\\dir")).unwrap();
        assert_eq!(removed, 3);
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, 1);
    }

    #[test]
    fn build_query_applies_filters_without_text() {
        let request = FbIndexSearchRequest {
            query: "   ".into(),
            extensions: Some(vec!["MD".into(), ".txt".into()]),
            min_size: Some(1024),
            max_size: Some(4096),
            modified_after_ms: Some(1000),
            modified_before_ms: Some(2000),
            kind: Some("file".into()),
            ..Default::default()
        };
        let built = build_index_query(&request).expect("filters should produce a query");
        assert!(built.clauses.contains("is_dir = 0"));
        assert!(built.clauses.contains("size >= ?3"));
        assert!(built.clauses.contains("size <= ?4"));
        assert!(built.clauses.contains("modified_ms >= ?5"));
        assert!(built.clauses.contains("modified_ms <= ?6"));
        assert_eq!(built.values.len(), 6);
        let empty = FbIndexSearchRequest {
            query: "   ".into(),
            ..Default::default()
        };
        assert!(build_index_query(&empty).is_none());
    }
}
