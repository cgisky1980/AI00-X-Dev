//! Independent signed JEV channel. No desktop "latest" assets or user-selected URLs.
use crate::channels;
use jev_evolve::distribution::Plan;

pub async fn jev_model_update(app: &tauri::AppHandle) -> Result<serde_json::Value, String> {
    if std::env::var_os("AI00_X_JEV_MANIFEST").is_some()
        || std::env::var("AI00_X_JEV_MULTIDIM").as_deref() == Ok("0")
    {
        return Err("JEV model override active or disabled".into());
    }
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let root = crate::runtime::get_models_dir();
    let index = channels::index("jev").await?;
    let models = root.clone();
    let plan = tokio::task::spawn_blocking(move || {
        Plan::check(&models, &index.bytes, &index.signature).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let engine =
        crate::llama_server_manager::find_engine_exe().ok_or("Ai00-X Engine not installed")?;
    for (name, size) in &plan.files {
        let key = if plan.index["heads"]["file"] == *name {
            "heads"
        } else {
            "backbone"
        };
        channels::download(
            &index.origins,
            name,
            *size,
            plan.index[key]["sha256"].as_str().ok_or("hash")?,
            &temp.path().join(name),
            |p| crate::components::progress(app, "JEV", p),
        )
        .await?;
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
