#![windows_subsystem = "windows"]

use serde_json::Value;
use std::{path::Path, process::Command};

#[tauri::command]
async fn publisher(request: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let mut cmd = Command::new("node");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let output = cmd
            .current_dir(root)
            .arg("tools/publisher/run.mjs")
            .arg(request.to_string())
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![publisher])
        .run(tauri::generate_context!())
        .expect("无法启动 Ai00-X Publisher");
}
