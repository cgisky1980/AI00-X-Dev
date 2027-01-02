//! 内置看图系统图库索引（image-library）API。
//!
//! 提供：图库根目录管理（默认自有相册 + 用户添加目录/全盘）、扫描入库
//! （`<data>/image-library.sqlite3`，`ignore` 遍历 + 系统/缓存目录过滤）、
//! 结构化查询与关键词搜索、图片向量入库（与截图索引共用同一
//! `ai00-engine embed` 进程与 `SPACE`）、语义搜索 / 以图搜图 / 混合排序。
//! 模型不可用时语义搜索自动降级为关键词搜索。

use ai00_x_core::infrastructure::PathManager;
use base64::Engine as _;
use rusqlite::{params, params_from_iter, types::Value, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

use super::island_images;

const IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif",
];
/// 向量编码前图片最长边（与截图索引 `png480` 预处理保持一致）。
const EMBED_IMAGE_MAX_SIDE: u32 = 480;
/// 超过该像素数的图片不做向量编码（避免解码超大图占用大量内存）。
const MAX_EMBED_PIXELS: u64 = 64_000_000;

const EVENT_SCAN: &str = "image-studio://library-scan";
const EVENT_VECTORS: &str = "image-studio://library-vectors";

static SCAN_RUNNING: AtomicBool = AtomicBool::new(false);
static SCAN_CANCEL: AtomicBool = AtomicBool::new(false);
static VECTOR_RUNNING: AtomicBool = AtomicBool::new(false);
static VECTOR_CANCEL: AtomicBool = AtomicBool::new(false);

struct BoolGuard(&'static AtomicBool);

impl Drop for BoolGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn modified_ms_of(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn db_err(e: rusqlite::Error) -> String {
    format!("图库索引错误：{e}")
}

fn album_dir(pm: &PathManager) -> PathBuf {
    pm.user_data_dir().join("album")
}

fn db_path(pm: &PathManager) -> PathBuf {
    pm.user_data_dir().join("image-library.sqlite3")
}

fn open_db(pm: &PathManager) -> Result<Connection, String> {
    let path = db_path(pm);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建图库索引目录：{e}"))?;
    }
    let conn = Connection::open(&path).map_err(|e| format!("无法打开图库索引：{e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA foreign_keys=ON;",
    )
    .map_err(db_err)?;
    init_schema(&conn)?;
    Ok(conn)
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS roots(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            added_at INTEGER NOT NULL,
            last_scan_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS images(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            root_id INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
            path TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            ext TEXT NOT NULL,
            size INTEGER NOT NULL,
            mtime_ms INTEGER NOT NULL,
            width INTEGER,
            height INTEGER,
            indexed_at INTEGER NOT NULL,
            missing INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_images_root ON images(root_id);
        CREATE INDEX IF NOT EXISTS idx_images_ext ON images(ext);
        CREATE INDEX IF NOT EXISTS idx_images_name ON images(name);
        CREATE TABLE IF NOT EXISTS image_vectors(
            image_id INTEGER PRIMARY KEY REFERENCES images(id) ON DELETE CASCADE,
            space TEXT NOT NULL,
            dim INTEGER NOT NULL,
            vector BLOB NOT NULL,
            created_at INTEGER NOT NULL
        );",
    )
    .map_err(|e| format!("无法初始化图库索引：{e}"))
}

fn ensure_album_root(conn: &Connection, pm: &PathManager) -> Result<(), String> {
    let dir = album_dir(pm);
    let _ = std::fs::create_dir_all(&dir);
    let canonical = std::fs::canonicalize(&dir).unwrap_or(dir);
    let path = canonical.to_string_lossy().to_string();
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("album")
        .to_string();
    conn.execute(
        "INSERT OR IGNORE INTO roots(path, name, enabled, added_at) VALUES(?1, ?2, 1, ?3)",
        params![path, name, now_ms()],
    )
    .map_err(|e| format!("无法初始化相册根目录：{e}"))?;
    Ok(())
}

fn root_name_of(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            path.to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .to_string()
        })
}

// ---------------------------------------------------------------------------
// 根目录管理
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryRoot {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub enabled: bool,
    pub image_count: i64,
    pub last_scan_at: Option<i64>,
}

fn load_roots(conn: &Connection) -> Result<Vec<LibraryRoot>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT r.id, r.path, r.name, r.enabled, r.last_scan_at,
                (SELECT COUNT(*) FROM images i WHERE i.root_id = r.id AND i.missing = 0)
             FROM roots r ORDER BY r.id",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LibraryRoot {
                id: row.get(0)?,
                path: row.get(1)?,
                name: row.get(2)?,
                enabled: row.get::<_, i64>(3)? != 0,
                image_count: row.get(4)?,
                last_scan_at: row.get(5)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
}

#[tauri::command]
pub async fn image_library_roots(
    path_manager: tauri::State<'_, Arc<PathManager>>,
) -> Result<Vec<LibraryRoot>, String> {
    let pm = path_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_db(&pm)?;
        ensure_album_root(&conn, &pm)?;
        load_roots(&conn)
    })
    .await
    .map_err(|_| "读取图库根目录失败".to_string())?
}

#[tauri::command]
pub async fn image_library_add_root(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    path: String,
) -> Result<LibraryRoot, String> {
    let pm = path_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        let canonical = std::fs::canonicalize(&path).map_err(|e| format!("无法访问目录：{e}"))?;
        if !canonical.is_dir() {
            return Err("请选择文件夹".into());
        }
        let conn = open_db(&pm)?;
        ensure_album_root(&conn, &pm)?;
        let path_str = canonical.to_string_lossy().to_string();
        let name = root_name_of(&canonical);
        conn.execute(
            "INSERT OR IGNORE INTO roots(path, name, enabled, added_at) VALUES(?1, ?2, 1, ?3)",
            params![path_str, name, now_ms()],
        )
        .map_err(db_err)?;
        let root = load_roots(&conn)?
            .into_iter()
            .find(|item| item.path == path_str)
            .ok_or_else(|| "添加图库根目录失败".to_string())?;
        Ok(root)
    })
    .await
    .map_err(|_| "添加图库根目录失败".to_string())?
}

#[tauri::command]
pub async fn image_library_remove_root(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    id: i64,
) -> Result<(), String> {
    let pm = path_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_db(&pm)?;
        conn.execute("DELETE FROM roots WHERE id = ?1", [id])
            .map_err(db_err)?;
        Ok(())
    })
    .await
    .map_err(|_| "移除图库根目录失败".to_string())?
}

/// 列出本机可用磁盘根（Windows 为 C:\ 等，其他平台为 /）。
#[tauri::command]
pub fn image_library_list_drives() -> Vec<String> {
    #[cfg(windows)]
    {
        (b'A'..=b'Z')
            .map(|letter| format!("{}:\\", char::from(letter)))
            .filter(|path| Path::new(path).is_dir())
            .collect()
    }
    #[cfg(not(windows))]
    {
        vec!["/".to_string()]
    }
}

// ---------------------------------------------------------------------------
// 扫描入库
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub root_id: i64,
    /// scanning | done | cancelled | error
    pub phase: String,
    pub scanned: u64,
    pub added: u64,
    pub updated: u64,
    pub removed: u64,
    pub skipped: u64,
    pub current_dir: Option<String>,
    pub error: Option<String>,
}

fn blocked_dir_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "node_modules"
            | "target"
            | "windows"
            | "program files"
            | "program files (x86)"
            | "programdata"
            | "appdata"
            | "$recycle.bin"
            | "system volume information"
            | "recovery"
            | "perflogs"
            | "msocache"
            | "config.msi"
            | "boot"
            | "efi"
    ) || name.starts_with('.')
        || name.starts_with('$')
}

fn scan_roots(
    pm: &PathManager,
    root_id: Option<i64>,
    emit: &mut dyn FnMut(&ScanProgress),
) -> Result<(), String> {
    let conn = open_db(pm)?;
    ensure_album_root(&conn, pm)?;
    let roots: Vec<(i64, String)> = {
        let mut stmt = if root_id.is_some() {
            conn.prepare("SELECT id, path FROM roots WHERE id = ?1 AND enabled = 1")
                .map_err(db_err)?
        } else {
            conn.prepare("SELECT id, path FROM roots WHERE enabled = 1")
                .map_err(db_err)?
        };
        let mapped = if let Some(id) = root_id {
            stmt.query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(db_err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_err)?
        } else {
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(db_err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_err)?
        };
        mapped
    };
    if roots.is_empty() {
        return Err("没有可扫描的图库根目录".into());
    }
    let data_prefix = pm.user_data_dir().to_string_lossy().to_string();

    for (rid, root_path) in roots {
        let root = PathBuf::from(&root_path);
        if !root.is_dir() {
            emit(&ScanProgress {
                root_id: rid,
                phase: "error".into(),
                scanned: 0,
                added: 0,
                updated: 0,
                removed: 0,
                skipped: 0,
                current_dir: None,
                error: Some(format!("目录不存在：{root_path}")),
            });
            continue;
        }

        let mut existing: HashMap<String, (i64, i64, i64)> = HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT path, id, size, mtime_ms FROM images WHERE root_id = ?1")
                .map_err(db_err)?;
            let rows = stmt
                .query_map([rid], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                })
                .map_err(db_err)?;
            for row in rows {
                let (path, id, size, mtime) = row.map_err(db_err)?;
                existing.insert(path, (id, size, mtime));
            }
        }

        let mut progress = ScanProgress {
            root_id: rid,
            phase: "scanning".into(),
            scanned: 0,
            added: 0,
            updated: 0,
            removed: 0,
            skipped: 0,
            current_dir: Some(root_path.clone()),
            error: None,
        };
        emit(&progress);
        conn.execute_batch("BEGIN").map_err(db_err)?;

        let mut seen: HashSet<String> = HashSet::new();
        let mut last_emit = Instant::now();
        let walker = ignore::WalkBuilder::new(&root)
            .hidden(true)
            .git_ignore(true)
            .git_global(false)
            .git_exclude(false)
            .ignore(true)
            .parents(false)
            .follow_links(false)
            .filter_entry(|entry| {
                if entry.depth() == 0 {
                    return true;
                }
                let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                if !is_dir {
                    return true;
                }
                let name = entry.file_name().to_string_lossy();
                !blocked_dir_name(&name)
            })
            .build();

        for entry in walker {
            if SCAN_CANCEL.load(Ordering::SeqCst) {
                break;
            }
            let Ok(entry) = entry else {
                progress.skipped += 1;
                continue;
            };
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let path = entry.path();
            let Some(ext) = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
            else {
                continue;
            };
            if !IMAGE_EXTS.contains(&ext.as_str()) {
                continue;
            }
            let path_str = path.to_string_lossy().to_string();
            if path_str.starts_with(&data_prefix) {
                progress.skipped += 1;
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                progress.skipped += 1;
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            progress.scanned += 1;
            let size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
            let mtime_ms = modified_ms_of(&meta);
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_string();
            seen.insert(path_str.clone());
            match existing.get(&path_str) {
                Some((_, old_size, old_mtime)) if *old_size == size && *old_mtime == mtime_ms => {}
                Some((id, _, _)) => {
                    let dims = image::image_dimensions(path).ok();
                    let width = dims.map(|(w, _)| i64::from(w));
                    let height = dims.map(|(_, h)| i64::from(h));
                    conn.execute(
                        "UPDATE images SET name=?1, ext=?2, size=?3, mtime_ms=?4, width=?5, height=?6, indexed_at=?7, missing=0 WHERE id=?8",
                        params![name, ext, size, mtime_ms, width, height, now_ms(), id],
                    )
                    .map_err(db_err)?;
                    conn.execute("DELETE FROM image_vectors WHERE image_id = ?1", [id])
                        .map_err(db_err)?;
                    progress.updated += 1;
                }
                None => {
                    let dims = image::image_dimensions(path).ok();
                    let width = dims.map(|(w, _)| i64::from(w));
                    let height = dims.map(|(_, h)| i64::from(h));
                    conn.execute(
                        "INSERT INTO images(root_id, path, name, ext, size, mtime_ms, width, height, indexed_at, missing)
                         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,0)
                         ON CONFLICT(path) DO UPDATE SET
                            root_id=excluded.root_id, name=excluded.name, ext=excluded.ext,
                            size=excluded.size, mtime_ms=excluded.mtime_ms, width=excluded.width,
                            height=excluded.height, indexed_at=excluded.indexed_at, missing=0",
                        params![rid, path_str, name, ext, size, mtime_ms, width, height, now_ms()],
                    )
                    .map_err(db_err)?;
                    progress.added += 1;
                }
            }
            if last_emit.elapsed() >= Duration::from_millis(250) {
                progress.current_dir = path.parent().map(|p| p.to_string_lossy().to_string());
                emit(&progress);
                last_emit = Instant::now();
            }
        }

        for (path_str, (id, _, _)) in &existing {
            if !seen.contains(path_str) {
                conn.execute("DELETE FROM images WHERE id = ?1", params![id])
                    .map_err(db_err)?;
                progress.removed += 1;
            }
        }
        conn.execute(
            "UPDATE roots SET last_scan_at = ?1 WHERE id = ?2",
            params![now_ms(), rid],
        )
        .map_err(db_err)?;
        conn.execute_batch("COMMIT").map_err(db_err)?;

        let cancelled = SCAN_CANCEL.load(Ordering::SeqCst);
        progress.phase = if cancelled {
            "cancelled".into()
        } else {
            "done".into()
        };
        progress.current_dir = None;
        emit(&progress);
        if cancelled {
            break;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn image_library_scan(
    app: tauri::AppHandle,
    path_manager: tauri::State<'_, Arc<PathManager>>,
    root_id: Option<i64>,
) -> Result<(), String> {
    if SCAN_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有扫描任务进行中".into());
    }
    SCAN_CANCEL.store(false, Ordering::SeqCst);
    let pm = path_manager.inner().clone();
    std::thread::spawn(move || {
        let _guard = BoolGuard(&SCAN_RUNNING);
        let mut emit = |progress: &ScanProgress| {
            let _ = app.emit(EVENT_SCAN, progress);
        };
        if let Err(err) = scan_roots(&pm, root_id, &mut emit) {
            let _ = app.emit(
                EVENT_SCAN,
                &ScanProgress {
                    root_id: root_id.unwrap_or(0),
                    phase: "error".into(),
                    scanned: 0,
                    added: 0,
                    updated: 0,
                    removed: 0,
                    skipped: 0,
                    current_dir: None,
                    error: Some(err),
                },
            );
        }
    });
    Ok(())
}

#[tauri::command]
pub fn image_library_cancel_scan() {
    SCAN_CANCEL.store(true, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// 查询与搜索
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryImageItem {
    pub id: i64,
    pub root_id: i64,
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: i64,
    pub mtime_ms: i64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_vector: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryQueryRequest {
    pub root_id: Option<i64>,
    pub text: Option<String>,
    pub ext: Option<String>,
    /// name | modified | size
    pub sort: Option<String>,
    /// asc | desc
    pub dir: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryQueryResult {
    pub total: i64,
    pub items: Vec<LibraryImageItem>,
}

fn like_pattern(text: &str) -> String {
    let escaped = text
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

fn map_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryImageItem> {
    let width: Option<i64> = row.get(7)?;
    let height: Option<i64> = row.get(8)?;
    Ok(LibraryImageItem {
        id: row.get(0)?,
        root_id: row.get(1)?,
        path: row.get(2)?,
        name: row.get(3)?,
        ext: row.get(4)?,
        size: row.get(5)?,
        mtime_ms: row.get(6)?,
        width: width.and_then(|v| u32::try_from(v).ok()),
        height: height.and_then(|v| u32::try_from(v).ok()),
        has_vector: row.get(9)?,
    })
}

fn query_library(
    pm: &PathManager,
    request: &LibraryQueryRequest,
) -> Result<LibraryQueryResult, String> {
    let conn = open_db(pm)?;
    ensure_album_root(&conn, pm)?;
    let limit = request.limit.unwrap_or(200).clamp(1, 500);
    let offset = request.offset.unwrap_or(0);
    // WHERE 占位符从 ?1 开始且只绑定过滤参数（不含向量 space），
    // 这样 COUNT 查询不会多传参数；主查询再把 space / limit / offset 依次追加。
    let mut where_sql = String::from("WHERE i.missing = 0");
    let mut values: Vec<Value> = Vec::new();
    if let Some(rid) = request.root_id {
        values.push(Value::Integer(rid));
        where_sql.push_str(&format!(" AND i.root_id = ?{}", values.len()));
    }
    if let Some(ext) = request
        .ext
        .as_deref()
        .filter(|e| !e.is_empty() && *e != "all")
    {
        values.push(Value::Text(ext.to_ascii_lowercase()));
        where_sql.push_str(&format!(" AND i.ext = ?{}", values.len()));
    }
    if let Some(text) = request
        .text
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        values.push(Value::Text(like_pattern(text)));
        let p = values.len();
        where_sql.push_str(&format!(
            " AND (i.name LIKE ?{p} ESCAPE '\\' OR i.path LIKE ?{p} ESCAPE '\\')"
        ));
    }

    let total: i64 = {
        let sql = format!("SELECT COUNT(*) FROM images i {where_sql}");
        let mut stmt = conn.prepare(&sql).map_err(db_err)?;
        stmt.query_row(params_from_iter(values.iter()), |row| row.get(0))
            .map_err(db_err)?
    };

    let sort_col = match request.sort.as_deref() {
        Some("modified") => "i.mtime_ms",
        Some("size") => "i.size",
        _ => "i.name COLLATE NOCASE",
    };
    let direction = if request.dir.as_deref() == Some("desc") {
        "DESC"
    } else {
        "ASC"
    };
    let space_idx = values.len() + 1;
    let limit_idx = values.len() + 2;
    let offset_idx = values.len() + 3;
    values.push(Value::Text(island_images::SPACE.to_string()));
    values.push(Value::Integer(i64::from(limit)));
    values.push(Value::Integer(i64::from(offset)));
    let sql = format!(
        "SELECT i.id, i.root_id, i.path, i.name, i.ext, i.size, i.mtime_ms, i.width, i.height,
                EXISTS(SELECT 1 FROM image_vectors v WHERE v.image_id = i.id AND v.space = ?{space_idx})
         FROM images i {where_sql}
         ORDER BY {sort_col} {direction}, i.id
         LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(params_from_iter(values.iter()), map_item)
        .map_err(db_err)?;
    let items = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?;
    Ok(LibraryQueryResult { total, items })
}

#[tauri::command]
pub async fn image_library_query(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    request: LibraryQueryRequest,
) -> Result<LibraryQueryResult, String> {
    let pm = path_manager.inner().clone();
    tokio::task::spawn_blocking(move || query_library(&pm, &request))
        .await
        .map_err(|_| "查询图库失败".to_string())?
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchRequest {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub image_path: Option<String>,
    #[serde(default)]
    pub root_id: Option<i64>,
    #[serde(default)]
    pub ext: Option<String>,
    /// keyword | semantic | hybrid
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchHit {
    #[serde(flatten)]
    pub item: LibraryImageItem,
    pub score: f32,
    /// keyword | semantic | hybrid
    pub matched_by: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchResponse {
    pub items: Vec<LibrarySearchHit>,
    pub degraded: bool,
    pub message: Option<String>,
}

fn keyword_search(
    pm: &PathManager,
    request: &LibrarySearchRequest,
    limit: u32,
) -> Result<Vec<LibraryImageItem>, String> {
    let conn = open_db(pm)?;
    ensure_album_root(&conn, pm)?;
    let mut where_sql = String::from("WHERE i.missing = 0");
    let mut values: Vec<Value> = vec![Value::Text(island_images::SPACE.to_string())];
    if let Some(rid) = request.root_id {
        values.push(Value::Integer(rid));
        where_sql.push_str(&format!(" AND i.root_id = ?{}", values.len()));
    }
    if let Some(ext) = request
        .ext
        .as_deref()
        .filter(|e| !e.is_empty() && *e != "all")
    {
        values.push(Value::Text(ext.to_ascii_lowercase()));
        where_sql.push_str(&format!(" AND i.ext = ?{}", values.len()));
    }
    let text = request.query.as_deref().map(str::trim).unwrap_or("");
    let mut order_sql = String::from("i.mtime_ms DESC");
    if !text.is_empty() {
        values.push(Value::Text(like_pattern(text)));
        let p = values.len();
        where_sql.push_str(&format!(
            " AND (i.name LIKE ?{p} ESCAPE '\\' OR i.path LIKE ?{p} ESCAPE '\\')"
        ));
        values.push(Value::Text(text.to_lowercase()));
        let q = values.len();
        order_sql = format!(
            "CASE WHEN lower(i.name) = ?{q} THEN 0 WHEN lower(i.name) LIKE (?{q} || '%') THEN 1 ELSE 2 END, i.mtime_ms DESC"
        );
    }
    let limit_idx = values.len() + 1;
    values.push(Value::Integer(i64::from(limit)));
    let sql = format!(
        "SELECT i.id, i.root_id, i.path, i.name, i.ext, i.size, i.mtime_ms, i.width, i.height,
                EXISTS(SELECT 1 FROM image_vectors v WHERE v.image_id = i.id AND v.space = ?1)
         FROM images i {where_sql}
         ORDER BY {order_sql}
         LIMIT ?{limit_idx}"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(params_from_iter(values.iter()), map_item)
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
}

fn blob_to_vector(bytes: &[u8]) -> Option<Vec<f32>> {
    if bytes.len() != island_images::DIM * 4 {
        return None;
    }
    Some(
        bytes
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect(),
    )
}

fn vector_to_blob(vector: &[f32]) -> Vec<u8> {
    vector.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0f32;
    let mut norm_a = 0.0f32;
    let mut norm_b = 0.0f32;
    for (x, y) in a.iter().zip(b) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    if norm_a < 1e-12 || norm_b < 1e-12 {
        return 0.0;
    }
    (dot / (norm_a.sqrt() * norm_b.sqrt())).clamp(-1.0, 1.0)
}

/// 返回（按相似度降序的命中, 是否存在任何已索引向量）。
fn vector_search(
    pm: &PathManager,
    request: &LibrarySearchRequest,
    query: &[f32],
    limit: usize,
) -> Result<(Vec<(LibraryImageItem, f32)>, bool), String> {
    let conn = open_db(pm)?;
    ensure_album_root(&conn, pm)?;
    let mut sql = String::from(
        "SELECT i.id, i.root_id, i.path, i.name, i.ext, i.size, i.mtime_ms, i.width, i.height, v.vector
         FROM images i JOIN image_vectors v ON v.image_id = i.id AND v.space = ?1
         WHERE i.missing = 0",
    );
    let mut values: Vec<Value> = vec![Value::Text(island_images::SPACE.to_string())];
    if let Some(rid) = request.root_id {
        values.push(Value::Integer(rid));
        sql.push_str(&format!(" AND i.root_id = ?{}", values.len()));
    }
    if let Some(ext) = request
        .ext
        .as_deref()
        .filter(|e| !e.is_empty() && *e != "all")
    {
        values.push(Value::Text(ext.to_ascii_lowercase()));
        sql.push_str(&format!(" AND i.ext = ?{}", values.len()));
    }
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mut rows = stmt
        .query(params_from_iter(values.iter()))
        .map_err(db_err)?;
    let mut hits: Vec<(LibraryImageItem, f32)> = Vec::new();
    let mut any_vector = false;
    while let Some(row) = rows.next().map_err(db_err)? {
        any_vector = true;
        let blob: Vec<u8> = row.get(9).map_err(db_err)?;
        let Some(vector) = blob_to_vector(&blob) else {
            continue;
        };
        let score = cosine(query, &vector);
        let width: Option<i64> = row.get(7).map_err(db_err)?;
        let height: Option<i64> = row.get(8).map_err(db_err)?;
        let item = LibraryImageItem {
            id: row.get(0).map_err(db_err)?,
            root_id: row.get(1).map_err(db_err)?,
            path: row.get(2).map_err(db_err)?,
            name: row.get(3).map_err(db_err)?,
            ext: row.get(4).map_err(db_err)?,
            size: row.get(5).map_err(db_err)?,
            mtime_ms: row.get(6).map_err(db_err)?,
            width: width.and_then(|v| u32::try_from(v).ok()),
            height: height.and_then(|v| u32::try_from(v).ok()),
            has_vector: true,
        };
        let rank = hits.partition_point(|(_, s)| *s >= score);
        if rank < limit {
            hits.insert(rank, (item, score));
            hits.truncate(limit);
        }
    }
    Ok((hits, any_vector))
}

#[tauri::command]
pub async fn image_library_search(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    request: LibrarySearchRequest,
) -> Result<LibrarySearchResponse, String> {
    let pm = path_manager.inner().clone();
    let limit = request.limit.unwrap_or(60).clamp(1, 300);
    let limit_usize = usize::try_from(limit).unwrap_or(60);
    let mode = request.mode.clone().unwrap_or_else(|| {
        if request.image_path.is_some() {
            "semantic".into()
        } else {
            "keyword".into()
        }
    });

    let pm_kw = pm.clone();
    let req_kw = request.clone();
    let keyword_items = tokio::task::spawn_blocking(move || keyword_search(&pm_kw, &req_kw, limit))
        .await
        .map_err(|_| "搜索失败".to_string())??;
    let to_keyword_hits = |items: Vec<LibraryImageItem>| -> Vec<LibrarySearchHit> {
        items
            .into_iter()
            .map(|item| LibrarySearchHit {
                item,
                score: 1.0,
                matched_by: "keyword".into(),
            })
            .collect()
    };
    if mode == "keyword" {
        return Ok(LibrarySearchResponse {
            items: to_keyword_hits(keyword_items),
            degraded: false,
            message: None,
        });
    }

    let query_vector = if let Some(image_path) = request.image_path.clone() {
        let prep = tokio::task::spawn_blocking(move || image_to_png_base64(Path::new(&image_path)))
            .await
            .map_err(|_| "图片预处理失败".to_string())?;
        match prep {
            Ok(data) => island_images::encode_image_png(data).await,
            Err(err) => Err(err),
        }
    } else if let Some(text) = request
        .query
        .clone()
        .map(|q| q.trim().to_string())
        .filter(|q| !q.is_empty())
    {
        island_images::encode_text(text, false).await
    } else {
        Err("缺少查询内容".to_string())
    };
    let query_vector = match query_vector {
        Ok(vector) => vector,
        Err(err) => {
            return Ok(LibrarySearchResponse {
                items: to_keyword_hits(keyword_items),
                degraded: true,
                message: Some(format!("语义搜索不可用，已回退关键词搜索（{err}）")),
            });
        }
    };

    let pm_vec = pm.clone();
    let req_vec = request.clone();
    let qv = query_vector.clone();
    let (vector_hits, any_vector) =
        tokio::task::spawn_blocking(move || vector_search(&pm_vec, &req_vec, &qv, limit_usize))
            .await
            .map_err(|_| "搜索失败".to_string())??;
    if vector_hits.is_empty() && !any_vector {
        return Ok(LibrarySearchResponse {
            items: to_keyword_hits(keyword_items),
            degraded: true,
            message: Some("尚无向量索引，已回退关键词搜索".into()),
        });
    }
    if mode == "semantic" {
        return Ok(LibrarySearchResponse {
            items: vector_hits
                .into_iter()
                .map(|(item, score)| LibrarySearchHit {
                    item,
                    score,
                    matched_by: "semantic".into(),
                })
                .collect(),
            degraded: false,
            message: None,
        });
    }

    // hybrid：向量命中 + 关键词命中加权合并
    let mut merged: Vec<LibrarySearchHit> = vector_hits
        .into_iter()
        .map(|(item, score)| LibrarySearchHit {
            item,
            score,
            matched_by: "semantic".into(),
        })
        .collect();
    for kw in keyword_items {
        if let Some(existing) = merged.iter_mut().find(|hit| hit.item.path == kw.path) {
            existing.score = (existing.score + 0.3).min(1.0);
            existing.matched_by = "hybrid".into();
        } else if merged.len() < limit_usize {
            merged.push(LibrarySearchHit {
                item: kw,
                score: 0.4,
                matched_by: "keyword".into(),
            });
        }
    }
    merged.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    merged.truncate(limit_usize);
    Ok(LibrarySearchResponse {
        items: merged,
        degraded: false,
        message: None,
    })
}

// ---------------------------------------------------------------------------
// 图片向量入库与状态
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorProgress {
    /// indexing | done | cancelled | error
    pub phase: String,
    pub total: u64,
    pub processed: u64,
    pub indexed: u64,
    pub failed: u64,
    pub current: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorStatus {
    pub space: String,
    pub total: i64,
    pub indexed: i64,
    pub pending: i64,
    pub model_ready: bool,
}

fn embed_model_ready() -> bool {
    let dir = crate::embedding::get_embedding_dir().join("embeddinggemma-2-031f0d4b");
    dir.join("embeddinggemma-2-UD-Q4_K_XL.gguf").is_file()
        && dir.join("mmproj-Q8_0.gguf").is_file()
        && crate::llama_server_manager::find_engine_exe().is_some()
}

/// 读取图片 → 最长边缩到 480 → PNG → base64（与截图索引 `png480` 预处理一致）。
fn image_to_png_base64(path: &Path) -> Result<String, String> {
    let (width, height) =
        image::image_dimensions(path).map_err(|_| "无法读取图片尺寸".to_string())?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_EMBED_PIXELS {
        return Err("图片过大，跳过向量编码".into());
    }
    let reader = image::io::Reader::open(path)
        .map_err(|_| "无法打开图片".to_string())?
        .with_guessed_format()
        .map_err(|_| "无法识别图片格式".to_string())?;
    let img = reader.decode().map_err(|_| "无法解码图片".to_string())?;
    let resized = if width.max(height) > EMBED_IMAGE_MAX_SIDE {
        img.thumbnail(EMBED_IMAGE_MAX_SIDE, EMBED_IMAGE_MAX_SIDE)
    } else {
        img
    };
    let mut buf = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut buf);
    resized
        .write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| format!("无法编码图片：{e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
}

fn vector_targets(
    pm: &PathManager,
    root_id: Option<i64>,
    limit: Option<u32>,
) -> Result<Vec<(i64, String)>, String> {
    let conn = open_db(pm)?;
    ensure_album_root(&conn, pm)?;
    let mut sql = String::from(
        "SELECT i.id, i.path FROM images i
         WHERE i.missing = 0
           AND NOT EXISTS (SELECT 1 FROM image_vectors v WHERE v.image_id = i.id AND v.space = ?1)",
    );
    let mut values: Vec<Value> = vec![Value::Text(island_images::SPACE.to_string())];
    if let Some(rid) = root_id {
        values.push(Value::Integer(rid));
        sql.push_str(&format!(" AND i.root_id = ?{}", values.len()));
    }
    sql.push_str(" ORDER BY i.id");
    if let Some(limit) = limit {
        sql.push_str(&format!(" LIMIT {}", limit.clamp(1, 100_000)));
    }
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(params_from_iter(values.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
}

async fn run_vector_job(
    app: tauri::AppHandle,
    pm: Arc<PathManager>,
    root_id: Option<i64>,
    limit: Option<u32>,
) {
    let space = island_images::SPACE.to_string();
    let pm_targets = pm.clone();
    let targets = match tokio::task::spawn_blocking(move || {
        vector_targets(&pm_targets, root_id, limit)
    })
    .await
    {
        Ok(Ok(targets)) => targets,
        Ok(Err(err)) => {
            let _ = app.emit(
                EVENT_VECTORS,
                &VectorProgress {
                    phase: "error".into(),
                    total: 0,
                    processed: 0,
                    indexed: 0,
                    failed: 0,
                    current: None,
                    error: Some(err),
                },
            );
            return;
        }
        Err(_) => {
            let _ = app.emit(
                EVENT_VECTORS,
                &VectorProgress {
                    phase: "error".into(),
                    total: 0,
                    processed: 0,
                    indexed: 0,
                    failed: 0,
                    current: None,
                    error: Some("无法读取待编码图片列表".into()),
                },
            );
            return;
        }
    };

    let total = u64::try_from(targets.len()).unwrap_or(u64::MAX);
    let mut progress = VectorProgress {
        phase: "indexing".into(),
        total,
        processed: 0,
        indexed: 0,
        failed: 0,
        current: None,
        error: None,
    };
    let _ = app.emit(EVENT_VECTORS, &progress);

    for (id, path) in targets {
        if VECTOR_CANCEL.load(Ordering::SeqCst) {
            break;
        }
        progress.current = Some(path.clone());
        let path_for_prep = path.clone();
        let prep =
            tokio::task::spawn_blocking(move || image_to_png_base64(Path::new(&path_for_prep)))
                .await
                .map_err(|_| "图片预处理失败".to_string())
                .and_then(|result| result);
        let encoded = match prep {
            Ok(data) => island_images::encode_image_png(data).await,
            Err(err) => Err(err),
        };
        match encoded {
            Ok(vector) => {
                let pm_db = pm.clone();
                let space_db = space.clone();
                let blob = vector_to_blob(&vector);
                let dim = i64::try_from(island_images::DIM).unwrap_or(768);
                let written = tokio::task::spawn_blocking(move || -> Result<(), String> {
                    let conn = open_db(&pm_db)?;
                    conn.execute(
                        "INSERT INTO image_vectors(image_id, space, dim, vector, created_at)
                         VALUES(?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(image_id) DO UPDATE SET
                            space = excluded.space, dim = excluded.dim,
                            vector = excluded.vector, created_at = excluded.created_at",
                        params![id, space_db, dim, blob, now_ms()],
                    )
                    .map_err(db_err)?;
                    Ok(())
                })
                .await;
                match written {
                    Ok(Ok(())) => progress.indexed += 1,
                    _ => progress.failed += 1,
                }
            }
            Err(_) => progress.failed += 1,
        }
        progress.processed += 1;
        if progress.processed.is_multiple_of(3) || progress.processed == progress.total {
            let _ = app.emit(EVENT_VECTORS, &progress);
        }
    }

    progress.phase = if VECTOR_CANCEL.load(Ordering::SeqCst) {
        "cancelled".into()
    } else {
        "done".into()
    };
    progress.current = None;
    let _ = app.emit(EVENT_VECTORS, &progress);
}

#[tauri::command]
pub async fn image_library_index_vectors(
    app: tauri::AppHandle,
    path_manager: tauri::State<'_, Arc<PathManager>>,
    root_id: Option<i64>,
    limit: Option<u32>,
) -> Result<(), String> {
    if VECTOR_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有向量索引任务进行中".into());
    }
    VECTOR_CANCEL.store(false, Ordering::SeqCst);
    let pm = path_manager.inner().clone();
    let _task = tauri::async_runtime::spawn(async move {
        let _guard = BoolGuard(&VECTOR_RUNNING);
        run_vector_job(app, pm, root_id, limit).await;
    });
    Ok(())
}

#[tauri::command]
pub fn image_library_cancel_vectors() {
    VECTOR_CANCEL.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn image_library_vector_status(
    path_manager: tauri::State<'_, Arc<PathManager>>,
    root_id: Option<i64>,
) -> Result<VectorStatus, String> {
    let pm = path_manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_db(&pm)?;
        ensure_album_root(&conn, &pm)?;
        let space = island_images::SPACE;
        let total: i64 = if let Some(rid) = root_id {
            conn.query_row(
                "SELECT COUNT(*) FROM images WHERE missing = 0 AND root_id = ?1",
                [rid],
                |row| row.get(0),
            )
            .map_err(db_err)?
        } else {
            conn.query_row("SELECT COUNT(*) FROM images WHERE missing = 0", [], |row| {
                row.get(0)
            })
            .map_err(db_err)?
        };
        let indexed: i64 = if let Some(rid) = root_id {
            conn.query_row(
                "SELECT COUNT(*) FROM images i JOIN image_vectors v ON v.image_id = i.id AND v.space = ?1
                 WHERE i.missing = 0 AND i.root_id = ?2",
                params![space, rid],
                |row| row.get(0),
            )
            .map_err(db_err)?
        } else {
            conn.query_row(
                "SELECT COUNT(*) FROM images i JOIN image_vectors v ON v.image_id = i.id AND v.space = ?1
                 WHERE i.missing = 0",
                params![space],
                |row| row.get(0),
            )
            .map_err(db_err)?
        };
        Ok(VectorStatus {
            space: space.to_string(),
            total,
            indexed,
            pending: (total - indexed).max(0),
            model_ready: embed_model_ready(),
        })
    })
    .await
    .map_err(|_| "读取向量状态失败".to_string())?
}
