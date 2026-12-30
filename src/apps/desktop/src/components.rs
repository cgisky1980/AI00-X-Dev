//! Signed, immutable Windows runtime bundles. Switch only at process startup.
use crate::{channels, dsh_manager};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
};

pub static ENGINE: OnceLock<PathBuf> = OnceLock::new();
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
type R<T> = Result<T, Box<dyn std::error::Error>>;

#[derive(Default, Serialize, Deserialize)]
struct State {
    active: Option<Version>,
    previous: Option<Version>,
    pending: Option<Version>,
    highest: Option<Version>,
    trial: bool,
}
fn root(kind: &str) -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(crate::runtime::get_app_root_dir)
        .join(ai00_x_core::APP_DATA_NAME)
        .join("components")
        .join(kind)
}
fn read(dir: &Path) -> R<State> {
    match fs::read(dir.join("state.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e.into()),
    }
}
fn save(dir: &Path, state: &State) -> R<()> {
    let mut f = tempfile::NamedTempFile::new_in(dir)?;
    f.write_all(&serde_json::to_vec(state)?)?;
    f.as_file().sync_all()?;
    f.persist(dir.join("state.json"))?;
    Ok(())
}
fn contract(kind: &str, m: &Value) -> R<Version> {
    let v = Version::parse(m["version"].as_str().ok_or("version")?)?;
    if !crate::channels::accepts(m)
        || !v.pre.is_empty()
        || !v.build.is_empty()
        || m["component"] != kind
        || m["protocol"] != 1
        || m["target"] != "windows-x86_64"
        || m["format"] != 1
        || !m["notes"].is_string()
        || !matches!(m["size"].as_u64(), Some(1..=1073741824))
        || m["sha256"]
            .as_str()
            .is_none_or(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("incompatible runtime manifest".into());
    }
    if kind == "engine"
        && m.get("guiFormat").is_some()
        && (m["guiFormat"] != "engine-v3-f16"
            || [("commit", 40), ("exeSha256", 64), ("guiModelSha256", 64)]
                .iter()
                .any(|(key, len)| {
                    m[*key].as_str().is_none_or(|s| {
                        s.len() != *len || !s.bytes().all(|b| b.is_ascii_hexdigit())
                    })
                }))
    {
        return Err("incompatible GUI engine manifest".into());
    }
    if kind == "dsh" {
        Version::parse(m["node"].as_str().ok_or("node")?)?;
        Version::parse(m["core"].as_str().ok_or("core")?)?;
    }
    Ok(v)
}
fn ready() {
    if let Err(e) = (|| -> R<()> {
        let dir = root("dsh");
        let mut s = read(&dir)?;
        if s.trial {
            s.trial = false;
            save(&dir, &s)?
        }
        Ok(())
    })() {
        log::error!("DSH commit: {e}")
    }
}
fn bundle(dir: &Path, m: &Value) -> R<dsh_manager::RuntimeBundle> {
    let mut patches = std::collections::HashMap::new();
    for name in [
        "orchestration-head.patch.yml",
        "hooks-row.yml.tmpl",
        "mcp-row.yml.tmpl",
        "capability-rows.yml.tmpl",
    ] {
        let content = fs::read_to_string(dir.join("patches").join(name))?;
        if content.trim().is_empty() {
            return Err("empty patch".into());
        }
        patches.insert(name.to_owned(), content);
    }
    for name in ["ai-bridge", "tools", "browser", "cua-driver-proxy"] {
        let pkg: Value = serde_json::from_slice(&fs::read(
            dir.join("plugins").join(name).join("package.json"),
        )?)?;
        if name != "cua-driver-proxy" && pkg["name"] != format!("@ai00-x/dsh-{name}") {
            return Err("plugin mismatch".into());
        }
    }
    let pkg: Value = serde_json::from_slice(&fs::read(
        dir.join("node_modules/@deepseek-ai/dsh/package.json"),
    )?)?;
    if pkg["version"] != m["core"]
        || !dir.join("dsh.cmd").is_file()
        || !dir.join("node.exe").is_file()
    {
        return Err("core mismatch".into());
    }
    Ok(dsh_manager::RuntimeBundle {
        root: dir.into(),
        node: m["node"].as_str().unwrap().into(),
        spec: format!("@deepseek-ai/dsh@{}", m["core"].as_str().unwrap()),
        patches,
        ready,
    })
}
fn select(kind: &str) -> R<()> {
    let base = root(kind);
    let s = activate(&base, kind)?;
    if let Err(err) = load(&base, kind, &s) {
        if kind != "engine" || s.previous.is_none() {
            return Err(err);
        }
        log::warn!("Engine validation failed, reverting to previous version: {err}");
        let mut fallback = s;
        fallback.active = fallback.previous.take();
        load(&base, kind, &fallback)?;
        save(&base, &fallback)?;
    }
    Ok(())
}
fn activate(base: &Path, kind: &str) -> R<State> {
    let mut s = read(base)?;
    if s.trial {
        s.active = s.previous.take();
        s.trial = false;
        save(base, &s)?;
        log::warn!("DSH trial failed, restoring previous runtime");
    }
    if let Some(next) = s.pending.take() {
        s.previous = s.active.replace(next);
        s.trial = kind == "dsh";
        save(base, &s)?;
    }
    Ok(s)
}
fn verify_engine(exe: &Path, m: &Value) -> R<()> {
    use sha2::{Digest, Sha256};
    if !exe.is_file() {
        return Err("engine missing".into());
    }
    if let Some(expected) = m.get("exeSha256") {
        let mut hash = Sha256::new();
        std::io::copy(&mut fs::File::open(exe)?, &mut hash)?;
        if format!("{:x}", hash.finalize()) != expected.as_str().ok_or("invalid engine digest")? {
            return Err("engine executable digest mismatch".into());
        }
    }
    Ok(())
}
fn load(base: &Path, kind: &str, s: &State) -> R<()> {
    let Some(v) = &s.active else { return Ok(()) };
    let dir = base.join(v.to_string());
    let bytes = fs::read(dir.join("signed.json"))?;
    jev_evolve::distribution::verify_manifest(
        &bytes,
        &fs::read_to_string(dir.join("signed.sig"))?,
    )?;
    let m: Value = serde_json::from_slice(&bytes)?;
    if &contract(kind, &m)? != v {
        return Err("version mismatch".into());
    }
    if kind == "engine" {
        let exe = dir.join("ai00-engine.exe");
        verify_engine(&exe, &m)?;
        let _ = ENGINE.set(exe);
    } else {
        let _ = dsh_manager::RUNTIME_BUNDLE.set(bundle(&dir, &m)?);
    }
    Ok(())
}
fn supported() -> bool {
    cfg!(all(windows, target_arch = "x86_64"))
}
fn overridden(kind: &str) -> bool {
    if kind == "engine" {
        std::env::var_os("AI00_ENGINE_EXE").is_some()
    } else {
        std::env::var_os("AI00X_DSH_PLUGINS_DIR").is_some()
            || std::env::var_os("AI00X_DSH_HOME").is_some()
    }
}
pub fn initialize() {
    if supported() {
        for kind in ["engine", "dsh"] {
            if !overridden(kind) {
                if let Err(e) = select(kind) {
                    log::error!("{kind} runtime fallback: {e}")
                }
            }
        }
    }
}
pub(crate) fn unpack(file: &Path, dir: &Path) -> R<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(file)?)?;
    // DSH 0.2.2-rc.5 with Node 24 and npm has 104,374 entries.
    if zip.len() > 150_000 {
        return Err("too many files".into());
    }
    let mut remaining = 3u64 << 30;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        if entry.is_symlink()
            || entry.name().contains([':', '\\'])
            || entry
                .name()
                .split('/')
                .any(|p| p != "." && p.ends_with([' ', '.']))
        {
            return Err("unsafe path".into());
        }
        let path = dir.join(entry.enclosed_name().ok_or("bad path")?);
        if entry.is_dir() {
            continue;
        }
        fs::create_dir_all(path.parent().ok_or("parent")?)?;
        let size = entry.size();
        remaining = remaining.checked_sub(size).ok_or("runtime too large")?;
        let mut out = fs::File::create_new(path)?;
        if std::io::copy(&mut std::io::Read::take(&mut entry, size + 1), &mut out)? != size {
            return Err("invalid size".into());
        }
    }
    Ok(())
}
async fn probe(kind: &str, dir: &Path, m: &Value) -> Result<(), String> {
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut cmd = if kind == "engine" {
        let exe = dir.join("ai00-engine.exe");
        verify_engine(&exe, m).map_err(|e| e.to_string())?;
        if m.get("guiFormat").is_some() {
            let mut gui = tokio::process::Command::new(&exe);
            #[cfg(windows)]
            gui.creation_flags(0x08000000);
            let out = tokio::time::timeout(
                std::time::Duration::from_secs(15),
                gui.args(["gui-parse", "--help"])
                    .current_dir(tmp.path())
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            .map_err(|_| "GUI probe timeout")?
            .map_err(|e| e.to_string())?;
            let help = String::from_utf8_lossy(&out.stdout);
            if !out.status.success()
                || !["--stream", "cuda", "vulkan", "ocr"]
                    .iter()
                    .all(|s| help.contains(s))
            {
                return Err("GUI engine self-test failed".into());
            }
        }
        let mut c = tokio::process::Command::new(exe);
        c.args(["hidden", "--help"]);
        c
    } else {
        bundle(dir, m).map_err(|e| e.to_string())?;
        let profile = tmp.path().join("profiles/ai00x");
        fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
        fs::write(
            profile.join("package.json"),
            dsh_manager::default_profile_manifest().to_string(),
        )
        .map_err(|e| e.to_string())?;
        let mut c = tokio::process::Command::new(dir.join("node.exe"));
        c.arg(dir.join("node_modules/@deepseek-ai/dsh/lib/bin.js"))
            .args(["--profile", "ai00x", "--dump-config"])
            .env("DSH_HOME", tmp.path());
        c
    };
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(45),
        cmd.current_dir(tmp.path()).kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| "probe timeout")?
    .map_err(|e| e.to_string())?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err("runtime self-test failed".into());
    }
    Ok(())
}
async fn runtime_update(kind: &str, app: &tauri::AppHandle) -> Result<bool, String> {
    if !supported() || overridden(kind) {
        return Ok(false);
    }
    let base = root(kind);
    let mut s = read(&base).map_err(|e| e.to_string())?;
    if s.pending.is_some() || s.trial {
        return Ok(false);
    }
    let idx = channels::index(kind).await?;
    let next = contract(kind, &idx.data).map_err(|e| e.to_string())?;
    if s.highest.as_ref().is_some_and(|v| v >= &next) {
        return Ok(false);
    }
    let size = idx.data["size"].as_u64().unwrap();
    stage(app, &format!("{kind} {next}"));
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let tmp = tempfile::tempdir_in(&base).map_err(|e| e.to_string())?;
    let zip = tmp.path().join("bundle.zip");
    let dir = tmp.path().join("payload");
    channels::download(
        &idx.origins,
        &format!("{kind}-{next}-windows-x86_64.zip"),
        size,
        idx.data["sha256"].as_str().unwrap(),
        &zip,
        |p| progress(app, kind, p),
    )
    .await?;
    stage(app, &format!("unpack:{kind}"));
    let dest = dir.clone();
    tokio::task::spawn_blocking(move || unpack(&zip, &dest).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    probe(kind, &dir, &idx.data).await?;
    fs::write(dir.join("signed.json"), idx.bytes).map_err(|e| e.to_string())?;
    fs::write(dir.join("signed.sig"), idx.signature).map_err(|e| e.to_string())?;
    fs::rename(dir, base.join(next.to_string())).map_err(|e| e.to_string())?;
    s.highest = Some(next.clone());
    s.pending = Some(next);
    save(&base, &s).map_err(|e| e.to_string())?;
    Ok(true)
}
fn stage(app: &tauri::AppHandle, label: &str) {
    use tauri::Emitter;
    let _ = app.emit_to("loader", "loader-update", label);
}
pub fn progress(app: &tauri::AppHandle, kind: &str, percent: u64) {
    use tauri::Emitter;
    let _ = app.emit_to("loader", "loader-transfer", (kind, percent));
}

#[tauri::command]
pub async fn loader_updates(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    use crate::api::update_api;
    if window.label() != "loader" {
        return Err("loader only".into());
    }
    static DONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let _lock = LOCK.lock().await;
    if DONE.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return Ok(false);
    }
    let (desktop, engine, dsh, jev) = tokio::join!(
        update_api::check_app_update(app.clone()),
        runtime_update("engine", &app),
        runtime_update("dsh", &app),
        crate::jev::update::jev_model_update(&app)
    );
    let mut failed = false;
    let mut restart = false;
    for result in [engine, dsh, jev.map(|_| false)] {
        match result {
            Ok(changed) => restart |= changed,
            Err(e)
                if e.ends_with("_NO_RELEASE")
                    || e.contains("已是当前版本")
                    || e.contains("override active") => {}
            Err(e) => {
                log::warn!("loader component: {e}");
                failed = true
            }
        }
    }
    match desktop {
        Ok(status) => {
            if let Some(info) = status {
                stage(&app, &format!("Ai00-X {}", info.version));
                if let Err(e) = update_api::install_app_update(app.clone(), info).await {
                    log::warn!("desktop update: {e}");
                    failed = true
                }
            }
        }
        Err(e) => {
            log::warn!("desktop check: {e}");
            failed = true
        }
    }
    if restart {
        stage(&app, "restart");
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        app.restart()
    }
    Ok(failed)
}

#[cfg(test)]
#[path = "../test/runtime_updates.rs"]
mod tests;
