use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub name: String,
    pub size: u64,
    pub hash: String,
    pub url: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub legacy_key: Option<String>,
    #[serde(default)]
    pub download_urls: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentManifest {
    #[serde(default)]
    pub version: String,
    pub models: HashMap<String, ModelInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnifiedManifest {
    pub version: String,
    pub updated_at: String,
    pub components: HashMap<String, ComponentManifest>,
    #[serde(default)]
    pub hosts: HashMap<String, HostConfig>,
    #[serde(default)]
    pub aliases: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostConfig {
    pub name: String,
    pub base: String,
}

impl Default for UnifiedManifest {
    fn default() -> Self {
        Self::new()
    }
}

impl UnifiedManifest {
    pub fn new() -> Self {
        Self {
            version: "2.0.0".to_string(),
            updated_at: chrono::Utc::now().to_rfc3339(),
            components: HashMap::new(),
            hosts: HashMap::new(),
            aliases: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelUpdateInfo {
    pub component: String,
    pub name: String,
    pub key: String,
    pub url: String,
    #[serde(default)]
    pub size: u64,
    pub download_url: String,
    #[serde(default)]
    pub available_hosts: HashMap<String, String>,
    pub local_hash: Option<String>,
    pub remote_hash: String,
    pub needs_update: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckResult {
    pub has_update: bool,
    pub updates: Vec<ModelUpdateInfo>,
}

#[derive(Debug, Clone)]
struct HostSpeed {
    host_key: String,
    /// Time to first byte (ms). `u64::MAX` means the host is unreachable.
    latency_ms: u64,
    /// Measured download throughput in bytes/second from a real ranged GET
    /// (follows redirects down to the final CDN). 0 when unreachable.
    throughput_bps: u64,
}

// GUI is independent of the selectable chat model.
const STARTUP_MODEL_COMPONENTS: &[&str] = &["asr", "tts", "gui"];
pub const GUI_PATH: &str = "gui/ai00-gui-v3-f16.gguf";

pub fn gui_release(info: &ModelInfo) -> bool {
    info.url == GUI_PATH
        && info.name == "ai00-gui-v3-f16.gguf"
        && info.required
        && (1..=256 * 1024 * 1024).contains(&info.size)
        && info
            .hash
            .strip_prefix("sha256:")
            .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()))
}

fn gui_matches(path: &std::path::Path, info: &ModelInfo) -> bool {
    use sha2::{Digest, Sha256};
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).ok() == Some(info.size)
        && format!("sha256:{:x}", hash.finalize()).eq_ignore_ascii_case(&info.hash)
}

/// Qwen3-TTS 模型（可选引擎）：启动时不自动下载，仅在用户选择 Qwen3-TTS 时按需下载。
fn is_optional_tts_model(info: &ModelInfo) -> bool {
    info.url.starts_with("tts/gguf_")
        || info.url.starts_with("tts/tokenizer/")
        || info.url.starts_with("tts/mtmd/")
        || info.url.starts_with("tts/preset_speakers/")
}

/// Qwen3-ASR 旧版可选模型：默认 ASR 是 TinyASR，启动时不再自动下载 Qwen3-ASR 权重（已有安装仍可兼容使用）。
fn is_optional_asr_model(info: &ModelInfo) -> bool {
    info.url.starts_with("asr/Qwen3-ASR-") || info.url.starts_with("asr/mmproj-Qwen3-ASR-")
}

pub struct ModelChecker {
    client: reqwest::Client,
    host_speeds: Arc<Mutex<Vec<HostSpeed>>>,
}

impl Default for ModelChecker {
    fn default() -> Self {
        Self::new()
    }
}

impl ModelChecker {
    pub fn new() -> Self {
        Self {
            client: reqwest::Client::builder()
                .user_agent(crate::channels::USER_AGENT)
                .connect_timeout(std::time::Duration::from_secs(15))
                .build()
                .unwrap_or_else(|_| {
                    log::warn!(
                        "[model_checker] Failed to build HTTP client with timeout, using default"
                    );
                    reqwest::Client::new()
                }),
            host_speeds: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn get_cached_manifest_path() -> std::path::PathBuf {
        super::runtime::get_models_dir().join("manifest.json")
    }

    pub(crate) fn load_cached_manifest() -> Option<UnifiedManifest> {
        let path = Self::get_cached_manifest_path();
        if !path.exists() {
            return None;
        }
        match std::fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str::<UnifiedManifest>(&text) {
                Ok(manifest) => {
                    log::info!("[model_checker] Loaded cached manifest from {:?}", path);
                    Some(manifest)
                }
                Err(e) => {
                    log::warn!("[model_checker] Failed to parse cached manifest: {}", e);
                    None
                }
            },
            Err(e) => {
                log::warn!("[model_checker] Failed to read cached manifest: {}", e);
                None
            }
        }
    }

    pub fn save_cached_manifest(manifest: &UnifiedManifest) {
        let path = Self::get_cached_manifest_path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match serde_json::to_string_pretty(manifest) {
            Ok(text) => {
                if let Err(e) = std::fs::write(&path, text) {
                    log::warn!("[model_checker] Failed to save cached manifest: {}", e);
                } else {
                    log::info!("[model_checker] Saved cached manifest to {:?}", path);
                }
            }
            Err(e) => {
                log::warn!("[model_checker] Failed to serialize manifest: {}", e);
            }
        }
    }

    pub async fn check_updates(&self, manifest_url: Option<&str>) -> Result<CheckResult, String> {
        let remote_manifest = self.fetch_remote_manifest(manifest_url).await?;

        Self::save_cached_manifest(&remote_manifest);

        self.run_speed_test(&remote_manifest).await;

        let cached_manifest = Self::load_cached_manifest();
        let models_dir = super::runtime::get_models_dir();
        let mut updates = Vec::new();

        log::info!(
            "[model_checker] check_updates: remote components: {:?}",
            remote_manifest.components.keys().collect::<Vec<_>>()
        );

        for (component_name, component) in &remote_manifest.components {
            if !STARTUP_MODEL_COMPONENTS.contains(&component_name.as_str()) {
                continue;
            }
            log::info!(
                "[model_checker] check_updates: component {} has {} models",
                component_name,
                component.models.len()
            );
            for (model_name, remote_info) in &component.models {
                if component_name == "gui"
                    && (model_name != "ai00-gui-v3-f16" || !gui_release(remote_info))
                {
                    continue;
                }
                // Qwen3-TTS / 旧版 Qwen3-ASR 为可选引擎，启动检查时跳过；仅保留已标记必下的模型（如 mili / TinyASR）。
                if !remote_info.required
                    || is_optional_tts_model(remote_info)
                    || is_optional_asr_model(remote_info)
                {
                    continue;
                }
                let local_path = models_dir.join(&remote_info.url);
                let cached_hash = cached_manifest.as_ref().and_then(|cm| {
                    cm.components
                        .get(component_name)
                        .and_then(|c| c.models.get(model_name))
                        .map(|m| m.hash.clone())
                });

                let needs_update = if component_name == "gui" {
                    let info = remote_info.clone();
                    !tokio::task::spawn_blocking(move || gui_matches(&local_path, &info))
                        .await
                        .map_err(|e| e.to_string())?
                } else if !local_path.exists() {
                    log::info!(
                        "[model_checker] {} not found, needs download",
                        remote_info.url
                    );
                    true
                } else {
                    let local_size = std::fs::metadata(&local_path).map(|m| m.len()).unwrap_or(0);

                    if remote_info.size > 0 && local_size != remote_info.size {
                        log::info!(
                            "[model_checker] {} size mismatch: local={} remote={}, needs re-download",
                            remote_info.url,
                            local_size,
                            remote_info.size
                        );
                        true
                    } else if let Some(ref cached) = cached_hash {
                        if cached != &remote_info.hash {
                            log::info!(
                                "[model_checker] {} hash changed, needs update",
                                remote_info.url
                            );
                            true
                        } else {
                            log::info!(
                                "[model_checker] {} up-to-date (size+hash matched), skipping",
                                remote_info.url
                            );
                            false
                        }
                    } else {
                        log::info!(
                            "[model_checker] {} exists (size ok) but no cached hash, needs verify",
                            remote_info.url
                        );
                        true
                    }
                };

                if needs_update {
                    let available_hosts = build_available_hosts(&remote_manifest, remote_info);
                    let download_url = choose_download_url(
                        &available_hosts,
                        &remote_manifest,
                        remote_info,
                        &self.host_speeds,
                    )
                    .await?;
                    updates.push(ModelUpdateInfo {
                        component: component_name.clone(),
                        name: model_name.clone(),
                        key: model_name.clone(),
                        url: remote_info.url.clone(),
                        size: remote_info.size,
                        download_url,
                        available_hosts,
                        local_hash: cached_hash,
                        remote_hash: remote_info.hash.clone(),
                        needs_update,
                    });
                }
            }
        }

        Ok(CheckResult {
            has_update: !updates.is_empty(),
            updates,
        })
    }

    /// 检查某组件下可选引擎模型的差异（设置页按需触发下载）。
    /// `skip` 用于排除同组件里不属于该可选引擎的文件（如 TTS 的 preset_speakers）。
    async fn check_optional_updates_for(
        &self,
        component_name: &str,
        label: &str,
        is_optional: fn(&ModelInfo) -> bool,
        skip: fn(&ModelInfo) -> bool,
    ) -> Result<CheckResult, String> {
        let has_models = |manifest: &UnifiedManifest| {
            manifest
                .components
                .get(component_name)
                .is_some_and(|component| {
                    component
                        .models
                        .values()
                        .any(|info| is_optional(info) && !skip(info))
                })
        };
        let remote_manifest = match self.fetch_remote_manifest(None).await {
            Ok(manifest) if has_models(&manifest) => manifest,
            _ => Self::load_cached_manifest()
                .filter(has_models)
                .ok_or_else(|| format!("模型清单暂无 {label} 可选模型"))?,
        };
        let cached_manifest = Self::load_cached_manifest();
        let models_dir = super::runtime::get_models_dir();
        let mut updates = Vec::new();
        if let Some(component) = remote_manifest.components.get(component_name) {
            for (model_name, remote_info) in &component.models {
                if !is_optional(remote_info) || skip(remote_info) {
                    continue;
                }
                let local_path = models_dir.join(&remote_info.url);
                let cached_hash = cached_manifest.as_ref().and_then(|cm| {
                    cm.components
                        .get(component_name)
                        .and_then(|c| c.models.get(model_name))
                        .map(|m| m.hash.clone())
                });
                let needs_update = if !local_path.exists() {
                    true
                } else {
                    let local_size = std::fs::metadata(&local_path).map(|m| m.len()).unwrap_or(0);
                    if remote_info.size > 0 && local_size != remote_info.size {
                        true
                    } else if let Some(ref cached) = cached_hash {
                        cached != &remote_info.hash
                    } else {
                        true
                    }
                };
                if needs_update {
                    let available_hosts = build_available_hosts(&remote_manifest, remote_info);
                    let download_url = choose_download_url(
                        &available_hosts,
                        &remote_manifest,
                        remote_info,
                        &self.host_speeds,
                    )
                    .await?;
                    updates.push(ModelUpdateInfo {
                        component: component_name.to_string(),
                        name: model_name.clone(),
                        key: model_name.clone(),
                        url: remote_info.url.clone(),
                        size: remote_info.size,
                        download_url,
                        available_hosts,
                        local_hash: cached_hash,
                        remote_hash: remote_info.hash.clone(),
                        needs_update,
                    });
                }
            }
        }
        Ok(CheckResult {
            has_update: !updates.is_empty(),
            updates,
        })
    }

    /// 检查可选的 Qwen3-TTS 模型差异（由设置页按需触发下载）。
    pub async fn check_optional_tts_updates(&self) -> Result<CheckResult, String> {
        self.check_optional_updates_for("tts", "Qwen3-TTS", is_optional_tts_model, |info| {
            info.url.starts_with("tts/preset_speakers/")
        })
        .await
    }

    /// 检查可选的 Qwen3-ASR 模型差异（默认引擎是 TinyASR，用户切到 Qwen3-ASR 时按需下载）。
    pub async fn check_optional_asr_updates(&self) -> Result<CheckResult, String> {
        self.check_optional_updates_for("asr", "Qwen3-ASR", is_optional_asr_model, |_| false)
            .await
    }

    async fn run_speed_test(&self, manifest: &UnifiedManifest) {
        let all_hosts = collect_all_hosts(manifest);

        if all_hosts.is_empty() {
            log::warn!("[model_checker] No hosts available for speed test");
            return;
        }

        log::info!(
            "[model_checker] Starting speed test for {} hosts",
            all_hosts.len()
        );

        let test_path = "asr/tokenizer.json";
        let mut results: Vec<HostSpeed> = Vec::new();

        let mut handles = Vec::new();

        for (host_key, base_url) in &all_hosts {
            let host_key = host_key.clone();
            let test_url = format!("{}/{}", base_url.trim_end_matches('/'), test_path);
            let client = self.client.clone();

            handles.push(tokio::spawn(async move {
                measure_host_speed(client, test_url).await.map(|mut s| {
                    s.host_key = host_key.clone();
                    s
                })
            }));
        }

        for handle in handles {
            if let Ok(Some(speed)) = handle.await {
                results.push(speed);
            }
        }

        // Rank by measured throughput (primary) then TTFB (tie-break).
        // Unreachable hosts (latency == MAX) sink to the bottom naturally.
        results.sort_by(|a, b| {
            b.throughput_bps
                .cmp(&a.throughput_bps)
                .then(a.latency_ms.cmp(&b.latency_ms))
        });

        for speed in &results {
            if speed.latency_ms == u64::MAX {
                log::warn!(
                    "[model_checker] Speed ranking: host={} UNREACHABLE",
                    speed.host_key
                );
            } else {
                log::info!(
                    "[model_checker] Speed ranking: host={} ttfb={}ms throughput={}KB/s",
                    speed.host_key,
                    speed.latency_ms,
                    speed.throughput_bps / 1024
                );
            }
        }

        let mut speeds = self.host_speeds.lock().await;
        *speeds = results;
    }

    async fn fetch_remote_manifest(
        &self,
        manifest_url: Option<&str>,
    ) -> Result<UnifiedManifest, String> {
        let candidates = if crate::channels::BETA {
            crate::channels::MIRRORS
                .iter()
                .map(|base| format!("{base}/models-manifest.json"))
                .chain(std::iter::once(format!(
                    "{}/models-manifest.json",
                    crate::channels::RELEASE_BASE
                )))
                .collect()
        } else if let Some(url) = manifest_url {
            vec![url.to_string()]
        } else {
            // ModelScope first: direct download without overseas CDN redirects,
            // most reliable for CN users. hf-mirror/hf as fallbacks.
            vec![
                "https://modelscope.cn/models/cgisky/Ai00-X/resolve/master/manifest.json"
                    .to_string(),
                "https://hf-mirror.com/cgisky/ai00-x-gguf/resolve/main/manifest.json".to_string(),
                "https://huggingface.co/cgisky/ai00-x-gguf/resolve/main/manifest.json".to_string(),
            ]
        };

        let mut last_error = String::from("No manifest candidates configured");
        for url in candidates {
            match self.fetch_manifest_url(&url).await {
                Ok(manifest) => return Ok(manifest),
                Err(err) => {
                    last_error = format!("{url}: {err}");
                    log::warn!(
                        "[model_checker] fetch_remote_manifest failed: {}",
                        last_error
                    );
                }
            }
        }

        Err(last_error)
    }

    async fn fetch_manifest_url(&self, url: &str) -> Result<UnifiedManifest, String> {
        if crate::channels::BETA {
            let client = crate::channels::client()?;
            let (bytes, sig) = tokio::try_join!(
                crate::channels::small(&client, url.to_string(), 1048576),
                crate::channels::small(&client, format!("{url}.sig"), 4096)
            )?;
            jev_evolve::distribution::verify_manifest(
                &bytes,
                std::str::from_utf8(&sig).map_err(|e| e.to_string())?,
            )
            .map_err(|_| "invalid model catalog signature")?;
            let data: serde_json::Value =
                serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            if !crate::channels::accepts(&data) {
                return Err("model channel mismatch".into());
            }
            return serde_json::from_value(data).map_err(|e| e.to_string());
        }
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Failed to fetch manifest: {}", e))?;

        if !response.status().is_success() {
            return Err(format!("HTTP error: {}", response.status()));
        }

        let text = response
            .text()
            .await
            .map_err(|e| format!("Failed to read response: {}", e))?;

        serde_json::from_str(&text).map_err(|e| format!("Failed to parse manifest: {}", e))
    }
}

/// Builtin mirror list. Order defines the static fallback preference.
/// Extra mirrors can be added remotely via `hosts` in manifest.json —
/// manifest entries always win over these defaults.
const BUILTIN_HOSTS: &[(&str, &str)] = &[
    (
        "ms",
        "https://modelscope.cn/models/cgisky/Ai00-X/resolve/master",
    ),
    (
        "hf-mirror",
        "https://hf-mirror.com/cgisky/ai00-x/resolve/main",
    ),
    ("hf", "https://huggingface.co/cgisky/ai00-x/resolve/main"),
];

fn collect_all_hosts(manifest: &UnifiedManifest) -> Vec<(String, String)> {
    let mut hosts: Vec<(String, String)> = manifest
        .hosts
        .iter()
        .map(|(k, v)| (k.clone(), v.base.clone()))
        .collect();

    for (key, base) in BUILTIN_HOSTS {
        if !hosts.iter().any(|(k, _)| k == key) {
            hosts.push((key.to_string(), base.to_string()));
        }
    }

    hosts
}

/// Measure a host's real download speed with a ranged GET.
///
/// Why not HEAD latency: proxies like hf-mirror.com answer HEAD on small files
/// quickly, yet redirect large xet-backed files to `us.aws.cdn.hf.co` which is
/// often unreachable from CN. Only an actual download that follows the
/// redirect chain to the final CDN exposes this. We fetch up to 256 KiB of a
/// real repo file and derive throughput from it.
async fn measure_host_speed(client: reqwest::Client, test_url: String) -> Option<HostSpeed> {
    use futures::StreamExt;

    const SPEED_TEST_BYTES: usize = 256 * 1024;
    const SPEED_TEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

    let start = std::time::Instant::now();
    let resp = client
        .get(&test_url)
        .header(
            reqwest::header::RANGE,
            format!("bytes=0-{}", SPEED_TEST_BYTES - 1),
        )
        .timeout(SPEED_TEST_TIMEOUT)
        .send()
        .await;

    let resp = match resp {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            log::warn!(
                "[model_checker] Speed test: {} -> HTTP {} (not ok)",
                test_url,
                r.status()
            );
            return Some(HostSpeed {
                host_key: String::new(),
                latency_ms: u64::MAX,
                throughput_bps: 0,
            });
        }
        Err(e) => {
            log::warn!("[model_checker] Speed test: {} FAILED: {}", test_url, e);
            return Some(HostSpeed {
                host_key: String::new(),
                latency_ms: u64::MAX,
                throughput_bps: 0,
            });
        }
    };
    let ttfb_ms = start.elapsed().as_millis() as u64;

    // Read up to SPEED_TEST_BYTES from the (possibly redirected) body.
    let mut stream = resp.bytes_stream();
    let mut read: usize = 0;
    let dl_start = std::time::Instant::now();
    while read < SPEED_TEST_BYTES {
        let chunk = match tokio::time::timeout(SPEED_TEST_TIMEOUT, stream.next()).await {
            Ok(Some(Ok(c))) => c,
            Ok(None) => break, // body shorter than the probe size
            Ok(Some(Err(e))) => {
                log::warn!(
                    "[model_checker] Speed test: {} stream error after {} bytes: {}",
                    test_url,
                    read,
                    e
                );
                return Some(HostSpeed {
                    host_key: String::new(),
                    latency_ms: u64::MAX,
                    throughput_bps: 0,
                });
            }
            Err(_) => {
                log::warn!(
                    "[model_checker] Speed test: {} timed out after {} bytes",
                    test_url,
                    read
                );
                return Some(HostSpeed {
                    host_key: String::new(),
                    latency_ms: u64::MAX,
                    throughput_bps: 0,
                });
            }
        };
        read += chunk.len();
    }
    let dl_ms = dl_start.elapsed().as_millis().max(1) as u64;

    let throughput_bps = read as u64 * 1000 / dl_ms;
    log::info!(
        "[model_checker] Speed test: {} ttfb={}ms downloaded={}B in {}ms => {}KB/s",
        test_url,
        ttfb_ms,
        read,
        dl_ms,
        throughput_bps / 1024
    );

    Some(HostSpeed {
        host_key: String::new(),
        latency_ms: ttfb_ms,
        throughput_bps,
    })
}

pub fn gui_urls() -> Vec<String> {
    BUILTIN_HOSTS
        .iter()
        .map(|(_, base)| {
            let base = base.replace("cgisky/ai00-x/", "cgisky/ai00-x-gguf/");
            format!("{base}/{GUI_PATH}")
        })
        .collect()
}

fn build_available_hosts(
    manifest: &UnifiedManifest,
    remote_info: &ModelInfo,
) -> HashMap<String, String> {
    if remote_info.url == GUI_PATH {
        return BUILTIN_HOSTS
            .iter()
            .map(|(key, _)| key.to_string())
            .zip(gui_urls())
            .collect();
    }
    if !remote_info.download_urls.is_empty() {
        let mut urls = remote_info.download_urls.clone();
        for (key, base) in BUILTIN_HOSTS {
            urls.entry(key.to_string()).or_insert(format!(
                "{}/{}",
                base.trim_end_matches('/'),
                remote_info.url
            ));
        }
        return urls;
    }

    let mut hosts = manifest
        .hosts
        .iter()
        .map(|(host, config)| {
            (
                host.clone(),
                format!("{}/{}", config.base.trim_end_matches('/'), remote_info.url),
            )
        })
        .collect::<HashMap<_, _>>();

    for (key, base) in BUILTIN_HOSTS {
        hosts.entry(key.to_string()).or_insert(format!(
            "{}/{}",
            base.trim_end_matches('/'),
            remote_info.url
        ));
    }

    hosts
}

async fn choose_download_url(
    available_hosts: &HashMap<String, String>,
    manifest: &UnifiedManifest,
    remote_info: &ModelInfo,
    host_speeds: &Arc<Mutex<Vec<HostSpeed>>>,
) -> Result<String, String> {
    let speeds = host_speeds.lock().await;

    // `speeds` is pre-sorted by measured download throughput (see
    // run_speed_test). The throughput probe is an actual ranged download that
    // follows redirects to the final CDN, so proxies whose large-file CDN is
    // unreachable (e.g. hf-mirror -> us.aws.cdn.hf.co from CN) are already
    // marked unreachable and skipped here. Pick the fastest usable host.
    for speed in speeds.iter() {
        if speed.latency_ms == u64::MAX {
            continue;
        }
        if let Some(url) = available_hosts.get(&speed.host_key) {
            log::info!(
                "[model_checker] Selected host {} (ttfb={}ms, {}KB/s) for {}",
                speed.host_key,
                speed.latency_ms,
                speed.throughput_bps / 1024,
                remote_info.url
            );
            return Ok(url.clone());
        }
    }

    drop(speeds);

    // Speed test unavailable (e.g. all probes failed): fall back to a static
    // preference order that works well for the CN-majority user base.
    for preferred in ["ms", "hf-mirror", "hf"] {
        if let Some(url) = available_hosts.get(preferred) {
            return Ok(url.clone());
        }
    }

    if let Some(url) = available_hosts.values().next() {
        return Ok(url.clone());
    }

    if let Some(host) = manifest.hosts.values().next() {
        return Ok(format!(
            "{}/{}",
            host.base.trim_end_matches('/'),
            remote_info.url
        ));
    }

    Err(format!("No download url available for {}", remote_info.url))
}

#[cfg(test)]
mod gui_tests {
    use super::*;

    #[test]
    fn gui_catalog_restricts_path_and_sources() {
        let mut model = ModelInfo {
            name: "ai00-gui-v3-f16.gguf".into(),
            size: 80435203,
            hash: format!("sha256:{}", "a".repeat(64)),
            url: GUI_PATH.into(),
            required: true,
            legacy_key: None,
            download_urls: HashMap::new(),
        };
        assert!(gui_release(&model));
        assert!(gui_urls()
            .iter()
            .all(|url| url.starts_with("https://") && url.ends_with(GUI_PATH)));
        model.url = "../bad.gguf".into();
        assert!(!gui_release(&model));
        model.url = GUI_PATH.into();
        model.hash = "sha256:bad".into();
        assert!(!gui_release(&model));
    }

    #[test]
    fn qwen_asr_is_optional_but_tinyasr_is_not() {
        let info = |url: &str, required: bool| ModelInfo {
            name: url.rsplit('/').next().unwrap_or("").into(),
            size: 1,
            hash: String::new(),
            url: url.into(),
            required,
            legacy_key: None,
            download_urls: HashMap::new(),
        };
        assert!(is_optional_asr_model(&info(
            "asr/Qwen3-ASR-0.6B-Q8_0.gguf",
            false
        )));
        assert!(is_optional_asr_model(&info(
            "asr/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf",
            false
        )));
        assert!(!is_optional_asr_model(&info("asr/zh.tzf.gz", true)));
        assert!(!is_optional_asr_model(&info(
            "asr/silero_vad.onnx.gz",
            true
        )));
        assert!(!is_optional_tts_model(&info(
            "asr/en-es-it-pt.tzf.gz",
            true
        )));
    }
}
