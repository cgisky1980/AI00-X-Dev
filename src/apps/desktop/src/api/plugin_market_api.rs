//! 插件市场受限运行与安全安装（双渠道：正式 / Beta）。
//!
//! 安全边界：
//! - 宿主按构建渠道选择受信公钥（`AI00_PLUGIN_MARKET_TRUST_KEYS_*` 编译期或
//!   `AI00_PLUGIN_MARKET_TRUST_KEYS` 运行期覆盖，发行默认内嵌 `market-1` 公钥；
//!   配置非法或为空列表时 fail closed）。
//! - 页面只传插件 ID + 精确版本；下载地址由宿主用受信服务器重新解析得到，
//!   不接受页面透传 URL，也不回源作者 GitHub 仓库。
//! - 校验签名清单、渠道授权、有效期、摘要、长度与本地/远端撤销记录后，
//!   在暂存目录解包并校验声明式工作台白名单，再原子切换旧版本（失败回滚）。
//! - 社区工作台只走声明式 `workbench-schema-v1`，禁止任何 hooks/ESM 模块路径。

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::time::Duration;

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use futures::StreamExt;
use log::{info, warn};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::api::plugin_api::{
    emit_plugins_changed, ensure_workbench_id_unique, extract_zip_to, plugins_dir, read_registry,
    validate_plugin_id, write_registry, MarketRevocationEntry, PluginManifest, PluginRegistry,
    PluginSourceRecord,
};
use crate::channels;

const MAX_PACKAGE_COMPRESSED: u64 = 10 * 1024 * 1024;
const MAX_PACKAGE_UNCOMPRESSED: u64 = 40 * 1024 * 1024;
const MAX_PACKAGE_FILES: usize = 500;

const ALLOWED_PERMISSIONS: &[&str] = &[
    "project:storage",
    "files:pick",
    "files:export",
    "ai:model",
    "ui:notify",
];

const ALLOWED_COMPONENTS: &[&str] = &[
    "list", "editor", "form", "preview", "markdown", "detail", "toolbar", "sidebar",
];

const ALLOWED_ACTIONS: &[&str] = &[
    "ai.summarize",
    "ai.extract",
    "ai.classify",
    "file.pick",
    "file.export",
    "export.markdown",
    "export.json",
    "project.save",
];

const BLOCKED_EXTENSIONS: &[&str] = &[
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "wasm", "node", "so", "dll", "dylib", "exe", "msi",
    "bat", "cmd", "ps1", "sh", "py", "rb", "pl", "jar", "class",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMarketInstallRequest {
    pub plugin_id: String,
    pub version: String,
    #[serde(default)]
    pub channel: Option<String>,
    /// 用户已明确确认的新增权限（升级时用于二次确认）。
    #[serde(default)]
    pub accepted_permissions: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMarketInstallResult {
    pub plugin_id: String,
    pub version: String,
    pub digest: String,
    pub channel: String,
    pub key_id: String,
    pub installed: bool,
}

#[derive(Debug, Clone, Deserialize)]
struct TrustedKeyEntry {
    #[serde(rename = "keyId")]
    key_id: String,
    #[serde(rename = "publicKey")]
    public_key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketWorkbenchRequest {
    pub plugin_id: String,
    #[serde(default)]
    pub action_id: Option<String>,
    #[serde(default)]
    pub input: Option<Value>,
}

// ---------------------------------------------------------------------------
// Canonical JSON + Ed25519 verification
// ---------------------------------------------------------------------------

fn canonical_value(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => out.push_str(&Value::String(s.clone()).to_string()),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical_value(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let sorted: BTreeMap<&String, &Value> = map.iter().collect();
            out.push('{');
            for (i, (k, v)) in sorted.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String((*k).clone()).to_string());
                out.push(':');
                canonical_value(v, out);
            }
            out.push('}');
        }
    }
}

fn canonical_unsigned(value: &Value) -> String {
    let mut cloned = value.clone();
    if let Some(obj) = cloned.as_object_mut() {
        obj.remove("signature");
    }
    let mut out = String::new();
    canonical_value(&cloned, &mut out);
    out
}

/// 生产发行默认受信公钥（`market-1`，公钥非机密）；可用编译期环境变量覆盖或轮换。
const DEFAULT_MARKET_TRUST_KEYS: &str = r#"[{"keyId":"market-1","publicKey":"db0d839c03f166f35f32af858016cc8c2a3589305045fc79cad15ee2d32d47e7"}]"#;

fn trusted_keys() -> Result<Vec<(String, VerifyingKey)>, String> {
    let embedded = if channels::BETA {
        option_env!("AI00_PLUGIN_MARKET_TRUST_KEYS_BETA")
    } else {
        option_env!("AI00_PLUGIN_MARKET_TRUST_KEYS_STABLE")
    };
    let raw = std::env::var("AI00_PLUGIN_MARKET_TRUST_KEYS")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| embedded.map(ToString::to_string))
        .unwrap_or_else(|| DEFAULT_MARKET_TRUST_KEYS.to_string());
    let entries: Vec<TrustedKeyEntry> =
        serde_json::from_str(&raw).map_err(|e| format!("受信市场公钥配置非法: {e}"))?;
    let mut keys = Vec::new();
    for entry in entries {
        let bytes = hex::decode(entry.public_key.trim())
            .map_err(|_| "受信市场公钥必须是 32 字节 hex".to_string())?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| "受信市场公钥必须是 32 字节 hex".to_string())?;
        let verifier = VerifyingKey::from_bytes(&arr)
            .map_err(|_| "受信市场公钥不是合法 Ed25519 公钥".to_string())?;
        keys.push((entry.key_id, verifier));
    }
    if keys.is_empty() {
        return Err("受信市场公钥列表为空，已拒绝市场安装".to_string());
    }
    Ok(keys)
}

fn verify_signed_json(
    value: &Value,
    signature_hex: &str,
    key_id: Option<&str>,
    keys: &[(String, VerifyingKey)],
) -> Result<(), String> {
    let sig_bytes =
        hex::decode(signature_hex.trim()).map_err(|_| "签名不是合法 hex".to_string())?;
    let arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "签名长度不是 64 字节".to_string())?;
    let signature = Signature::from_bytes(&arr);
    let payload = canonical_unsigned(value);
    let candidates: Vec<&VerifyingKey> = match key_id {
        Some(id) => keys
            .iter()
            .filter(|(k, _)| k == id)
            .map(|(_, v)| v)
            .collect(),
        None => keys.iter().map(|(_, v)| v).collect(),
    };
    if candidates.is_empty() {
        return Err(format!("找不到受信公钥: {}", key_id.unwrap_or("(any)")));
    }
    for key in candidates {
        if key.verify(payload.as_bytes(), &signature).is_ok() {
            return Ok(());
        }
    }
    Err("签名校验失败".to_string())
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

fn percent_encode_segment(value: &str) -> String {
    let mut out = String::new();
    for b in value.as_bytes() {
        let c = *b as char;
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~') {
            out.push(c);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Ai00-X-Desktop-PluginMarket")
        .https_only(false)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("build http client: {e}"))
}

async fn server_base_url() -> String {
    if let Ok(url) = std::env::var("AI00_PLUGIN_MARKET_SERVER_URL") {
        if !url.trim().is_empty() {
            return url.trim().trim_end_matches('/').to_string();
        }
    }
    crate::share::config::salvo_base_url()
        .await
        .trim_end_matches('/')
        .to_string()
}

async fn member_token() -> Option<String> {
    let vault = crate::auth_vault::get_user_auth_vault()?;
    vault.load_auth().await.ok().flatten().map(|a| a.token)
}

async fn get_json(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
) -> Result<Value, String> {
    let mut req = client.get(url);
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let resp = req.send().await.map_err(|e| format!("请求失败: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if status == reqwest::StatusCode::GONE {
        let message = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.get("message")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| "已撤销或下架".to_string());
        return Err(format!("GONE:{message}"));
    }
    if !status.is_success() {
        return Err(format!(
            "HTTP {}: {}",
            status.as_u16(),
            text.chars().take(200).collect::<String>()
        ));
    }
    let envelope: Value = serde_json::from_str(&text).map_err(|e| format!("响应解析失败: {e}"))?;
    if envelope.get("code").and_then(Value::as_i64).unwrap_or(-1) != 0 {
        return Err(envelope
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("市场请求失败")
            .to_string());
    }
    Ok(envelope.get("data").cloned().unwrap_or(Value::Null))
}

// ---------------------------------------------------------------------------
// Revocation sync (local cache + remote incremental)
// ---------------------------------------------------------------------------

async fn sync_revocations_inner(
    client: &reqwest::Client,
    base: &str,
    token: Option<&str>,
    keys: &[(String, VerifyingKey)],
) -> Result<i64, String> {
    let registry = read_registry().await;
    let since = registry.revocation_seq;
    let url = format!("{base}/api/v1/plugin-market/revocations?sinceSeq={since}");
    let data = get_json(client, &url, token).await?;
    let seq = data.get("seq").and_then(Value::as_i64).unwrap_or(since);
    let records = data
        .get("records")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut parsed: Vec<MarketRevocationEntry> = Vec::new();
    for record in &records {
        let signature = record
            .get("signature")
            .and_then(Value::as_str)
            .ok_or_else(|| "撤销记录缺少签名".to_string())?;
        let key_id = record.get("keyId").and_then(Value::as_str);
        verify_signed_json(record, signature, key_id, keys)?;
        let rev_seq = record.get("revSeq").and_then(Value::as_i64).unwrap_or(0);
        if rev_seq <= 0 {
            return Err("撤销记录序号非法".to_string());
        }
        parsed.push(MarketRevocationEntry {
            rev_seq,
            plugin_id: record
                .get("pluginId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            version: record
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            digest: record
                .get("digest")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            scope: record
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("all")
                .to_string(),
            reason: record
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            key_id: key_id.map(ToString::to_string),
            signature: signature.to_string(),
        });
    }
    if !parsed.is_empty() || seq > since {
        let mut registry = read_registry().await;
        for entry in parsed {
            if !registry
                .revocations
                .iter()
                .any(|r| r.rev_seq == entry.rev_seq)
            {
                registry.revocations.push(entry);
            }
        }
        registry.revocation_seq = registry.revocation_seq.max(seq);
        // 保留最近 2000 条，防无限增长
        if registry.revocations.len() > 2000 {
            registry.revocations.sort_by_key(|r| r.rev_seq);
            let excess = registry.revocations.len() - 2000;
            registry.revocations.drain(0..excess);
        }
        write_registry(&registry)
            .await
            .map_err(|e| format!("write registry: {e}"))?;
    }
    Ok(seq.max(since))
}

fn revoked_reason(registry: &PluginRegistry, digest: &str, channel: &str) -> Option<String> {
    let channel_rank = |scope: &str| -> bool {
        scope == "all" || scope == channel || (scope == "stable" && channel == "stable")
    };
    registry
        .revocations
        .iter()
        .filter(|r| r.digest == digest && channel_rank(&r.scope))
        .max_by_key(|r| r.rev_seq)
        .map(|r| r.reason.clone())
}

// ---------------------------------------------------------------------------
// Declarative runtime validation
// ---------------------------------------------------------------------------

fn check_safe_relative(value: &str) -> bool {
    !value.trim().is_empty()
        && !value.starts_with('/')
        && !value.contains('\\')
        && !value.contains("..")
        && !value.contains(':')
}

fn validate_declarative_manifest(manifest: &PluginManifest) -> Result<(), String> {
    if manifest.runtime.as_deref() != Some("workbench-schema-v1") {
        return Err(format!(
            "首版社区市场只允许 runtime=workbench-schema-v1（当前: {:?}）",
            manifest.runtime
        ));
    }
    if !manifest.hooks.is_empty() {
        return Err("社区市场插件禁止 hooks/ESM 模块加载路径（必须走声明式运行时）".to_string());
    }
    for perm in &manifest.permissions {
        if !ALLOWED_PERMISSIONS.contains(&perm.as_str()) {
            return Err(format!("未允许的权限声明: {perm}"));
        }
    }
    let Some(wb) = manifest.workbench.as_ref() else {
        return Err("runtime=workbench-schema-v1 必须声明 workbench".to_string());
    };
    if wb.schema_version != Some(1) {
        return Err("workbench.schemaVersion 必须为 1".to_string());
    }
    if wb.id.is_empty()
        || wb.id.len() > 64
        || !wb
            .id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err("workbench.id 必须是 [a-z0-9-]{1,64}".to_string());
    }
    if wb.title.trim().is_empty() {
        return Err("workbench.title 必填".to_string());
    }
    if let Some(dir) = wb.data_dir.as_deref() {
        if !check_safe_relative(dir) || dir.contains('/') {
            return Err("workbench.dataDir 必须是单一相对目录名".to_string());
        }
    }
    if wb.pages.is_empty() {
        return Err("workbench.pages 必须是非空数组".to_string());
    }
    let mut component_count = 0usize;
    for page in &wb.pages {
        let layout = page
            .get("layout")
            .and_then(Value::as_array)
            .ok_or_else(|| "workbench.pages[].layout 必须是数组".to_string())?;
        for comp in layout {
            component_count += 1;
            let name = comp
                .get("component")
                .and_then(Value::as_str)
                .ok_or_else(|| "layout 组件缺少 component 字段".to_string())?;
            if !ALLOWED_COMPONENTS.contains(&name) {
                return Err(format!("使用了未注册组件: {name}"));
            }
        }
    }
    if component_count == 0 || component_count > 256 {
        return Err("组件数量超出限制".to_string());
    }
    let mut action_ids = HashSet::new();
    for action in &wb.actions {
        let id = action
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| "动作缺少 id".to_string())?;
        if !action_ids.insert(id.to_string()) {
            return Err(format!("动作 id 重复: {id}"));
        }
        let kind = action
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(|| "动作缺少 kind".to_string())?;
        if !ALLOWED_ACTIONS.contains(&kind) {
            return Err(format!("未注册动作: {kind}"));
        }
        if let Some(perms) = action.get("permissions").and_then(Value::as_array) {
            for perm in perms.iter().filter_map(Value::as_str) {
                if !ALLOWED_PERMISSIONS.contains(&perm) {
                    return Err(format!("动作 {id} 声明了未允许权限: {perm}"));
                }
                if !manifest.permissions.iter().any(|p| p == perm) {
                    return Err(format!("动作 {id} 使用了清单未声明权限: {perm}"));
                }
            }
        }
    }
    // Workbench 子树不得引用未锁定远端资源。
    let wb_value = serde_json::to_value(wb).map_err(|e| e.to_string())?;
    let mut wb_text = String::new();
    canonical_value(&wb_value, &mut wb_text);
    if wb_text.contains("http://") || wb_text.contains("https://") {
        return Err("workbench 声明不得包含未锁定远端资源地址".to_string());
    }
    Ok(())
}

/// Validate a market package zip before extraction; returns parsed manifest.
fn validate_market_zip(zip_path: &Path) -> Result<PluginManifest, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("open package: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("invalid zip: {e}"))?;
    if archive.len() > MAX_PACKAGE_FILES + 64 {
        return Err("包内条目数量超出上限".to_string());
    }
    let mut names: HashSet<String> = HashSet::new();
    let mut total_uncompressed: u64 = 0;
    let mut file_count = 0usize;
    let mut manifest_content: Option<String> = None;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取条目失败: {e}"))?;
        let name = entry.name().to_string();
        if name.is_empty() {
            continue;
        }
        if name.contains('\0')
            || name.contains('\\')
            || name.starts_with('/')
            || name.contains(':')
            || name.split('/').any(|seg| seg == ".." || seg == ".")
        {
            return Err(format!("包内包含越界路径: {name}"));
        }
        if entry.is_dir() {
            continue;
        }
        if let Some(mode) = entry.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                return Err(format!("禁止符号链接条目: {name}"));
            }
        }
        if !names.insert(name.to_ascii_lowercase()) {
            return Err(format!("重复文件路径: {name}"));
        }
        file_count += 1;
        if file_count > MAX_PACKAGE_FILES {
            return Err("文件数量超出上限".to_string());
        }
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        if total_uncompressed > MAX_PACKAGE_UNCOMPRESSED {
            return Err("展开大小超出上限".to_string());
        }
        if let Some(ext) = name.rsplit('.').next() {
            if BLOCKED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()) {
                return Err(format!("市场包禁止包含脚本或原生模块: {name}"));
            }
        }
        if name == "manifest.json" {
            let mut content = String::new();
            let mut reader = std::io::Read::take(entry, 256 * 1024);
            std::io::Read::read_to_string(&mut reader, &mut content)
                .map_err(|e| format!("读取 manifest 失败: {e}"))?;
            manifest_content = Some(content);
        } else if name.ends_with("/manifest.json") {
            return Err("manifest.json 必须位于包根目录".to_string());
        }
    }
    let content = manifest_content.ok_or_else(|| "包内缺少根目录 manifest.json".to_string())?;
    let raw_value: Value =
        serde_json::from_str(&content).map_err(|e| format!("manifest.json 解析失败: {e}"))?;
    let Some(obj) = raw_value.as_object() else {
        return Err("manifest.json 必须是 JSON 对象".to_string());
    };
    // Parity with the platform checker: reject any field outside the frozen schema
    // (hooks/main/scripts/native etc.) instead of silently ignoring it.
    const ALLOWED_MANIFEST_KEYS: &[&str] = &[
        "id",
        "name",
        "version",
        "author",
        "description",
        "icon",
        "license",
        "homepage",
        "repository",
        "minAi00xVersion",
        "runtime",
        "permissions",
        "screenshots",
        "workbench",
        "dependencies",
        "files",
        "summary",
        "tags",
        "category",
    ];
    for key in obj.keys() {
        if !ALLOWED_MANIFEST_KEYS.contains(&key.as_str()) {
            return Err(format!("清单包含未允许字段: {key}"));
        }
    }
    if let Some(icon) = obj.get("icon").and_then(Value::as_str) {
        if !names.contains(&icon.to_ascii_lowercase()) {
            return Err(format!("声明的 icon 不在包内: {icon}"));
        }
    }
    if let Some(screenshots) = obj.get("screenshots").and_then(Value::as_array) {
        for shot in screenshots.iter().filter_map(Value::as_str) {
            if !names.contains(&shot.to_ascii_lowercase()) {
                return Err(format!("声明的 screenshot 不在包内: {shot}"));
            }
        }
    }
    let manifest: PluginManifest =
        serde_json::from_value(raw_value).map_err(|e| format!("manifest.json 解析失败: {e}"))?;
    validate_plugin_id(&manifest.id).map_err(|e| e.to_string())?;
    if manifest.id.starts_with("com.ai00x.") {
        return Err("com.ai00x.* 命名空间保留给官方内置插件".to_string());
    }
    validate_declarative_manifest(&manifest)?;
    Ok(manifest)
}

fn market_cache_dir() -> std::path::PathBuf {
    plugins_dir().join(".market-cache")
}

fn cache_path_for_digest(digest: &str) -> Result<std::path::PathBuf, String> {
    let hex_part = digest
        .strip_prefix("sha256:")
        .ok_or_else(|| "摘要是非法格式".to_string())?;
    if hex_part.len() != 64
        || !hex_part
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err("摘要是非法格式".to_string());
    }
    Ok(market_cache_dir().join(format!("{hex_part}.a00pkg")))
}

fn file_matches_digest(path: &Path, digest: &str) -> bool {
    match std::fs::read(path) {
        Ok(bytes) => format!("sha256:{}", hex::encode(Sha256::digest(&bytes))) == digest,
        Err(_) => false,
    }
}

/// Write the verified package into the content-addressed cache (best effort).
async fn persist_market_cache(cache_path: &Path, source: &Path) -> Result<(), String> {
    if let Some(parent) = cache_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("create market cache: {e}"))?;
    }
    if cache_path.exists() {
        return Ok(());
    }
    let tmp = cache_path.with_extension(format!("tmp-{}", std::process::id()));
    tokio::fs::copy(source, &tmp)
        .await
        .map_err(|e| format!("copy market cache: {e}"))?;
    if let Err(e) = tokio::fs::rename(&tmp, cache_path).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        if !cache_path.exists() {
            return Err(format!("rename market cache: {e}"));
        }
    }
    Ok(())
}

/// Reclaim cache entries no longer referenced by any installed market plugin.
pub(crate) async fn gc_market_cache(registry: &PluginRegistry) {
    let referenced: HashSet<String> = registry
        .sources
        .values()
        .filter(|s| s.source == "market")
        .filter_map(|s| s.digest.as_deref())
        .filter_map(|d| d.strip_prefix("sha256:").map(ToString::to_string))
        .collect();
    let dir = market_cache_dir();
    let Ok(mut entries) = tokio::fs::read_dir(&dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(stem) = name.strip_suffix(".a00pkg") else {
            continue;
        };
        if !referenced.contains(stem) {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}

/// Local package self-check (工坊 / 作者本地预检): same frozen spec as the platform.
/// Returns a structured report instead of a single error string.
#[tauri::command]
pub async fn plugin_market_inspect_package(package_path: String) -> Result<Value, String> {
    let path = std::path::PathBuf::from(&package_path);
    if !path.is_file() {
        return Err(format!("找不到插件包: {package_path}"));
    }
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("读取插件包失败: {e}"))?;
    if metadata.len() > MAX_PACKAGE_COMPRESSED {
        return Ok(json!({
            "passed": false,
            "errors": [format!("压缩包超过上限 {MAX_PACKAGE_COMPRESSED} 字节")],
        }));
    }
    let path_for_task = path.clone();
    let checked = tokio::task::spawn_blocking(move || validate_market_zip(&path_for_task))
        .await
        .map_err(|e| format!("inspect task: {e}"))?;
    match checked {
        Ok(manifest) => {
            let wb = manifest.workbench.as_ref();
            let mut components: Vec<String> = Vec::new();
            if let Some(wb) = wb {
                for page in &wb.pages {
                    if let Some(layout) = page.get("layout").and_then(Value::as_array) {
                        for comp in layout {
                            if let Some(name) = comp.get("component").and_then(Value::as_str) {
                                components.push(name.to_string());
                            }
                        }
                    }
                }
            }
            let actions: Vec<Value> = wb
                .map(|wb| {
                    wb.actions
                        .iter()
                        .filter_map(|a| {
                            a.get("id").and_then(Value::as_str).map(|id| {
                                json!({
                                    "id": id,
                                    "kind": a.get("kind").and_then(Value::as_str).unwrap_or_default(),
                                })
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let expected_asset_name = format!("{}-{}.a00pkg", manifest.id, manifest.version);
            Ok(json!({
                "passed": true,
                "errors": [],
                "pluginId": manifest.id,
                "version": manifest.version,
                "name": manifest.name,
                "runtime": manifest.runtime,
                "permissions": manifest.permissions,
                "workbenchId": wb.map(|w| w.id.clone()),
                "components": components,
                "actions": actions,
                "expectedAssetName": expected_asset_name,
                "expectedReleaseTag": format!("v{}", manifest.version),
                "githubReleaseGuide": "在公开 GitHub 仓库创建 Release，标签使用 v主.次.修，唯一附件命名为 expectedAssetName，并在 Release 说明写入归属 challenge（首次绑定）。",
            }))
        }
        Err(error) => Ok(json!({
            "passed": false,
            "errors": [error],
        })),
    }
}

// ---------------------------------------------------------------------------
// Install / update / switch
// ---------------------------------------------------------------------------

async fn download_blob(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
    dest: &Path,
    expected_digest: &str,
    expected_size: i64,
) -> Result<(), String> {
    if !(url.starts_with("https://")
        || url.starts_with("http://127.0.0.1")
        || url.starts_with("http://localhost"))
    {
        return Err("下载地址必须使用平台 HTTPS 域名".to_string());
    }
    let mut req = client.get(url);
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let resp = req.send().await.map_err(|e| format!("下载失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败: HTTP {}", resp.status().as_u16()));
    }
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("create staging dir: {e}"))?;
    }
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("create staging file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("download stream: {e}"))?;
        total += chunk.len() as u64;
        if total > MAX_PACKAGE_COMPRESSED {
            let _ = tokio::fs::remove_file(dest).await;
            return Err("下载超过大小上限".to_string());
        }
        hasher.update(&chunk);
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| format!("write staging file: {e}"))?;
    }
    tokio::io::AsyncWriteExt::flush(&mut file)
        .await
        .map_err(|e| format!("flush staging file: {e}"))?;
    let digest = format!("sha256:{:x}", hasher.finalize());
    if digest != expected_digest {
        let _ = tokio::fs::remove_file(dest).await;
        return Err("下载文件摘要与签名清单不一致".to_string());
    }
    if total as i64 != expected_size {
        let _ = tokio::fs::remove_file(dest).await;
        return Err("下载文件长度与签名清单不一致".to_string());
    }
    Ok(())
}

/// Install or atomically upgrade a market plugin (same digest/bytes as approved copy).
#[tauri::command]
pub async fn plugin_market_install(
    app: AppHandle,
    request: PluginMarketInstallRequest,
) -> Result<PluginMarketInstallResult, String> {
    validate_plugin_id(&request.plugin_id).map_err(|e| e.to_string())?;
    if request.version.is_empty() || request.version.len() > 64 {
        return Err("版本号非法".to_string());
    }
    if let Some(ch) = request.channel.as_deref() {
        if !matches!(ch, "stable" | "beta") {
            return Err("channel 必须是 stable 或 beta".to_string());
        }
        if !channels::BETA && ch == "beta" {
            return Err("正式版客户端不得读取 Beta 渠道".to_string());
        }
    }
    // Explicit conflict handling: never silently replace a manual/bundled install
    // that happens to use the same plugin id (施工计划 5.3).
    {
        let registry = read_registry().await;
        let existing_dir = plugins_dir().join(&request.plugin_id);
        if existing_dir.exists() {
            let existing_source = registry
                .sources
                .get(&request.plugin_id)
                .map(|s| s.source.as_str())
                .unwrap_or("manual");
            if existing_source != "market" {
                return Err(format!(
                    "CONFLICT_EXISTING_INSTALL:插件 {} 已以 {} 来源安装，禁止静默替换；请先卸载后再从市场安装",
                    request.plugin_id, existing_source
                ));
            }
        }
    }
    let keys = trusted_keys()?;
    let client = http_client()?;
    let base = server_base_url().await;
    let token = member_token().await;

    // 1) Resolve exact version through the trusted server (never a page-provided URL).
    let resolve_url = format!(
        "{base}/api/v1/plugin-market/items/{}/versions/{}/resolve",
        percent_encode_segment(&request.plugin_id),
        percent_encode_segment(&request.version),
    );
    let resolved = get_json(&client, &resolve_url, token.as_deref()).await?;
    let plugin_id = resolved
        .get("pluginId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let version = resolved
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let digest = resolved
        .get("digest")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let size = resolved.get("size").and_then(Value::as_i64).unwrap_or(0);
    let channel = resolved
        .get("channel")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let key_id = resolved
        .get("keyId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if plugin_id != request.plugin_id || version != request.version {
        return Err("解析结果与请求的插件/版本不一致".to_string());
    }
    if !digest.starts_with("sha256:") || size <= 0 || size as u64 > MAX_PACKAGE_COMPRESSED {
        return Err("解析结果摘要或大小非法".to_string());
    }
    if !channels::BETA && channel != "stable" {
        return Err("正式版客户端只接受正式渠道授权".to_string());
    }
    if channel != "stable" && channel != "beta" {
        return Err("渠道授权非法".to_string());
    }

    // 2) Verify signed manifest + channel authorization.
    let manifest = resolved
        .get("manifest")
        .cloned()
        .ok_or_else(|| "解析结果缺少签名清单".to_string())?;
    let manifest_sig = manifest
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| "清单缺少签名".to_string())?;
    if manifest.get("format").and_then(Value::as_str) != Some("ai00-plugin-manifest-v1")
        || manifest.get("pluginId").and_then(Value::as_str) != Some(plugin_id.as_str())
        || manifest.get("version").and_then(Value::as_str) != Some(version.as_str())
        || manifest.get("digest").and_then(Value::as_str) != Some(digest.as_str())
        || manifest.get("size").and_then(Value::as_i64) != Some(size)
    {
        return Err("签名清单与解析结果不一致".to_string());
    }
    let manifest_key_id = manifest
        .get("keyId")
        .and_then(Value::as_str)
        .unwrap_or(key_id.as_str());
    verify_signed_json(&manifest, manifest_sig, Some(manifest_key_id), &keys)?;

    let authorization = resolved
        .get("authorization")
        .cloned()
        .ok_or_else(|| "解析结果缺少渠道授权".to_string())?;
    let auth_sig = authorization
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| "渠道授权缺少签名".to_string())?;
    if authorization.get("format").and_then(Value::as_str) != Some("ai00-plugin-authorization-v1")
        || authorization.get("pluginId").and_then(Value::as_str) != Some(plugin_id.as_str())
        || authorization.get("version").and_then(Value::as_str) != Some(version.as_str())
        || authorization.get("digest").and_then(Value::as_str) != Some(digest.as_str())
        || authorization.get("channel").and_then(Value::as_str) != Some(channel.as_str())
    {
        return Err("渠道授权与清单不一致".to_string());
    }
    if let Some(expires) = authorization.get("expiresAt").and_then(Value::as_str) {
        let expires_at = chrono::DateTime::parse_from_rfc3339(expires)
            .map_err(|_| "渠道授权有效期格式非法".to_string())?;
        if expires_at.with_timezone(&chrono::Utc) < chrono::Utc::now() {
            return Err("渠道授权已过期".to_string());
        }
    }
    let auth_key_id = authorization
        .get("keyId")
        .and_then(Value::as_str)
        .unwrap_or(key_id.as_str());
    verify_signed_json(&authorization, auth_sig, Some(auth_key_id), &keys)?;

    // 3) Sync revocations (remote incremental) then block revoked digests.
    sync_revocations_inner(&client, &base, token.as_deref(), &keys).await?;
    {
        let registry = read_registry().await;
        if let Some(reason) = revoked_reason(&registry, &digest, &channel) {
            return Err(format!("该版本摘要已被撤销，禁止安装: {reason}"));
        }
    }

    // 4) Download the frozen platform blob and verify digest/length.
    let blobs = resolved
        .get("blobs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let blob = blobs
        .iter()
        .find(|b| b.get("digest").and_then(Value::as_str) == Some(digest.as_str()))
        .or_else(|| blobs.first())
        .ok_or_else(|| "缺少平台下载凭证".to_string())?;
    let download_path = blob
        .get("downloadUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少下载地址".to_string())?;
    if !download_path.starts_with("/api/v1/plugin-market/blobs/") {
        return Err("下载地址必须来自平台受信端点".to_string());
    }
    let staging_root = plugins_dir().join(".market-staging");
    let work_id = format!(
        "{}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4(),
        chrono::Utc::now().timestamp_millis()
    );
    // Content-addressed cache: a previously verified digest (e.g. installed during
    // Beta) is reused after promotion without re-downloading (施工计划 5.5).
    let cache_path = cache_path_for_digest(&digest)?;
    let from_cache = cache_path.exists() && file_matches_digest(&cache_path, &digest);
    let zip_path = if from_cache {
        cache_path.clone()
    } else {
        let tmp = staging_root.join(format!("{work_id}.a00pkg"));
        let download_url = format!("{base}{download_path}");
        download_blob(
            &client,
            &download_url,
            token.as_deref(),
            &tmp,
            &digest,
            size,
        )
        .await?;
        if let Err(e) = persist_market_cache(&cache_path, &tmp).await {
            warn!("Failed to persist market package cache: {}", e);
        }
        tmp
    };

    // 5) Validate package structure + declarative runtime before touching the install dir.
    let manifest_parsed = match validate_market_zip(&zip_path) {
        Ok(m) => m,
        Err(e) => {
            // Drop an unusable cached copy as well so the next attempt re-downloads it.
            let _ = tokio::fs::remove_file(&zip_path).await;
            return Err(e);
        }
    };
    if manifest_parsed.id != plugin_id || manifest_parsed.version != version {
        if !from_cache {
            let _ = tokio::fs::remove_file(&zip_path).await;
        }
        return Err("包根 manifest 的 id/version 与解析结果不一致".to_string());
    }

    // 6) New permissions require explicit confirmation (upgrade keeps old version on refusal).
    let plugin_dir = plugins_dir().join(&plugin_id);
    if plugin_dir.exists() {
        let old_manifest = tokio::fs::read_to_string(plugin_dir.join("manifest.json"))
            .await
            .ok()
            .and_then(|c| serde_json::from_str::<PluginManifest>(&c).ok());
        if let Some(old) = old_manifest {
            let added: Vec<String> = manifest_parsed
                .permissions
                .iter()
                .filter(|p| !old.permissions.contains(p))
                .cloned()
                .collect();
            let unconfirmed: Vec<&String> = added
                .iter()
                .filter(|p| !request.accepted_permissions.contains(p))
                .collect();
            if !unconfirmed.is_empty() {
                if !from_cache {
                    let _ = tokio::fs::remove_file(&zip_path).await;
                }
                let payload = json!(unconfirmed.iter().map(|s| (*s).clone()).collect::<Vec<_>>());
                return Err(format!("PERMISSION_CONFIRMATION_REQUIRED:{payload}"));
            }
        }
    }
    if let Some(wb) = manifest_parsed.workbench.as_ref() {
        if let Err(e) = ensure_workbench_id_unique(&wb.id, &plugin_id).await {
            if !from_cache {
                let _ = tokio::fs::remove_file(&zip_path).await;
            }
            return Err(e.to_string());
        }
    }

    // 7) Stage extract, then atomic switch with rollback.
    let extract_dir = staging_root.join(format!("{work_id}-extract"));
    tokio::fs::create_dir_all(&extract_dir)
        .await
        .map_err(|e| format!("create extract dir: {e}"))?;
    let extract_result = {
        let zip_path_clone = zip_path.clone();
        let extract_clone = extract_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let file = std::fs::File::open(&zip_path_clone).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
            extract_zip_to(&mut archive, &extract_clone, None).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("extract task: {e}"))?
    };
    if !from_cache {
        let _ = tokio::fs::remove_file(&zip_path).await;
    }
    if let Err(e) = extract_result {
        let _ = tokio::fs::remove_dir_all(&extract_dir).await;
        return Err(format!("解包失败: {e}"));
    }

    let backup_root = plugins_dir().join(".market-backup");
    let backup_dir = backup_root.join(format!("{plugin_id}-{work_id}"));
    let had_existing = plugin_dir.exists();
    if had_existing {
        tokio::fs::create_dir_all(&backup_root)
            .await
            .map_err(|e| format!("create backup root: {e}"))?;
        // 升级前备份该项目工作台的用户项目目录（保留最近一次升级前快照）。
        if let Some(wb) = manifest_parsed.workbench.as_ref() {
            if let Ok(wb_root) =
                crate::api::workbench_api::resolve_workbench_root(&wb.id, wb.data_dir.as_deref())
            {
                if wb_root.exists() {
                    let project_backup = backup_root.join(format!("{plugin_id}-projects"));
                    let _ = tokio::fs::remove_dir_all(&project_backup).await;
                    let src = wb_root.clone();
                    let dst = project_backup.clone();
                    tokio::task::spawn_blocking(move || {
                        crate::api::workbench_api::copy_dir_all(&src, &dst)
                    })
                    .await
                    .map_err(|e| format!("project backup task: {e}"))?
                    .map_err(|e| format!("升级前备份项目失败: {e}"))?;
                    info!(
                        "Pre-upgrade project backup for {} stored at {}",
                        plugin_id,
                        project_backup.display()
                    );
                }
            }
        }
        if let Err(e) = tokio::fs::rename(&plugin_dir, &backup_dir).await {
            let _ = tokio::fs::remove_dir_all(&extract_dir).await;
            return Err(format!("备份旧版本失败: {e}"));
        }
    }
    if let Err(e) = tokio::fs::rename(&extract_dir, &plugin_dir).await {
        if had_existing {
            let _ = tokio::fs::rename(&backup_dir, &plugin_dir).await;
        }
        let _ = tokio::fs::remove_dir_all(&extract_dir).await;
        return Err(format!("切换新版本失败（已回滚旧版）: {e}"));
    }

    let installed_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0);
    let mut registry = read_registry().await;
    registry.disabled.remove(&plugin_id);
    registry
        .installed_at
        .insert(plugin_id.clone(), installed_at);
    registry.sources.insert(
        plugin_id.clone(),
        PluginSourceRecord {
            source: "market".to_string(),
            version: version.clone(),
            digest: Some(digest.clone()),
            channel: Some(channel.clone()),
            key_id: Some(manifest_key_id.to_string()),
            installed_at,
        },
    );
    if let Err(e) = write_registry(&registry).await {
        // Roll back directory switch when registry persistence fails.
        let _ = tokio::fs::remove_dir_all(&plugin_dir).await;
        if had_existing {
            let _ = tokio::fs::rename(&backup_dir, &plugin_dir).await;
        }
        return Err(format!("写入插件注册表失败（已回滚）: {e}"));
    }
    if had_existing {
        let _ = tokio::fs::remove_dir_all(&backup_dir).await;
    }
    let _ = tokio::fs::remove_dir_all(&extract_dir).await;

    info!(
        "Market plugin installed: {} v{} channel={} digest={}",
        plugin_id, version, channel, digest
    );
    emit_plugins_changed(&app, "installed", &plugin_id);
    Ok(PluginMarketInstallResult {
        plugin_id,
        version,
        digest,
        channel,
        key_id: manifest_key_id.to_string(),
        installed: true,
    })
}

/// Sync signed revocations and disable any installed market plugin whose digest
/// was revoked. Keeps cached revocations across restarts.
#[tauri::command]
pub async fn plugin_market_sync_revocations(app: AppHandle) -> Result<Value, String> {
    let keys = trusted_keys()?;
    let client = http_client()?;
    let base = server_base_url().await;
    let token = member_token().await;
    let seq = sync_revocations_inner(&client, &base, token.as_deref(), &keys).await?;
    let mut registry = read_registry().await;
    let mut blocked: Vec<String> = Vec::new();
    let sources: Vec<(String, PluginSourceRecord)> = registry
        .sources
        .iter()
        .filter(|(_, r)| r.source == "market")
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for (plugin_id, record) in sources {
        if let Some(digest) = record.digest.as_deref() {
            let channel = record.channel.as_deref().unwrap_or("stable");
            if revoked_reason(&registry, digest, channel).is_some() {
                registry.disabled.insert(plugin_id.clone());
                blocked.push(plugin_id);
            }
        }
    }
    if !blocked.is_empty() {
        write_registry(&registry)
            .await
            .map_err(|e| format!("write registry: {e}"))?;
        for id in &blocked {
            warn!("Market plugin disabled due to revocation: {}", id);
            emit_plugins_changed(&app, "disabled", id);
        }
    }
    Ok(json!({ "seq": seq, "blockedPluginIds": blocked }))
}

/// Validate a market-installed declarative workbench through the host allowlist.
/// Never executes package code (no hooks / ESM / native paths).
#[tauri::command]
pub async fn plugin_market_run_workbench(request: MarketWorkbenchRequest) -> Result<Value, String> {
    validate_plugin_id(&request.plugin_id).map_err(|e| e.to_string())?;
    let registry = read_registry().await;
    let source = registry
        .sources
        .get(&request.plugin_id)
        .cloned()
        .ok_or_else(|| "插件未安装或缺少来源记录".to_string())?;
    if source.source != "market" {
        return Err("仅市场审核副本可通过声明式运行时启动".to_string());
    }
    let manifest_path = plugins_dir().join(&request.plugin_id).join("manifest.json");
    let content = tokio::fs::read_to_string(&manifest_path)
        .await
        .map_err(|e| format!("读取已安装清单失败: {e}"))?;
    let manifest: PluginManifest =
        serde_json::from_str(&content).map_err(|e| format!("清单解析失败: {e}"))?;
    validate_declarative_manifest(&manifest)?;
    if let Some(action_id) = request.action_id.as_deref() {
        let declared = manifest
            .workbench
            .as_ref()
            .map(|wb| {
                wb.actions
                    .iter()
                    .any(|a| a.get("id").and_then(Value::as_str) == Some(action_id))
            })
            .unwrap_or(false);
        if !declared {
            return Err(format!("动作未在清单中声明: {action_id}"));
        }
    }
    let wb = manifest.workbench.as_ref();
    Ok(json!({
        "ok": true,
        "result": {
            "pluginId": request.plugin_id,
            "runtime": "workbench-schema-v1",
            "executedAction": request.action_id,
            "input": request.input,
            "workbench": wb,
            "sandboxed": true,
        }
    }))
}

// ---------------------------------------------------------------------------
// Declarative workbench runtime (isolated project directories + host-gated actions)
// ---------------------------------------------------------------------------

/// Load and validate an installed market plugin's declarative manifest.
async fn installed_market_manifest(plugin_id: &str) -> Result<PluginManifest, String> {
    validate_plugin_id(plugin_id).map_err(|e| e.to_string())?;
    let registry = read_registry().await;
    let source = registry
        .sources
        .get(plugin_id)
        .cloned()
        .ok_or_else(|| "插件未安装或缺少来源记录".to_string())?;
    if source.source != "market" {
        return Err("仅市场审核副本可通过声明式运行时使用".to_string());
    }
    let content = tokio::fs::read_to_string(plugins_dir().join(plugin_id).join("manifest.json"))
        .await
        .map_err(|e| format!("读取已安装清单失败: {e}"))?;
    let manifest: PluginManifest =
        serde_json::from_str(&content).map_err(|e| format!("清单解析失败: {e}"))?;
    validate_declarative_manifest(&manifest)?;
    Ok(manifest)
}

/// Workbench root directory (shared convention with `workbench_api`): every
/// project gets its own sub-directory; writes stay inside that directory.
fn workbench_root_for(manifest: &PluginManifest) -> Result<std::path::PathBuf, String> {
    let wb = manifest
        .workbench
        .as_ref()
        .ok_or_else(|| "缺少 workbench 声明".to_string())?;
    let root = crate::api::workbench_api::resolve_workbench_root(&wb.id, wb.data_dir.as_deref())?;
    std::fs::create_dir_all(&root).map_err(|e| format!("创建工作台目录失败: {e}"))?;
    Ok(root)
}

fn project_dir_for(root: &Path, project_id: &str) -> Result<std::path::PathBuf, String> {
    if !crate::api::workbench_api::is_safe_slug(project_id) || project_id.len() > 64 {
        return Err("项目标识非法".to_string());
    }
    Ok(root.join(project_id))
}

async fn read_project_file(dir: &Path) -> Result<Value, String> {
    let raw = tokio::fs::read_to_string(dir.join("project.json"))
        .await
        .map_err(|e| format!("读取项目失败: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("项目文件损坏: {e}"))
}

async fn write_project_file(dir: &Path, value: &Value) -> Result<(), String> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| format!("创建项目目录失败: {e}"))?;
    let content = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("project.json.tmp-{}", std::process::id()));
    tokio::fs::write(&tmp, content)
        .await
        .map_err(|e| format!("写入项目失败: {e}"))?;
    tokio::fs::rename(&tmp, dir.join("project.json"))
        .await
        .map_err(|e| format!("保存项目失败: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn plugin_market_workbench_list_projects(plugin_id: String) -> Result<Value, String> {
    let manifest = installed_market_manifest(&plugin_id).await?;
    let wb = manifest
        .workbench
        .as_ref()
        .ok_or_else(|| "缺少 workbench 声明".to_string())?;
    let root = workbench_root_for(&manifest)?;
    let mut projects: Vec<Value> = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(&root).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            if !entry.file_type().await.map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let Some(id) = entry.file_name().to_str().map(ToString::to_string) else {
                continue;
            };
            if !crate::api::workbench_api::is_safe_slug(&id) {
                continue;
            }
            let Ok(raw) = tokio::fs::read_to_string(entry.path().join("project.json")).await else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            projects.push(json!({
                "id": val.get("id").and_then(Value::as_str).unwrap_or(&id),
                "name": val.get("name").and_then(Value::as_str).unwrap_or("未命名项目"),
                "updatedAt": val.get("updatedAt").and_then(Value::as_str).unwrap_or(""),
            }));
        }
    }
    projects.sort_by(|a, b| {
        b.get("updatedAt")
            .and_then(Value::as_str)
            .cmp(&a.get("updatedAt").and_then(Value::as_str))
    });
    Ok(json!({
        "workbenchId": wb.id,
        "title": wb.title,
        "dataDir": wb.data_dir,
        "projects": projects,
    }))
}

#[tauri::command]
pub async fn plugin_market_workbench_create_project(
    plugin_id: String,
    name: String,
) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("项目名称必填".to_string());
    }
    let manifest = installed_market_manifest(&plugin_id).await?;
    let root = workbench_root_for(&manifest)?;
    let ts = chrono::Utc::now().to_rfc3339();
    let short = uuid::Uuid::new_v4().simple().to_string();
    let id = format!("p{}-{}", chrono::Utc::now().timestamp_millis(), &short[..8]);
    let dir = project_dir_for(&root, &id)?;
    let value = json!({
        "id": id,
        "name": name.chars().take(80).collect::<String>(),
        "createdAt": ts,
        "updatedAt": ts,
        "data": {},
    });
    write_project_file(&dir, &value).await?;
    Ok(value)
}

#[tauri::command]
pub async fn plugin_market_workbench_load_project(
    plugin_id: String,
    project_id: String,
) -> Result<Value, String> {
    let manifest = installed_market_manifest(&plugin_id).await?;
    let root = workbench_root_for(&manifest)?;
    let dir = project_dir_for(&root, &project_id)?;
    read_project_file(&dir).await
}

#[tauri::command]
pub async fn plugin_market_workbench_save_project(
    plugin_id: String,
    project_id: String,
    data: Value,
) -> Result<Value, String> {
    if !data.is_object() {
        return Err("项目数据必须是对象".to_string());
    }
    if serde_json::to_string(&data)
        .map(|s| s.len())
        .unwrap_or(usize::MAX)
        > 2 * 1024 * 1024
    {
        return Err("项目数据超过 2MB 上限".to_string());
    }
    let manifest = installed_market_manifest(&plugin_id).await?;
    let root = workbench_root_for(&manifest)?;
    let dir = project_dir_for(&root, &project_id)?;
    let mut value = read_project_file(&dir).await?;
    value["data"] = data;
    value["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
    write_project_file(&dir, &value).await?;
    Ok(value)
}

#[tauri::command]
pub async fn plugin_market_workbench_import_file(
    plugin_id: String,
    project_id: String,
    field: String,
    source_path: String,
) -> Result<Value, String> {
    if !crate::api::workbench_api::is_safe_slug(&field) || field.len() > 32 {
        return Err("字段名非法".to_string());
    }
    let meta = tokio::fs::metadata(&source_path)
        .await
        .map_err(|e| format!("读取文件失败: {e}"))?;
    if meta.len() > 1024 * 1024 {
        return Err("导入文件超过 1MB 上限".to_string());
    }
    let text = tokio::fs::read_to_string(&source_path)
        .await
        .map_err(|e| format!("仅支持 UTF-8 文本文件: {e}"))?;
    let manifest = installed_market_manifest(&plugin_id).await?;
    let root = workbench_root_for(&manifest)?;
    let dir = project_dir_for(&root, &project_id)?;
    let mut value = read_project_file(&dir).await?;
    if !value["data"].is_object() {
        value["data"] = json!({});
    }
    value["data"][field] = Value::String(text);
    value["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
    write_project_file(&dir, &value).await?;
    Ok(value)
}

fn render_project_markdown(project: &Value) -> String {
    let name = project
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("project");
    let mut out = format!("# {name}\n\n");
    if let Some(data) = project.get("data").and_then(Value::as_object) {
        for (key, value) in data {
            out.push_str(&format!("## {key}\n\n"));
            match value {
                Value::String(text) => {
                    out.push_str(text);
                    out.push_str("\n\n");
                }
                other => {
                    out.push_str(&format!(
                        "```json\n{}\n```\n\n",
                        serde_json::to_string_pretty(other).unwrap_or_default()
                    ));
                }
            }
        }
    }
    out
}

#[tauri::command]
pub async fn plugin_market_workbench_export_file(
    plugin_id: String,
    project_id: String,
    dest_path: String,
    format: String,
) -> Result<Value, String> {
    let ext = match format.to_ascii_lowercase().as_str() {
        "markdown" | "md" => "md",
        "json" => "json",
        "txt" => "txt",
        other => return Err(format!("不支持的导出格式: {other}")),
    };
    let dest = std::path::PathBuf::from(&dest_path);
    let actual_ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if actual_ext != ext {
        return Err(format!("导出文件扩展名必须为 .{ext}"));
    }
    let manifest = installed_market_manifest(&plugin_id).await?;
    let root = workbench_root_for(&manifest)?;
    let dir = project_dir_for(&root, &project_id)?;
    let value = read_project_file(&dir).await?;
    let data = value.get("data").cloned().unwrap_or_else(|| json!({}));
    let content = match ext {
        "json" => serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?,
        "md" => render_project_markdown(&value),
        _ => serde_json::to_string(&data).map_err(|e| e.to_string())?,
    };
    if content.len() > 5 * 1024 * 1024 {
        return Err("导出内容超过 5MB 上限".to_string());
    }
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("创建导出目录失败: {e}"))?;
        }
    }
    tokio::fs::write(&dest, content.as_bytes())
        .await
        .map_err(|e| format!("写入导出文件失败: {e}"))?;
    Ok(json!({
        "writtenBytes": content.len(),
        "format": ext,
    }))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchAiActionRequest {
    pub plugin_id: String,
    pub action_id: String,
    pub input_text: String,
}

/// Host-gated AI action for declarative workbenches: requires the installed
/// market plugin to declare `ai:model` and the action kind to be allowlisted.
#[tauri::command]
pub async fn plugin_market_workbench_ai_action(
    state: tauri::State<'_, crate::api::app_state::AppState>,
    request: WorkbenchAiActionRequest,
) -> Result<Value, String> {
    let manifest = installed_market_manifest(&request.plugin_id).await?;
    if !manifest.permissions.iter().any(|p| p == "ai:model") {
        return Err("插件未声明 ai:model 权限，宿主拒绝调用模型".to_string());
    }
    let wb = manifest
        .workbench
        .as_ref()
        .ok_or_else(|| "缺少 workbench 声明".to_string())?;
    let action = wb
        .actions
        .iter()
        .find(|a| a.get("id").and_then(Value::as_str) == Some(request.action_id.as_str()))
        .ok_or_else(|| "动作未在清单中声明".to_string())?;
    let kind = action
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !matches!(kind, "ai.summarize" | "ai.extract" | "ai.classify") {
        return Err(format!("动作 {kind} 不是宿主允许的 AI 动作"));
    }
    if request.input_text.trim().is_empty() {
        return Err("输入内容为空".to_string());
    }
    let system_prompt = match kind {
        "ai.summarize" => "你是文本摘要助手。直接输出简洁的中文摘要，不要添加多余解释。",
        "ai.extract" => {
            "你是信息抽取助手。从文本中按主题抽取要点，用简洁的 Markdown 列表输出结果。"
        }
        _ => "你是文本分类助手。给出分类结果与一句话理由。",
    };
    let response = crate::api::plugin_api::plugin_ai_complete_inner(
        &state,
        crate::api::plugin_api::PluginAiCompleteRequest {
            plugin_id: request.plugin_id.clone(),
            prompt: request.input_text.chars().take(20000).collect(),
            system_prompt: Some(system_prompt.to_string()),
            model: None,
            max_tokens: Some(1024),
            temperature: Some(0.2),
            top_p: None,
            presence_penalty: None,
            frequency_penalty: None,
            stop: None,
            tag: Some(format!("workbench:{}", wb.id)),
            messages: None,
        },
    )
    .await?;
    Ok(json!({
        "actionId": request.action_id,
        "kind": kind,
        "text": response.text,
        "model": response.model,
        "local": response.local,
    }))
}
