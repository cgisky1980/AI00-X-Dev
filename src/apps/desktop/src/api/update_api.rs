//! App self-update via tauri-plugin-updater (exe-level updates).
//!
//! Resource-level updates (frontend zips / runtime) are handled by
//! `crate::resource_manager`; this module only covers the application binary.

use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

async fn latest(app: &AppHandle) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let target = tauri_plugin_updater::target().ok_or("unsupported platform")?;
    let mut jobs = tokio::task::JoinSet::new();
    for base in [
        crate::channels::RELEASE_BASE,
        crate::channels::MIRRORS[0],
        crate::channels::MIRRORS[1],
    ] {
        let url = format!("{base}/latest-{target}.json");
        let handle = app.clone();
        let platform = target.clone();
        jobs.spawn(async move {
            let client = crate::channels::client().ok()?;
            let (bytes, sig) = tokio::try_join!(
                crate::channels::small(&client, url.clone(), 262144),
                crate::channels::small(&client, format!("{url}.sig"), 4096)
            )
            .ok()?;
            jev_evolve::distribution::verify_manifest(&bytes, std::str::from_utf8(&sig).ok()?)
                .ok()?;
            let meta: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
            let artifact = &meta["platforms"][&platform];
            let v = semver::Version::parse(meta["version"].as_str()?).ok()?;
            let beta = crate::channels::BETA;
            let valid_pre = if beta {
                v.pre
                    .as_str()
                    .strip_prefix("beta.")
                    .is_some_and(|n| n.parse::<u64>().is_ok())
            } else {
                v.pre.is_empty()
            };
            if !crate::channels::accepts(&meta) || !valid_pre || !v.build.is_empty() {
                return None;
            }
            if v <= semver::Version::parse(&handle.package_info().version.to_string()).ok()? {
                return Some(None);
            }
            let updater = handle
                .updater_builder()
                .configure_client(|c| {
                    c.https_only(true)
                        .connect_timeout(Duration::from_secs(5))
                        .read_timeout(Duration::from_secs(25))
                })
                .timeout(Duration::from_secs(10))
                .endpoints(vec![url.parse().ok()?])
                .ok()?
                .build()
                .ok()?;
            let update = updater.check().await.ok()?;
            if let Some(u) = &update {
                if meta["version"] != u.version
                    || artifact["url"] != u.download_url.as_str()
                    || artifact["signature"] != u.signature
                {
                    return None;
                }
                let tag = format!("v{v}");
                if !u.download_url.as_str().starts_with(&format!(
                    "https://github.com/{}/releases/download/{tag}/",
                    crate::channels::REPOSITORY
                )) {
                    return None;
                }
            }
            Some(update)
        });
    }
    let mut reachable = false;
    let mut candidates = vec![];
    while let Some(job) = jobs.join_next().await {
        if let Ok(Some(result)) = job {
            reachable = true;
            if let Some(u) = result {
                if let Ok(v) = semver::Version::parse(&u.version) {
                    candidates.push((v, u))
                }
            }
        }
    }
    if !reachable {
        return Err("No desktop update source available".into());
    }
    Ok(candidates
        .into_iter()
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, u)| u))
}

pub async fn check_app_update(
    app: AppHandle,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    latest(&app).await
}

pub async fn install_app_update(
    app: AppHandle,
    mut update: tauri_plugin_updater::Update,
) -> Result<(), String> {
    log::info!(
        "[updater] installing update {} (current {})",
        update.version,
        update.current_version
    );

    let original = update.download_url.to_string();
    let file = original.rsplit('/').next().ok_or("asset")?;
    let mut urls = vec![original.clone()];
    urls.extend(crate::channels::MIRRORS.map(|base| format!("{base}/{file}")));
    update.timeout = Some(Duration::from_secs(900));
    for url in urls {
        update.download_url = url.parse().map_err(|_| "invalid asset")?;
        let mut received = 0u64;
        let mut last = 0;
        if let Ok(bytes) = update
            .download(
                |chunk, total| {
                    received += chunk as u64;
                    if let Some(size) = total.filter(|s| *s > 0) {
                        let p = (received.saturating_mul(100) / size).min(100);
                        if p != last {
                            crate::components::progress(&app, "Ai00-X", p);
                            last = p;
                        }
                    }
                },
                || {},
            )
            .await
        {
            update.install(bytes).map_err(|e| format!("install: {e}"))?;
            app.restart()
        }
    }
    Err("No valid signed installer available".into())
}
