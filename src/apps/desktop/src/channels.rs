use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tokio::io::AsyncWriteExt;

pub const BETA: bool = option_env!("AI00_BETA").is_some();
pub const REPOSITORY: &str = if BETA {
    "cgisky1980/AI00-X-Dev"
} else {
    "cgisky1980/AI00-X"
};
pub const RELEASE_BASE: &str = if BETA {
    "https://github.com/cgisky1980/AI00-X-Dev/releases/download/desktop-beta"
} else {
    "https://github.com/cgisky1980/AI00-X/releases/latest/download"
};
pub const MIRRORS: [&str; 2] = if BETA {
    [
        "https://modelscope.cn/models/cgisky/Ai00-X/resolve/master/resources/beta",
        "https://huggingface.co/cgisky/ai00-x/resolve/main/resources/beta",
    ]
} else {
    [
        "https://modelscope.cn/models/cgisky/Ai00-X/resolve/master/resources",
        "https://huggingface.co/cgisky/ai00-x/resolve/main/resources",
    ]
};

pub fn accepts(meta: &Value) -> bool {
    match meta.get("channel") {
        None => !BETA,
        Some(c) => c == if BETA { "beta" } else { "stable" },
    }
}
fn sources(channel: &str) -> Vec<String> {
    vec![
        format!("https://github.com/{REPOSITORY}/releases/download/{channel}"),
        format!("{}/{channel}", MIRRORS[0]),
        format!("{}/{channel}", MIRRORS[1]),
    ]
}

/// 下载与清单请求统一 User-Agent。魔搭 LFS CDN 会拒绝没有 User-Agent 的请求（HTTP 403）。
pub const USER_AGENT: &str = "Ai00-X-Desktop";

pub fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .https_only(true)
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(25))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|e| e.to_string())
}
pub async fn small(c: &reqwest::Client, url: String, limit: usize) -> Result<Vec<u8>, String> {
    let mut r = c
        .get(url)
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .map_err(|_| "network")?
        .error_for_status()
        .map_err(|e| {
            if e.status() == Some(reqwest::StatusCode::NOT_FOUND) {
                "404"
            } else {
                "http"
            }
        })?;
    let mut b = vec![];
    while let Some(chunk) = r.chunk().await.map_err(|_| "read")? {
        if b.len() + chunk.len() > limit {
            return Err("manifest size".into());
        }
        b.extend_from_slice(&chunk)
    }
    Ok(b)
}
pub struct Index {
    pub bytes: Vec<u8>,
    pub signature: String,
    pub data: Value,
    pub origins: Vec<String>,
}
pub async fn index(component: &str) -> Result<Index, String> {
    let c = client()?;
    let mut jobs = tokio::task::JoinSet::new();
    let channel = if BETA { "beta" } else { "stable" };
    let origins = sources(&format!("{component}-{channel}"));
    for base in origins.clone() {
        let url = format!("{base}/{component}-manifest.json");
        let c = c.clone();
        jobs.spawn(async move {
            let (bytes, sig) = tokio::try_join!(
                small(&c, url.clone(), 65536),
                small(&c, format!("{url}.sig"), 4096)
            )?;
            let signature = String::from_utf8(sig).map_err(|_| "encoding")?;
            jev_evolve::distribution::verify_manifest(&bytes, &signature)
                .map_err(|_| "signature")?;
            let data: Value = serde_json::from_slice(&bytes).map_err(|_| "json")?;
            let version = semver::Version::parse(data["version"].as_str().ok_or("version")?)
                .map_err(|_| "version")?;
            Ok::<_, String>((version, base, bytes, signature, data))
        });
    }
    let mut valid = vec![];
    let mut missing = 0;
    while let Some(job) = jobs.join_next().await {
        match job {
            Ok(Ok(v)) if v.4["component"] == component && accepts(&v.4) => valid.push(v),
            Ok(Err(e)) if e == "404" => missing += 1,
            _ => {}
        }
    }
    valid.sort_by(|a, b| a.0.cmp(&b.0));
    let Some((version, base, bytes, signature, data)) = valid.pop() else {
        if missing == origins.len() {
            return Err(format!("{}_NO_RELEASE", component.to_uppercase()));
        }
        return Err("No reachable source with a valid signed manifest".into());
    };
    if valid.iter().any(|v| v.0 == version && v.2 != bytes) {
        return Err("Conflicting signed manifests".into());
    }
    let mut ordered = vec![base.clone()];
    ordered.extend(origins.into_iter().filter(|s| s != &base));
    Ok(Index {
        bytes,
        signature,
        data,
        origins: ordered,
    })
}
pub async fn download(
    origins: &[String],
    name: &str,
    size: u64,
    sha: &str,
    dest: &Path,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let urls = origins
        .iter()
        .map(|base| format!("{base}/{name}"))
        .collect::<Vec<_>>();
    download_urls(&urls, name, size, sha, dest, progress).await
}

pub async fn download_urls(
    urls: &[String],
    name: &str,
    size: u64,
    sha: &str,
    dest: &Path,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let c = client()?;
    for url in urls {
        let attempt = async {
            let mut r = c.get(url).send().await.ok()?.error_for_status().ok()?;
            let mut f = tokio::fs::File::create(dest).await.ok()?;
            let mut h = Sha256::new();
            let mut n = 0;
            let mut last = 0;
            while let Some(chunk) = r.chunk().await.ok()? {
                n += chunk.len() as u64;
                if n > size {
                    return None;
                }
                f.write_all(&chunk).await.ok()?;
                h.update(chunk);
                let percent = n.saturating_mul(100) / size.max(1);
                if percent != last {
                    progress(percent.min(99));
                    last = percent;
                }
            }
            f.flush().await.ok()?;
            (n == size && format!("{:x}", h.finalize()) == sha).then_some(())
        }
        .await;
        if attempt.is_some() {
            progress(100);
            return Ok(());
        }
    }
    Err(format!("All downloads failed validation: {name}"))
}

#[cfg(test)]
mod channel_tests {
    use super::*;
    #[test]
    fn reject_cross_channel_and_unknown_manifests() {
        for (marker, allowed) in [("stable", !BETA), ("beta", BETA), ("nightly", false)] {
            assert_eq!(accepts(&serde_json::json!({"channel":marker})), allowed);
        }
        assert_eq!(accepts(&serde_json::json!({})), !BETA);
        assert_eq!(REPOSITORY.ends_with("-Dev"), BETA);
        assert!(RELEASE_BASE.starts_with(&format!("https://github.com/{REPOSITORY}/")));
        assert!(sources("engine")[0].starts_with(&format!("https://github.com/{REPOSITORY}/")));
        assert_eq!(RELEASE_BASE.contains("desktop-beta"), BETA);
        assert!(MIRRORS.iter().all(|base| base.ends_with("/beta") == BETA));
    }
}
