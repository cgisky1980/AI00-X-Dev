//! JEV L2 distribution. Only the active manifest changes visibility of new heads.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{self, Read, Write};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const GGUF: &str = "3403ad3b24569ee4359be885020101d13e94ce41b6c1d002f98ff2248cc628ba";
const MODEL: &str = "router-0.1B.gguf";
pub const BACKBONE: &str = "official/backbone/1.0.0/router-0.1B.gguf";
const BACKBONE_ZIP: &str = "jev-backbone-1.0.0.zip";
const MODEL_SIZE: u64 = 383649440;
const MAX_HEAD: u64 = 2 * 1024 * 1024;

fn hash(path: &Path) -> R<String> {
    let mut h = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut h)?;
    Ok(format!("{:x}", h.finalize()))
}

fn version(text: &str) -> R<semver::Version> {
    let v = semver::Version::parse(text)?;
    if !v.pre.is_empty() || !v.build.is_empty() || text.len() > 32 {
        return Err("expected a stable JEV version".into());
    }
    Ok(v)
}

fn write_zip(dir: &Path, name: &str, entries: &[(String, PathBuf)]) -> R<Value> {
    let path = dir.join(name);
    let mut zip = ZipWriter::new(fs::File::create_new(&path)?);
    for (file, source) in entries {
        zip.start_file(
            file,
            SimpleFileOptions::default().compression_method(if file == MODEL {
                zip::CompressionMethod::Stored
            } else {
                zip::CompressionMethod::Deflated
            }),
        )?;
        io::copy(&mut fs::File::open(source)?, &mut zip)?;
    }
    zip.finish()?.sync_all()?;
    Ok(json!({"file":name,"size":path.metadata()?.len(),"sha256":hash(&path)?}))
}

pub fn pack(models: &Path, output: &Path, release: &str) -> R<Value> {
    version(release)?;
    verify_active_release(models)?;
    let jev = models.join("jev");
    let m: Value = serde_json::from_slice(&fs::read(jev.join("manifest.json"))?)?;
    let source = usable_manifest_version(&jev, &m).ok_or("invalid source release")?;
    let model = if jev.join(BACKBONE).is_file() {
        jev.join(BACKBONE)
    } else {
        models.join("rwkv").join(MODEL)
    };
    if hash(&model)? != GGUF {
        return Err("unexpected GGUF backbone".into());
    }
    let heads: Vec<_> = m["files"]
        .as_object()
        .ok_or("missing heads")?
        .keys()
        .map(|name| (name.clone(), jev.join("releases").join(&source).join(name)))
        .collect();
    if heads.len() != 10 {
        return Err("expected all ten JEV heads".into());
    }
    fs::create_dir_all(output)?;
    let tmp = tempfile::tempdir_in(output)?;
    let backbone = write_zip(tmp.path(), BACKBONE_ZIP, &[(MODEL.into(), model)])?;
    let collection = write_zip(tmp.path(), &format!("jev-heads-{release}.zip"), &heads)?;
    for (name, path) in &heads {
        if m["files"][name] != hash(path)? {
            return Err("source changed while packing".into());
        }
    }
    let index = json!({
        "format":1,"component":"jev","level":2,"version":release,
        "backbone":backbone,"backbone_version":"1.0.0","gguf_sha256":GGUF,
        "heads":collection,"head_format":"linear","hidden_dim":HEAD_DIM,
        "model_sha256":MODEL_SHA,"vocab_sha256":VOCAB_SHA,"feature_version":FEATURE_VERSION,
        "files":m["files"],"source_version":source
    });
    fs::write(
        tmp.path().join("jev-manifest.json"),
        serde_json::to_vec_pretty(&index)?,
    )?;
    let dest = output.join(release);
    if dest.exists() {
        return Err("JEV package already exists".into());
    }
    fs::rename(tmp.path(), dest)?;
    Ok(index)
}

fn installed_model(models: &Path) -> Option<PathBuf> {
    [
        models.join("jev").join(BACKBONE),
        models.join("rwkv").join(MODEL),
    ]
    .into_iter()
    .find(|p| p.is_file() && hash(p).is_ok_and(|s| s == GGUF))
}

pub struct Plan {
    pub index: Value,
    baseline: Option<Vec<u8>>,
    pub id: String,
    pub files: Vec<(String, u64)>,
}

pub fn verify_manifest(bytes: &[u8], signature: &str) -> R<()> {
    let config: Value =
        serde_json::from_str(include_str!("../../../apps/desktop/tauri.conf.json"))?;
    let key = config["plugins"]["updater"]["pubkey"]
        .as_str()
        .ok_or("missing public key")?;
    let public = minisign_verify::PublicKey::decode(&String::from_utf8(STANDARD.decode(key)?)?)?;
    let sig = minisign_verify::Signature::decode(&String::from_utf8(
        STANDARD.decode(signature.trim())?,
    )?)?;
    public.verify(bytes, &sig, false)?;
    Ok(())
}

impl Plan {
    pub fn check(models: &Path, bytes: &[u8], signature: &str) -> R<Self> {
        verify_manifest(bytes, signature)?;
        let index: Value = serde_json::from_slice(bytes)?;
        let release = index["version"].as_str().ok_or("version missing")?;
        let next = version(release)?;
        if index["format"] != 1
            || index["component"] != "jev"
            || index["level"] != 2
            || index["gguf_sha256"] != GGUF
            || index["model_sha256"] != MODEL_SHA
            || index["vocab_sha256"] != VOCAB_SHA
            || index["feature_version"] != FEATURE_VERSION
            || index["backbone_version"] != "1.0.0"
            || index["head_format"] != "linear"
            || index["hidden_dim"] != HEAD_DIM
            || index["backbone"]["file"] != BACKBONE_ZIP
            || index["heads"]["file"] != format!("jev-heads-{release}.zip")
        {
            return Err("incompatible JEV runtime contract".into());
        }
        let heads = index["files"].as_object().ok_or("missing heads")?;
        if heads.len() != 10 || heads.keys().any(|n| head_labels_for(n).is_none()) {
            return Err("incomplete JEV head set".into());
        }
        let active = models.join("jev/manifest.json");
        let baseline = if active.try_exists()? {
            Some(fs::read(&active)?)
        } else {
            None
        };
        if let Some(old) = &baseline {
            let m: Value = serde_json::from_slice(old)?;
            if let Some(previous) = m["distribution"]["version"].as_str() {
                if version(previous)? >= next {
                    return Err("JEV 已是当前版本或更新版本".into());
                }
            }
        }
        let mut files = vec![];
        let cached = installed_model(models).is_some();
        for key in ["backbone", "heads"] {
            let size = index[key]["size"].as_u64().ok_or("missing size")?;
            if size == 0
                || size
                    > if key == "heads" {
                        MAX_HEAD * 10
                    } else {
                        MODEL_SIZE + 4096
                    }
            {
                return Err("invalid package size".into());
            }
            if key != "backbone" || !cached {
                files.push((
                    index[key]["file"]
                        .as_str()
                        .ok_or("missing filename")?
                        .into(),
                    size,
                ));
            }
        }
        let id = sha256_str(&format!(
            "{}:{}:{cached}",
            sha256_bytes(bytes),
            sha256_bytes(baseline.as_deref().unwrap_or_default())
        ));
        Ok(Self {
            index,
            baseline,
            id,
            files,
        })
    }

    pub fn summary(&self) -> Value {
        json!({"id":self.id,"version":self.index["version"],"bytes":self.files.iter().map(|f|f.1).sum::<u64>(),
            "backbone":self.files.len()==2,"snapshot":self.baseline.is_some()})
    }

    pub fn install(&self, models: &Path, downloads: &Path, engine: &Path) -> R<String> {
        self.activate(models, downloads, engine, |_| Ok(()))
    }

    pub fn activate(
        &self,
        models: &Path,
        downloads: &Path,
        engine: &Path,
        reload: impl Fn(&str) -> Result<(), String>,
    ) -> R<String> {
        let jev = models.join("jev");
        let locks = jev.join("candidates/cua-evolve");
        fs::create_dir_all(&locks)?;
        let _lock = acquire_evolve_lock(&locks)?.ok_or("JEV evolution busy")?;
        let tmp = tempfile::tempdir_in(&jev)?;
        let idx = &self.index;
        let active = jev.join("manifest.json");
        let release = idx["version"].as_str().ok_or("missing version")?;
        let name = format!("official-{release}-r0");
        let stage = tmp.path().join("heads");
        fs::create_dir(&stage)?;
        let model = jev.join(BACKBONE);
        let mut ready = installed_model(models);
        if ready.is_none() {
            let mut archive = open_zip(downloads, &idx["backbone"], 1)?;
            let path = tmp.path().join(MODEL);
            extract(&mut archive, MODEL, &path, MODEL_SIZE, GGUF)?;
            ready = Some(path);
        }
        let source = ready.ok_or("no model")?;
        let heads = idx["files"].as_object().ok_or("missing files")?;
        let mut archive = open_zip(downloads, &idx["heads"], heads.len())?;
        for (file, digest) in heads {
            let path = stage.join(file);
            extract(
                &mut archive,
                file,
                &path,
                MAX_HEAD,
                digest.as_str().ok_or("invalid hash")?,
            )?;
            validate_head_bytes(
                file,
                &fs::read(path)?,
                head_labels_for(file).ok_or("unknown head")?,
            )?;
        }
        smoke(engine, &source, tmp.path(), heads, &stage)?;
        let manifest = json!({"model_version":name,"enabled":true,"locale":"zh","feature_version":FEATURE_VERSION,
            "model_sha256":MODEL_SHA,"vocab_sha256":VOCAB_SHA,"files":heads,
            "distribution":{"origin":"official","version":release,"backbone":"1.0.0","gguf_sha256":GGUF,"heads":heads}});
        let bytes = serde_json::to_vec_pretty(&manifest)?;
        fs::write(stage.join("manifest.json"), &bytes)?;
        if active.try_exists()? != self.baseline.is_some()
            || (active.exists() && Some(fs::read(&active)?) != self.baseline)
        {
            return Err("JEV active version changed, check again".into());
        }
        if let Some(old) = &self.baseline {
            fs::write(
                jev.join(format!("previous-{}.json", sha256_bytes(old))),
                old,
            )?;
        }
        if model != source {
            fs::create_dir_all(model.parent().ok_or("backbone path")?)?;
            let temp = tmp.path().join("verified.gguf");
            if source.starts_with(tmp.path()) {
                fs::rename(source, &temp)?;
            } else {
                fs::copy(source, &temp)?;
            }
            if hash(&temp)? != GGUF {
                return Err("model changed".into());
            }
            fs::rename(temp, &model)?;
        }
        let dest = jev.join("releases").join(&name);
        fs::create_dir_all(jev.join("releases"))?;
        if !dest.exists() {
            fs::rename(stage, &dest)?;
        }
        if usable_manifest_version(&jev, &manifest).is_none()
            || fs::read(dest.join("manifest.json"))? != bytes
        {
            return Err("conflicting or invalid installed version".into());
        }
        let mut next = tempfile::NamedTempFile::new_in(&jev)?;
        next.write_all(&bytes)?;
        next.as_file().sync_all()?;
        next.persist(&active)?;
        if let Err(error) = reload(&name) {
            if let Some(old) = &self.baseline {
                let mut restore = tempfile::NamedTempFile::new_in(&jev)?;
                restore.write_all(old)?;
                restore.as_file().sync_all()?;
                restore.persist(&active)?;
            } else {
                fs::remove_file(&active)?;
            }
            return Err(error.into());
        }
        Ok(name)
    }
}

fn open_zip(dir: &Path, meta: &Value, count: usize) -> R<ZipArchive<fs::File>> {
    let path = dir.join(meta["file"].as_str().ok_or("missing file")?);
    if meta["size"] != path.metadata()?.len() || meta["sha256"] != hash(&path)? {
        return Err("JEV package digest mismatch".into());
    }
    let zip = ZipArchive::new(fs::File::open(path)?)?;
    if zip.len() != count {
        return Err("unexpected archive entries".into());
    }
    Ok(zip)
}

fn extract(
    zip: &mut ZipArchive<fs::File>,
    file: &str,
    path: &Path,
    max: u64,
    digest: &str,
) -> R<()> {
    let entry = zip.by_name(file)?;
    if entry.size() > max {
        return Err("oversized JEV entry".into());
    }
    let mut out = fs::File::create_new(path)?;
    if io::copy(&mut entry.take(max + 1), &mut out)? > max || hash(path)? != digest {
        return Err(format!("invalid JEV file: {file}").into());
    }
    Ok(())
}

fn smoke(
    engine: &Path,
    model: &Path,
    tmp: &Path,
    heads: &Map<String, Value>,
    stage: &Path,
) -> R<()> {
    let input = tmp.join("probe.jsonl");
    let output = tmp.join("features.jsonl");
    let mut probe = Map::new();
    for file in heads.keys() {
        probe.insert(
            file.clone(),
            serde_json::from_slice(&fs::read(stage.join(file))?)?,
        );
    }
    fs::write(
        &input,
        serde_json::to_vec(&json!({"text":"你好","jev_probe_heads":probe}))?,
    )?;
    let mut cmd = Command::new(engine);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .arg("features")
        .env("DATA", input)
        .env("OUT", &output)
        .env("MODEL_PATH", model)
        .env("MAX_TOKENS", "32")
        .spawn()?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err("JEV feature self-test failed".into());
            }
            break;
        }
        if start.elapsed().as_secs() > 90 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("JEV feature self-test timeout".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let value: Value = serde_json::from_slice(&fs::read(output)?)?;
    if value["jev_protocol"] != 1 {
        return Err("Ai00-X Engine requires JEV protocol 1".into());
    }
    for file in heads.keys() {
        let scores = &value["scores"][file]["probabilities"];
        let mut sum = 0.0;
        for label in head_labels_for(file).ok_or("unknown head")? {
            let p = scores[*label].as_f64().ok_or("missing JEV prediction")?;
            if !(0.0..=1.0).contains(&p) {
                return Err("invalid JEV probability".into());
            }
            sum += p;
        }
        if (sum - 1.0).abs() > 1e-5 {
            return Err("invalid JEV scores".into());
        }
    }
    Ok(())
}
