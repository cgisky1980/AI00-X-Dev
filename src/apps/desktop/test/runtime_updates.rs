use super::*;

#[test]
fn desktop_needs_readable_entry_before_silent_start() {
    use crate::resource_manager::valid_desktop_zip;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("main.zip");
    assert!(!valid_desktop_zip(&path));
    fs::write(&path, b"broken").unwrap();
    assert!(!valid_desktop_zip(&path));
    for (entry, content, expected) in [
        ("other.html", "ok", false),
        ("index.html", "", false),
        ("index.html", "ok", true),
    ] {
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        zip.start_file(entry, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(content.as_bytes()).unwrap();
        drop(zip.finish().unwrap());
        assert_eq!(valid_desktop_zip(&path), expected);
    }
}
use serde_json::json;
use sha2::{Digest, Sha256};
#[test]
fn failed_trial_restores_last_good_and_keeps_high_water_mark() {
    let tmp = tempfile::tempdir().unwrap();
    let old = Version::new(1, 0, 0);
    let new = Version::new(2, 0, 0);
    let s = State {
        active: Some(old.clone()),
        pending: Some(new.clone()),
        highest: Some(new.clone()),
        ..Default::default()
    };
    save(tmp.path(), &s).unwrap();
    let trial = activate(tmp.path(), "dsh").unwrap();
    assert!(trial.trial);
    assert_eq!(trial.active, Some(new.clone()));
    let recovered = activate(tmp.path(), "dsh").unwrap();
    assert_eq!(recovered.active, Some(old));
    assert_eq!(recovered.highest, Some(new));
    assert!(!recovered.trial);
}
#[test]
fn rejects_wrong_component_target_protocol_and_version() {
    let channel = if crate::channels::BETA {
        "beta"
    } else {
        "stable"
    };
    let m = json!({"channel":channel,"component":"engine","target":"windows-x86_64","protocol":1,"version":"1.2.3","size":15,"format":1,"sha256":"a".repeat(64),"notes":"test"});
    assert!(contract("engine", &m).is_ok());
    assert!(contract("dsh", &m).is_err());
    for (k, v) in [
        ("target", json!("linux")),
        ("protocol", json!(2)),
        ("version", json!("1.0.0-beta")),
        ("size", json!(0)),
        ("sha256", json!("bad")),
    ] {
        let mut invalid = m.clone();
        invalid[k] = v;
        assert!(contract("engine", &invalid).is_err());
    }
}
#[test]
fn gui_engine_requires_compatible_metadata_and_unchanged_executable() {
    let tmp = tempfile::tempdir().unwrap();
    let exe = tmp.path().join("ai00-engine.exe");
    fs::write(&exe, b"original").unwrap();
    let mut m = json!({"component":"engine","target":"windows-x86_64","protocol":1,
        "channel": if crate::channels::BETA { "beta" } else { "stable" },
        "version":"1.1.0","size":100,"format":1,"notes":"GUI","sha256":"a".repeat(64),
        "guiFormat":"engine-v3-f16","commit":"b".repeat(40),"guiModelSha256":"c".repeat(64),
        "exeSha256":format!("{:x}",Sha256::digest(b"original"))});
    assert!(contract("engine", &m).is_ok());
    assert!(verify_engine(&exe, &m).is_ok());
    fs::write(&exe, b"tampered").unwrap();
    assert!(verify_engine(&exe, &m).is_err());
    m["guiFormat"] = json!("unknown");
    assert!(contract("engine", &m).is_err());
}
#[test]
fn atomic_state_and_corrupt_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = read(dir.path()).unwrap();
    s.pending = Some(Version::new(1, 0, 0));
    save(dir.path(), &s).unwrap();
    s.active = s.pending.take();
    s.trial = true;
    save(dir.path(), &s).unwrap();
    assert!(read(dir.path()).unwrap().trial);
    fs::write(dir.path().join("state.json"), "bad").unwrap();
    assert!(read(dir.path()).is_err());
}
#[test]
fn zip_rejects_escape() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("bundle.zip");
    let mut z = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    z.start_file("../escape", zip::write::SimpleFileOptions::default())
        .unwrap();
    z.finish().unwrap();
    assert!(unpack(&path, &tmp.path().join("out")).is_err());
    assert!(!tmp.path().join("escape").exists());
}
#[tokio::test]
async fn local_candidates() {
    let Some(base) = std::env::var_os("AI00_TEST_RUNTIME_PACKS") else {
        return;
    };
    for kind in ["engine", "dsh"] {
        let root = if kind == "dsh" {
            std::env::var_os("AI00_TEST_DSH_PACKS").unwrap_or_else(|| base.clone())
        } else {
            base.clone()
        };
        let channel = if crate::channels::BETA {
            "beta"
        } else {
            "stable"
        };
        let dir = PathBuf::from(root).join(format!("{kind}-{channel}"));
        let bytes = fs::read(dir.join(format!("{kind}-manifest.json"))).unwrap();
        let sig = fs::read_to_string(dir.join(format!("{kind}-manifest.json.sig"))).unwrap();
        jev_evolve::distribution::verify_manifest(&bytes, &sig).unwrap();
        assert!(jev_evolve::distribution::verify_manifest(b"tamper", &sig).is_err());
        let m: Value = serde_json::from_slice(&bytes).unwrap();
        let v = contract(kind, &m).unwrap();
        let zip = dir.join(format!("{kind}-{v}-windows-x86_64.zip"));
        assert_eq!(m["size"], zip.metadata().unwrap().len());
        assert_eq!(
            m["sha256"],
            format!("{:x}", Sha256::digest(fs::read(&zip).unwrap()))
        );
        let tmp = tempfile::tempdir().unwrap();
        unpack(&zip, tmp.path()).unwrap();
        probe(kind, tmp.path(), &m).await.unwrap();
    }
}
