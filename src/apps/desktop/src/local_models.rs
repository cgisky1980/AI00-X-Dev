use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use tokio::sync::Mutex;

const BUNDLED: &str = include_str!("../../../../local-models-manifest.json");

/// 内置 GGUF 模型在 `models/llm/` 的就绪路径。
fn builtin_model_path(entry: &crate::llama_server_manager::BuiltinCatalogModel) -> PathBuf {
    crate::llama_server_manager::builtin_path(entry)
}

/// 当前逻辑 `local` 指向的物理后端：优先 `ai.local_model`；否则沿用 primary 的物理
/// 本地引用；否则默认使用 agent/GUI 微调的 Qwen3.5-4B（视觉槽位同款，一个模型
/// 双用对话与 grounding）；再回退内置 GGUF 目录。没有可用本地模型时返回空串。
pub async fn selected_local_ref() -> String {
    if let Ok(service) = ai00_x_core::service::config::get_global_config_service() {
        if let Ok(config) = service
            .get_config::<ai00_x_core::service::config::GlobalConfig>(None)
            .await
        {
            if let Some(selected) = config
                .ai
                .local_model
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty() && *v != "local")
                .filter(|v| local_ref_available(v))
            {
                return selected.to_string();
            }
            if let Some(primary) = config
                .ai
                .default_models
                .primary
                .as_deref()
                .map(str::trim)
                .filter(|v| ai00_x_core::service::config::types::is_physical_local_ref(v))
                .filter(|v| local_ref_available(v))
            {
                return primary.to_string();
            }
        }
    }
    // 默认本地对话模型：DeskForge-Qwen3.5-4B（带 mmproj 的 agent/GUI 微调 Qwen3.5-4B）。
    if let Some(vision_ref) = crate::dsh_manager::resolve_vision_gguf_ref() {
        return vision_ref;
    }
    for entry in crate::llama_server_manager::builtin_gguf_models() {
        if builtin_model_path(entry).is_file() {
            return format!("local-model:{}", entry.key);
        }
    }
    String::new()
}

/// 已下架的旧引用和已移走的模型文件不算可用。
fn local_ref_available(reference: &str) -> bool {
    if reference == "rwkv-local" || reference.starts_with("rwkv-local:") {
        return false;
    }
    if let Some(key) = reference.strip_prefix("local-model:") {
        return crate::llama_server_manager::builtin_gguf_entry(key).is_some()
            || (valid_id(key) && installed(key).is_some());
    }
    if let Some(path) = reference.strip_prefix("gguf-local:") {
        let path = Path::new(path);
        return path.is_file()
            && complete_chat_files(path)
            && crate::llama_server_manager::engine_arch_supported(path);
    }
    true
}

/// 当前本地选择的（物理引用, 展示名, 上下文窗口）——供网关模型列表与状态展示。
pub async fn selected_local_info() -> (String, String, Option<u32>) {
    let reference = selected_local_ref().await;
    if let Some(key) = reference.strip_prefix("local-model:") {
        if valid_id(key) {
            if let Some((model, path)) = installed(key) {
                let cw =
                    crate::gguf_context::effective_context_window(&path.join(&model.files[0].name))
                        .await;
                return (reference, model.name, cw.or(model.context_window));
            }
        }
        if let Some(entry) = crate::llama_server_manager::builtin_gguf_entry(key) {
            let path = builtin_model_path(entry);
            let cw = crate::gguf_context::effective_context_window(&path)
                .await
                .or(Some(32768));
            return (reference, entry.display.to_string(), cw);
        }
        return (reference.clone(), key.to_string(), None);
    }
    if let Some(path_str) = reference.strip_prefix("gguf-local:") {
        let path = Path::new(path_str);
        let display = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(path_str)
            .to_string();
        let cw = crate::gguf_context::effective_context_window(path).await;
        return (reference, display, cw);
    }
    if reference.is_empty() {
        return (reference.clone(), "未安装本地模型".to_string(), None);
    }
    (reference.clone(), reference, None)
}

const SOURCES: [&str; 3] = [
    crate::channels::MIRRORS[0],
    crate::channels::MIRRORS[1],
    crate::channels::RELEASE_BASE,
];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Backend {
    Gguf,
}

#[derive(Clone, Deserialize, Serialize)]
struct ModelFile {
    name: String,
    size: u64,
    sha256: String,
    urls: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
struct ModelRelease {
    id: String,
    name: String,
    backend: Backend,
    version: u32,
    min_llama_build: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    context_window: Option<u32>,
    files: Vec<ModelFile>,
}

static INSTALL: Mutex<()> = Mutex::const_new(());
static CATALOG: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn root() -> PathBuf {
    crate::runtime::get_models_dir().join("curated")
}

fn disk_free() -> Option<u64> {
    let path = root();
    let parent = path.ancestors().find(|p| p.exists())?;
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| parent.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(|d| d.available_space())
}

fn chat_family(id: &str) -> Option<&'static str> {
    match id.split('-').next()? {
        "spark" => Some("spark"),
        "rwkv7" => Some("rwkv7"),
        "qwen4" => Some("qwen4"),
        _ => None,
    }
}

// 本机手动放置的分片也必须完整，后续分片不能单独充当入口。
fn complete_chat_files(path: &Path) -> bool {
    let Some(name) = path.file_name() else {
        return false;
    };
    for model in bundled_catalog() {
        if chat_family(&model.id).is_none() || !model.files.iter().any(|f| name == f.name.as_str())
        {
            continue;
        }
        return name == model.files[0].name.as_str()
            && model.files.iter().all(|f| {
                std::fs::metadata(path.with_file_name(&f.name))
                    .is_ok_and(|m| m.is_file() && m.len() == f.size)
            });
    }
    true
}

fn hardware() -> serde_json::Value {
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    let gpu = crate::vram_monitor::enumerate_gpus()
        .into_iter()
        .max_by_key(|g| g.memory.map(|m| m.free_bytes));
    let memory = gpu.as_ref().and_then(|g| g.memory);
    serde_json::json!({
        "ram":system.total_memory(),"freeRam":system.available_memory(),
        "gpu":gpu.map(|g|g.name),"vram":memory.map(|m|m.total_bytes),
        "freeVram":memory.map(|m|m.free_bytes),"disk":disk_free(),
        "engine":crate::llama_server_manager::find_engine_exe().is_some()
    })
}

#[tauri::command]
pub async fn agent_model_setup(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    choice: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    if window.label() != "loader" {
        return Err("Loader only".into());
    }
    let _guard = INSTALL.lock().await;
    let service =
        ai00_x_core::service::config::get_global_config_service().map_err(|e| e.to_string())?;
    let config = service
        .get_config::<ai00_x_core::service::config::GlobalConfig>(None)
        .await
        .map_err(|e| e.to_string())?;
    let selected = config.ai.local_model.as_deref().unwrap_or_default().trim();
    let engine = crate::llama_server_manager::find_engine_exe().is_some();
    if let Some(reference) = choice {
        if !engine {
            return Err("Engine unavailable".into());
        }
        if reference.starts_with("gguf-local:") && local_ref_available(&reference) {
            service
                .set_config("ai.local_model", reference.clone())
                .await
                .map_err(|e| e.to_string())?;
            prewarm_after_setup(&app, &reference).await;
        } else {
            let release = cached_catalog()
                .into_iter()
                .find(|r| r.id == reference)
                .ok_or("Unknown model")?;
            if installed(&reference).is_none() {
                if chat_family(&reference).is_none() {
                    return Err("Unknown model".into());
                }
                install(&release, |p| {
                    crate::components::progress(&app, "local-model", p)
                })
                .await?;
            }
            select_agent_model(reference.clone()).await?;
            prewarm_after_setup(&app, &format!("local-model:{reference}")).await;
        }
        return Ok(None);
    }

    // Only a saved, usable choice can bypass selection. Never install on inspection.
    if engine {
        if let Some(id) = selected.strip_prefix("local-model:") {
            if bundled_ids().contains(id) {
                if let Some((release, dir)) = installed(id) {
                    let path = dir.join(&release.files[0].name);
                    if id.starts_with("deskforge-") {
                        publish_vision_path(&path)?;
                    }
                    return Ok(None);
                }
            }
        } else if selected.starts_with("gguf-local:") && local_ref_available(selected) {
            return Ok(None);
        }
    }

    let hardware = tokio::task::spawn_blocking(hardware)
        .await
        .map_err(|e| e.to_string())?;
    let mut models = Vec::new();
    let mut local = crate::llama_server_manager::gguf_builtin_catalog().await;
    let bundled = bundled_ids();
    local.retain(|entry| {
        !bundled.contains(&entry.key)
            && entry
                .resolved_path
                .as_deref()
                .is_some_and(|path| complete_chat_files(Path::new(path)))
    });
    for model in refresh_catalog().await {
        let installed = installed(&model.id).is_some();
        let family = chat_family(&model.id);
        if !installed && family.is_none() {
            continue;
        }
        let bytes: u64 = model.files.iter().map(|file| file.size).sum();
        let staging = root()
            .join(&model.id)
            .join(format!(".{}.partial", model.version));
        let staged: u64 = model
            .files
            .iter()
            .filter_map(|file| {
                std::fs::metadata(staging.join(&file.name))
                    .ok()
                    .filter(|m| m.is_file())
                    .map(|m| m.len().min(file.size))
            })
            .sum();
        let mut choice = model.id.clone();
        if !installed {
            if let Some(index) = local.iter().position(|entry| {
                entry.resolved_path.as_deref().is_some_and(|path| {
                    Path::new(path).file_name() == Some(model.files[0].name.as_ref())
                })
            }) {
                if let Some(path) = local.remove(index).resolved_path {
                    choice = format!("gguf-local:{path}");
                }
            }
        }
        models.push(serde_json::json!({
            "id":choice, "name":model.name, "bytes":bytes, "family":family,
            "installed":installed || choice != model.id, "remaining":bytes - staged
        }));
    }
    for entry in local {
        if let Some(path) = entry.resolved_path {
            models.push(serde_json::json!({
                "id":format!("gguf-local:{path}"), "name":entry.display,
                "bytes":entry.size_bytes, "installed":true
            }));
        }
    }
    Ok(Some(
        serde_json::json!({"hardware":hardware, "models":models}),
    ))
}

fn publish_vision_path(model: &Path) -> Result<(), String> {
    use std::io::Write;
    let path = crate::dsh_manager::managed_vision_file().ok_or("No application data directory")?;
    let dir = path.parent().ok_or("Invalid application data directory")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let value = serde_json::json!({"model":model}).to_string();
    if std::fs::read_to_string(&path).ok().as_ref() == Some(&value) {
        return Ok(());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(value.as_bytes()).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

/// 模型下载/选择完成后立即预热本地推理引擎：首次使用不再承担 NVRTC 内核编译
/// 与 GGUF 冷加载。失败或超时只记录日志，不阻断已完成的模型配置。
async fn prewarm_after_setup(app: &tauri::AppHandle, reference: &str) {
    const PREWARM_TIMEOUT_SECS: u64 = 300;
    crate::components::progress(app, "local-model-engine", 0);
    match tokio::time::timeout(
        std::time::Duration::from_secs(PREWARM_TIMEOUT_SECS),
        activate(reference),
    )
    .await
    {
        Ok(Ok(_)) => log::info!("[local-model] prewarmed after setup: {reference}"),
        Ok(Err(e)) => log::warn!("[local-model] prewarm after setup failed: {e}"),
        Err(_) => log::warn!(
            "[local-model] prewarm after setup timed out after {PREWARM_TIMEOUT_SECS}s: {reference}"
        ),
    }
    crate::components::progress(app, "local-model-engine", 100);
}

async fn select_agent_model(id: String) -> Result<(), String> {
    if !bundled_ids().contains(&id) {
        return Err("Unknown model".into());
    }
    let (release, path) = installed(&id).ok_or("Model not installed")?;
    // installed() 已校验文件与引擎架构。
    let service =
        ai00_x_core::service::config::get_global_config_service().map_err(|e| e.to_string())?;
    service
        .set_config("ai.local_model", format!("local-model:{id}"))
        .await
        .map_err(|e| e.to_string())?;
    if id.starts_with("deskforge-") {
        publish_vision_path(&path.join(&release.files[0].name))?;
    }
    Ok(())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn parse_catalog(bytes: &[u8]) -> Result<Vec<ModelRelease>, String> {
    let releases: Vec<ModelRelease> = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let mut ids = HashSet::new();
    for release in &releases {
        let mut names = HashSet::new();
        let valid_files = release.files.iter().all(|file| {
            !file.name.is_empty()
                && file.name.as_bytes()[0].is_ascii_alphanumeric()
                && file
                    .name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                && names.insert(file.name.to_ascii_lowercase())
                && file.size > 0
                && file.sha256.len() == 64
                && file.sha256.bytes().all(|c| c.is_ascii_hexdigit())
                && !file.urls.is_empty()
                && file.urls.iter().all(|url| url.starts_with("https://"))
        });
        let layout = match (release.backend, release.files.as_slice()) {
            (Backend::Gguf, [main, projection, prompt, template])
                if release.id.starts_with("deskforge-") =>
            {
                (if release.id == "deskforge-4b-q4" {
                    main.name == "DeskForge-Qwen3.5-4B-Q4_K_M.gguf"
                } else {
                    main.name.starts_with("DeskForge-Qwen3.5-4B-") && main.name.ends_with(".gguf")
                }) && projection.name == "mmproj-DeskForge-Qwen3.5-4B-F16.gguf"
                    && prompt.name == "system_prompt.txt"
                    && template.name == "chat_template.jinja"
            }
            (Backend::Gguf, files) if release.id == "qwen4-35b-a3b-q4" => {
                matches!(files, [first, second]
                    if first.name == "Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf"
                    && second.name == "Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf")
            }
            (Backend::Gguf, files) => {
                !release.id.starts_with("deskforge-")
                    && !files.is_empty()
                    && files.iter().all(|file| file.name.ends_with(".gguf"))
            }
        };
        if !valid_id(&release.id)
            || !ids.insert(&release.id)
            || release.version == 0
            || release.name.trim().is_empty()
            || !valid_files
            || !layout
            || release
                .files
                .iter()
                .try_fold(0u64, |sum, file| sum.checked_add(file.size))
                .is_none()
        {
            return Err(format!("Invalid local model release: {}", release.id));
        }
    }
    Ok(releases)
}

fn bundled_catalog() -> Vec<ModelRelease> {
    parse_catalog(BUNDLED.as_bytes()).expect("valid bundled model manifest")
}

/// 仅允许内置清单中的模型，避免远端或旧缓存重新引入已下架的条目。
fn bundled_ids() -> HashSet<String> {
    bundled_catalog()
        .into_iter()
        .map(|release| release.id)
        .collect()
}

fn merge_catalog(releases: &mut [ModelRelease], remote: Vec<ModelRelease>) {
    for next in remote {
        if let Some(old) = releases
            .iter_mut()
            .find(|r| r.id == next.id && next.version > r.version && r.backend == next.backend)
        {
            *old = next;
        }
    }
}
fn signed_catalog(bytes: &[u8], sig: &str) -> Option<Vec<ModelRelease>> {
    jev_evolve::distribution::verify_manifest(bytes, sig).ok()?;
    let entries: Vec<serde_json::Value> = serde_json::from_slice(bytes).ok()?;
    if !entries.iter().all(crate::channels::accepts) {
        return None;
    }
    parse_catalog(bytes).ok()
}
fn cached_catalog() -> Vec<ModelRelease> {
    let mut releases = bundled_catalog();
    for i in 0..SOURCES.len() {
        if let Ok(bytes) = std::fs::read(root().join(format!("signed-catalog-{i}.json"))) {
            if let Ok((data, sig)) = serde_json::from_slice::<(String, String)>(&bytes) {
                if let Some(remote) = signed_catalog(data.as_bytes(), &sig) {
                    merge_catalog(&mut releases, remote)
                }
            }
        }
    }
    releases
}
async fn refresh_catalog() -> Vec<ModelRelease> {
    let _guard = CATALOG.lock().await;
    let mut releases = cached_catalog();
    let Ok(client) = crate::channels::client() else {
        return releases;
    };
    let mut jobs = tokio::task::JoinSet::new();
    for (i, url) in SOURCES.iter().enumerate() {
        let url = format!("{url}/local-models-manifest.json");
        let c = client.clone();
        jobs.spawn(async move {
            let (bytes, sig) = tokio::try_join!(
                crate::channels::small(&c, url.to_string(), 262144),
                crate::channels::small(&c, format!("{url}.sig"), 4096)
            )
            .ok()?;
            let sig = String::from_utf8(sig).ok()?;
            let remote = signed_catalog(&bytes, &sig)?;
            let data = serde_json::to_vec(&(String::from_utf8(bytes).ok()?, sig)).ok()?;
            Some((i, remote, data))
        });
    }
    while let Some(job) = jobs.join_next().await {
        if let Ok(Some((i, remote, data))) = job {
            if remote.iter().any(|r| {
                releases
                    .iter()
                    .any(|old| old.id == r.id && old.version > r.version)
            }) {
                continue;
            }
            merge_catalog(&mut releases, remote);
            let dir = root();
            let tmp = dir.join(format!("catalog-{i}.tmp"));
            if tokio::fs::create_dir_all(&dir).await.is_ok()
                && tokio::fs::write(&tmp, data).await.is_ok()
            {
                let _ = tokio::fs::rename(tmp, dir.join(format!("signed-catalog-{i}.json"))).await;
            }
        }
    }
    releases
}

fn compatible(_release: &ModelRelease) -> bool {
    true
}

fn installed(id: &str) -> Option<(ModelRelease, PathBuf)> {
    std::fs::read_dir(root().join(id))
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let version = entry.file_name().to_str()?.parse::<u32>().ok()?;
            let path = entry.path();
            let release = parse_catalog(&std::fs::read(path.join("release.json")).ok()?)
                .ok()?
                .pop()?;
            (release.id == id
                && release.version == version
                && compatible(&release)
                && crate::llama_server_manager::engine_arch_supported(
                    &path.join(&release.files[0].name),
                )
                && release.files.iter().all(|file| {
                    std::fs::metadata(path.join(&file.name))
                        .is_ok_and(|meta| meta.is_file() && meta.len() == file.size)
                }))
            .then_some((release, path))
        })
        .max_by_key(|(release, _)| release.version)
}

/// 让启动器下载的模型在工作台的本地模型选择器中也能按名称重新选用。
pub fn installed_slots() -> Vec<crate::llama_server_manager::BuiltinGgufEntry> {
    bundled_catalog()
        .into_iter()
        .filter_map(|model| {
            let (release, dir) = installed(&model.id)?;
            let main = release.files.first()?;
            let path = dir.join(&main.name);
            Some(crate::llama_server_manager::BuiltinGgufEntry {
                key: model.id,
                display: release.name,
                file_rel: main.name.clone(),
                size_bytes: release.files.iter().map(|file| file.size).sum(),
                downloaded: true,
                resolved_path: Some(path.to_string_lossy().into_owned()),
                downloadable: false,
            })
        })
        .collect()
}

/// 已安装的 curated GGUF 模型：(绝对路径, 展示名)。供上下文设置页合并展示。
pub fn installed_gguf_entries() -> Vec<(String, String)> {
    installed_slots()
        .into_iter()
        .filter_map(|entry| Some((entry.resolved_path?, entry.display)))
        .collect()
}

/// 预热本地模型（灵动岛打开时调用）：只确保引擎已启动并加载权重，不产生推理。
///
/// 引擎首次加载 GGUF 要 6~8s，原先这笔开销压在用户第一条消息的 facets
/// 上（实测冷 8.4s、热 1.7s）；在岛打开时提前触发，第一条消息也能走热路径。
#[tauri::command]
pub async fn local_model_warmup(reference: String) -> Result<String, String> {
    activate(reference.trim()).await
}

/// 把模型槽或显式引用解析成 `client_factory` 可用的引用。
///
/// 槽位（`primary`/`fast` 及网关别名 `ai00-api`/`ai00-salvo`）指向本地模型
/// （`local-model:`/`gguf-local:`，如 Spark）时，先激活引擎并返回 `gguf-local:<路径>`；
/// 槽位是远端或普通 id 时原样返回。
///
/// 背景：编辑器内联 AI、一次性补全等入口直接 `get_client_resolved("primary")`，
/// 而 primary 设成虚拟本地 id 时模型清单里没有对应条目，工厂解析失败，表现为
/// 「Primary model not configured or invalid」。这里与 `ai_complete_once` 同一口径：
/// 先激活本地引擎（加载 GGUF 并写入 base URL），再交给工厂解析。
pub async fn resolve_local_slot(model_ref: &str) -> Result<String, String> {
    let original = model_ref.trim().to_string();
    let mut current = original.clone();
    for _ in 0..4 {
        if current == "local" || current == "rwkv-local" || current.starts_with("rwkv-local:") {
            current = if current == "local" {
                selected_local_ref().await
            } else {
                "local".to_string()
            };
            continue;
        }
        if current.is_empty() {
            return Err("No local model installed (select an ai00-engine GGUF)".to_string());
        }
        if current.starts_with("local-model:") || current.starts_with("gguf-local:") {
            return activate(&current).await;
        }
        let slot_name = match current.as_str() {
            "primary" | "ai00-api" | "ai00-salvo" => "primary",
            "fast" => "fast",
            _ => return Ok(current),
        };
        let Ok(service) = ai00_x_core::service::config::get_global_config_service() else {
            return Ok(original);
        };
        let Ok(config) = service
            .get_config::<ai00_x_core::service::config::GlobalConfig>(None)
            .await
        else {
            return Ok(original);
        };
        let defaults = &config.ai.default_models;
        let slot = if slot_name == "primary" {
            defaults.primary.as_deref()
        } else {
            defaults.fast.as_deref().or(defaults.primary.as_deref())
        };
        match slot.map(str::trim) {
            Some(value) if ai00_x_core::service::config::types::is_physical_local_ref(value) => {
                current = value.to_string();
            }
            Some("local") => {
                current = "local".to_string();
            }
            _ => return Ok(original),
        }
    }
    Ok(current)
}

fn verify(path: &Path, file: &ModelFile) -> std::io::Result<bool> {
    let input = std::fs::File::open(path)?;
    if input.metadata()?.len() != file.size {
        return Ok(false);
    }
    let mut reader = std::io::BufReader::with_capacity(1024 * 1024, input);
    let mut buffer = vec![0; 1024 * 1024];
    let mut hash = Sha256::new();
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&file.sha256))
}

async fn verify_file(path: PathBuf, file: ModelFile) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || verify(&path, &file).unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

async fn install(release: &ModelRelease, progress: impl Fn(u64)) -> Result<(), String> {
    if installed(&release.id).is_some_and(|(current, _)| current.version >= release.version) {
        return Ok(());
    }
    let parent = root().join(&release.id);
    let staging = parent.join(format!(".{}.partial", release.version));
    tokio::fs::create_dir_all(&staging)
        .await
        .map_err(|e| e.to_string())?;
    let total: u64 = release.files.iter().map(|file| file.size).sum();
    let mut completed = 0;
    for file in &release.files {
        let target = staging.join(&file.name);
        if !verify_file(target.clone(), file.clone()).await? {
            if target.exists() {
                tokio::fs::remove_file(&target)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            // 分片重试时，已有且校验通过的部分不再占用额外下载空间。
            if tokio::task::spawn_blocking(disk_free)
                .await
                .ok()
                .flatten()
                .is_some_and(|free| free < (total - completed).saturating_add(512 * 1024 * 1024))
            {
                return Err("Insufficient disk space".into());
            }
            let legacy = crate::runtime::get_models_dir()
                .join("llm")
                .join(&file.name);
            if verify_file(legacy.clone(), file.clone()).await? {
                tokio::fs::copy(&legacy, &target)
                    .await
                    .map_err(|e| e.to_string())?;
                if !verify_file(target, file.clone()).await? {
                    return Err(format!("Checksum mismatch: {}", file.name));
                }
            } else {
                crate::channels::download_urls(
                    &file.urls,
                    &file.name,
                    file.size,
                    &file.sha256,
                    &target,
                    |p| {
                        let percent = (completed as u128 * 100 + file.size as u128 * p as u128)
                            / total as u128;
                        progress(percent.min(99) as u64);
                    },
                )
                .await?;
            }
        }
        completed += file.size;
    }
    let metadata = serde_json::to_vec(&[release]).map_err(|e| e.to_string())?;
    if !crate::llama_server_manager::engine_arch_supported(&staging.join(&release.files[0].name)) {
        return Err("Unsupported GGUF architecture".into());
    }
    tokio::fs::write(staging.join("release.json"), metadata)
        .await
        .map_err(|e| e.to_string())?;
    let destination = parent.join(release.version.to_string());
    if destination.exists() {
        tokio::fs::remove_dir_all(&destination)
            .await
            .map_err(|e| e.to_string())?;
    }
    tokio::fs::rename(staging, destination)
        .await
        .map_err(|e| e.to_string())
}

pub async fn activate(reference: &str) -> Result<String, String> {
    let trimmed = reference.trim();
    if trimmed.is_empty() || trimmed == "rwkv-local" || trimmed == "local" {
        let selected = selected_local_ref().await;
        if selected.is_empty() {
            return Err("No local model installed (select an ai00-engine GGUF)".to_string());
        }
        return Box::pin(activate(&selected)).await;
    }
    let resolved_local;
    let reference = if let Some(path) = trimmed.strip_prefix("rwkv-local:") {
        // 旧 path-aware RWKV 引用：.gguf 已转换模型可直接作为 gguf-local 运行。
        if !path.to_ascii_lowercase().ends_with(".gguf") {
            return Err(
                "RWKV .st models are no longer supported; convert them to rwkv7 GGUF first"
                    .to_string(),
            );
        }
        resolved_local = format!("gguf-local:{path}");
        resolved_local.as_str()
    } else {
        trimmed
    };
    if let Some(id) = reference.strip_prefix("local-model:") {
        // 内置本地 GGUF 槽位：按 models/llm 文件就绪判定。
        if let Some(entry) = crate::llama_server_manager::builtin_gguf_entry(id) {
            let path = builtin_model_path(entry);
            if path.is_file() {
                return activate_gguf(&path.to_string_lossy()).await;
            }
            return Err(format!("Local model {id} is not installed"));
        }
        if !valid_id(id) {
            return Err("Invalid local model ID".into());
        }
        let (release, path) =
            installed(id).ok_or_else(|| format!("Local model {id} is not installed"))?;
        let model = path
            .join(&release.files[0].name)
            .to_string_lossy()
            .into_owned();
        return activate_gguf(&model).await;
    }
    if let Some(path) = reference.strip_prefix("gguf-local:") {
        return activate_gguf(path).await;
    }
    Ok(reference.into())
}

async fn activate_gguf(path: &str) -> Result<String, String> {
    // ensure_llama_server 负责写入 `gguf路径 -> base URL` 映射（按槽位区分对话/视觉）。
    crate::llama_server_manager::ensure_llama_server(path).await?;
    Ok(format!("gguf-local:{path}"))
}

/// 走当前本地 GGUF 引擎（自研 `ai00-engine serve`）的一次性对话补全。
/// 供岛上私聊、记忆关系抽取等轻量本地调用共用。
pub async fn local_chat_complete(
    system: Option<&str>,
    user: &str,
    max_tokens: u32,
) -> Result<String, String> {
    use ai00_x_core::infrastructure::ai::AIClientFactory;
    let factory = AIClientFactory::get_global()
        .map_err(|e| format!("Failed to get AI client factory: {e}"))?;
    let model_ref = resolve_local_slot("local").await?;
    let client = factory
        .get_client_resolved(&model_ref)
        .await
        .map_err(|e| format!("Failed to resolve local model client: {e}"))?;
    let client = std::sync::Arc::new(client.as_ref().with_max_tokens(max_tokens));
    let mut messages = Vec::new();
    if let Some(system) = system.map(str::trim).filter(|s| !s.is_empty()) {
        messages.push(ai00_x_core::util::types::message::Message::system(
            system.to_string(),
        ));
    }
    messages.push(ai00_x_core::util::types::message::Message::user(
        user.to_string(),
    ));
    let response = client
        .send_message(messages, None)
        .await
        .map_err(|e| format!("local model call failed: {e}"))?;
    Ok(response.text.trim().to_string())
}

pub fn installed_gguf_bytes(path: &Path) -> Option<u64> {
    let model = path.parent()?.parent()?;
    if model.parent()? != root() {
        return None;
    }
    let metadata = std::fs::read(path.parent()?.join("release.json")).ok()?;
    let release = parse_catalog(&metadata).ok()?.pop()?;
    // The engine budgets the vision projector separately.
    Some(
        release
            .files
            .iter()
            .filter(|file| file.name.ends_with(".gguf") && !file.name.starts_with("mmproj"))
            .map(|file| file.size)
            .sum(),
    )
}
