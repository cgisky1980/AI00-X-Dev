//! Independent signed JEV channel. No desktop "latest" assets or user-selected URLs.
use jev_evolve::distribution::Plan;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

const BASE: &str = "https://github.com/cgisky1980/AI00-X/releases/download/jev-stable";

async fn fetch(
    client: &reqwest::Client,
    name: &str,
    limit: u64,
    dest: &std::path::Path,
) -> Result<(), String> {
    let mut response = client
        .get(format!("{BASE}/{name}"))
        .send()
        .await
        .map_err(|e| format!("JEV {name}: {}", e.without_url()))?;
    if name == "jev-manifest.json" && response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("JEV_NO_RELEASE".into());
    }
    response
        .error_for_status_ref()
        .map_err(|e| format!("JEV {name}: {}", e.without_url()))?;
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| e.to_string())?;
    let mut total = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        total += chunk.len() as u64;
        if total > limit {
            return Err("JEV download exceeds size limit".into());
        }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn jev_model_update(plan_id: Option<String>) -> Result<serde_json::Value, String> {
    if std::env::var_os("AI00_X_JEV_MANIFEST").is_some()
        || std::env::var("AI00_X_JEV_MULTIDIM").as_deref() == Ok("0")
    {
        return Err("JEV model override active or disabled".into());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(900))
        .build()
        .map_err(|e| e.to_string())?;
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let root = crate::runtime::get_models_dir();
    let mf = temp.path().join("jev-manifest.json");
    let sig = temp.path().join("jev-manifest.json.sig");
    fetch(&client, "jev-manifest.json", 65536, &mf).await?;
    fetch(&client, "jev-manifest.json.sig", 4096, &sig).await?;
    let models = root.clone();
    let plan = tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(mf).map_err(|e| e.to_string())?;
        let signature = std::fs::read_to_string(sig).map_err(|e| e.to_string())?;
        Plan::check(&models, &bytes, &signature).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(expected) = plan_id else {
        return Ok(plan.summary());
    };
    if expected != plan.id {
        return Err("JEV plan changed, check again".into());
    }
    let engine =
        crate::llama_server_manager::find_engine_exe().ok_or("Ai00-X Engine not installed")?;
    for (name, size) in &plan.files {
        fetch(&client, name, *size, &temp.path().join(name)).await?;
    }
    tokio::task::spawn_blocking(move || {
        if let Err(error) = plan.activate(&root, temp.path(), &engine, |name| {
            let (version, errors) = super::reload_release();
            if version.as_deref() != Some(name) || !errors.is_empty() {
                return Err(format!("JEV reload failed: {errors:?}"));
            }
            Ok(())
        }) {
            super::reload_release();
            return Err(error.to_string());
        }
        Ok(plan.summary())
    })
    .await
    .map_err(|e| e.to_string())?
}
