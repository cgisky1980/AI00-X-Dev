# /// script
# requires-python = ">=3.10"
# dependencies = ["huggingface_hub>=0.34"]
# ///
"""Sync local model files to ModelScope + HuggingFace and regenerate manifest.json.

Single source of truth is a local models directory (layout matches the remote
repos: asr/..., tts/..., rwkv/..., embedding/...). The script:

1. Regenerates manifest.json (size + sha256 per file; semantic model keys and
   cached hashes are reused for non-JEV files when the path+size match).
2. Pushes new/changed files to ModelScope via git+LFS (credentials are read
   from ~/.modelscope/credentials).
3. Pushes new/changed files to HuggingFace via huggingface_hub (skipped with
   a warning when the local token lacks write permission).

Usage:
  uv run scripts/sync-models.py --local-dir <models-dir> [--resources-dir dist]
      [--skip-ms] [--skip-hf] [--dry-run] [--publish-jev-release VERSION]

Ordinary sync includes only the four legacy JEV files and retains any release
already deployed on each host. To publish a new release, install it locally
with jev/pack_release.py, then specify its exact version using Python 3.11+.
Candidate directories and older release packages are never upload sources.

With --resources-dir the installer resources (main/underlay/sounds/
runtime-*.zip produced by desktop-tauri-build.mjs **plus**
resources-manifest-<os>-<arch>.json) are uploaded to the repos under
`resources/`. They share the upload channel but are NOT registered in the
model manifest.json — the resources manifest is the consumer-side contract.
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

HF_REPO = "cgisky/ai00-x"
MS_REPO = "cgisky/Ai00-X"
MS_API_FILES = (
    f"https://modelscope.cn/api/v1/models/{MS_REPO}/repo/files"
    "?Revision=master&Recursive=true"
)
MANIFEST_HOSTS = {
    "ms": {
        "name": "ModelScope",
        "base": f"https://modelscope.cn/models/{MS_REPO}/resolve/master",
    },
    "hf": {"name": "HuggingFace", "base": f"https://huggingface.co/{HF_REPO}/resolve/main"},
}
# Files larger than this must go through git LFS on the ModelScope repo.
LFS_THRESHOLD = 50 * 1024 * 1024

# Components/files that are uploaded to the repos but NOT registered in
# manifest.json. They are optional large downloads managed by their own
# on-demand downloaders:
# Keep legacy music generation and alignment files out of new manifests.
MANIFEST_EXCLUDE_COMPONENTS = {"acestep", "resources"}
MANIFEST_EXCLUDE_FILES = {"asr/qwen3-forced-aligner-0.6b-q8_0.gguf"}

# Qwen3-TTS 为可选引擎（默认引擎是 mili-tts）：这些路径始终标记 required=false，
# 客户端启动时不自动下载，只在设置里选择 Qwen3-TTS 时按需下载。
OPTIONAL_TTS_PREFIXES = ("tts/gguf_", "tts/tokenizer/", "tts/mtmd/", "tts/preset_speakers/")
# Qwen3-ASR 为旧版可选 ASR（默认引擎是 TinyASR）：旧 GGUF 保留兼容，启动不自动下载。
OPTIONAL_ASR_PREFIXES = ("asr/Qwen3-ASR-", "asr/mmproj-Qwen3-ASR-")
# TinyASR 默认语言包（中文 + 英文覆盖西/意/葡）+ Silero VAD / tinylid / tinypar；
# 其余 asr/*.tzf(.gz) 语言包（日韩粤等）标记 required=false，按需下载。
TINYASR_DEFAULT = {
    "asr/zh.tzf.gz",
    "asr/en-es-it-pt.tzf.gz",
    "asr/silero_vad.onnx.gz",
    "asr/tinylid.bin.gz",
    "asr/tinypar.tpar.gz",
}

# Installer resource zips uploaded under resources/ (see --resources-dir).
RESOURCE_FILES = {"main.zip", "office.zip", "underlay.zip", "sounds.zip"}

# JEV is a mixed directory.  It contains generated training material,
# evaluation traces and candidate packages beside the four files used by the
# installed M0 dispatcher.  Keep the ordinary model sync deliberately small.
JEV_DEFAULT_FILES = {
    "jev/emotion-head.json",
    "jev/island-intent-head.json",
    "jev/island-route-head.json",
    "jev/island-workbench-head.json",
}
JEV_RELEASE_HEADS = {
    "island-semantic-head.json",
    "island-fallback-semantic-head.json",
    "island-workbench-head.json",
    "island-lookup-head.json",
    "island-continuation-head.json",
    "island-completeness-head.json",
}
JEV_VERSION_RE = r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}"
JEV_MANIFEST = "jev/manifest.json"
GUI_MODEL = "gui/ai00-gui-v3-f16.gguf"
JEV_COMPANIONS = {"rwkv/rwkv-3B-int8.st", "rwkv/vocab.json", "rwkv/states/chat.safetensors"}


def log(msg: str) -> None:
    print(f"[sync-models] {msg}", flush=True)


def run(cmd: list[str], cwd: Path | None = None, env: dict | None = None) -> subprocess.CompletedProcess:
    proc = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"command failed: {' '.join(cmd[:3])} ...\nstderr: {proc.stderr[-2000:]}"
        )
    return proc


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(4 * 1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_local_files(local_dir: Path) -> dict[str, int]:
    """Map repo-relative path -> size for model files (manifest.json excluded).

    Hidden dirs (.cache, .git, ...) are skipped — e.g. huggingface_hub leaves
    a `.cache/` inside snapshot-style model dirs.
    """
    files: dict[str, int] = {}
    local_dir = local_dir.resolve()
    if any(p.casefold() == "jev" for p in local_dir.parts):
        raise ValueError("pass the models root, not a JEV package or candidate directory")
    for root, dirs, names in os.walk(local_dir):
        # Never descend into JEV. Only fixed paths below may enter the upload.
        dirs[:] = sorted(d for d in dirs if not d.startswith(".")
                         and not (Path(root) == local_dir and d.casefold() == "jev"))
        for name in sorted(names):
            p = Path(root) / name
            if name.startswith(".") or name == "manifest.json" or not p.is_file():
                continue
            rel = p.relative_to(local_dir).as_posix()
            if rel.startswith("gui/") and rel != GUI_MODEL:
                continue
            if p.resolve().is_relative_to(local_dir / "jev"):
                raise ValueError(f"unexpected link into JEV: {p}")
            files[p.relative_to(local_dir).as_posix()] = p.stat().st_size
    for rel in sorted(JEV_DEFAULT_FILES):
        if (local_dir / rel).is_file():
            files[rel] = checked_jev_file(local_dir, rel).stat().st_size
    return files


def checked_jev_file(local_dir: Path, rel: str) -> Path:
    path = local_dir / rel
    if path.resolve() != path or not path.is_file() or path.stat().st_size > 4_000_000:
        raise ValueError(f"missing, redirected or oversized JEV file: {rel}")
    return path


def collect_jev_release_files(local_dir: Path, version: str) -> dict[str, bytes]:
    """Validate the installed package before admitting its six heads and active manifest."""
    if not re.fullmatch(JEV_VERSION_RE, version) or version.endswith("."):
        raise ValueError("invalid JEV release version")
    local_dir = local_dir.resolve()
    active = checked_jev_file(local_dir, JEV_MANIFEST)
    prefix = f"jev/releases/{version}/"
    installed = checked_jev_file(local_dir, prefix + "manifest.json")
    activation = active.read_bytes()
    if activation != installed.read_bytes():
        raise ValueError("JEV activation differs from the installed release")
    package = json.loads(activation)
    if (not isinstance(package, dict) or package.get("model_version") != version
            or package.get("enabled") is not True or not isinstance(package.get("files"), dict)
            or set(package["files"]) != JEV_RELEASE_HEADS):
        raise ValueError("expected the enabled JEV release with exactly six heads")
    result = {}
    for name in sorted(JEV_RELEASE_HEADS):
        rel = prefix + name
        data = checked_jev_file(local_dir, rel).read_bytes()
        if hashlib.sha256(data).hexdigest() != package["files"][name]:
            raise ValueError(f"JEV release digest mismatch: {name}")
        if set(json.loads(data)) != {"kind", "labels", "weight", "bias", "mean", "scale"}:
            raise ValueError(f"unexpected JEV head metadata: {name}")
        result[rel] = data

    # Import the packager only on explicit opt-in. It checks labels, dimensions,
    # feature metadata and the digest of every head against the installed manifest.
    sys.path.insert(0, str(Path(__file__).resolve().parent / "jev"))
    try:
        from pack_release import BASE, INFERENCE, PROTOCOL, S0, SAMPLING, validate_candidate
    finally:
        sys.path.pop(0)
    if validate_candidate(installed.parent) != package:
        raise ValueError("JEV deployment changed during validation")
    evidence = package.get("evidence")
    expected = {"candidate_sha256", "acceptance_sha256", "native_sha256",
                "native_exe_sha256", "joint_sha256"}
    if (package.get("rollback") != "m0-a09d3298" or package.get("baseline_files") != BASE
            or package.get("inference") != INFERENCE or not isinstance(evidence, dict)
            or set(evidence) != expected or not all(isinstance(v, str) and re.fullmatch("[a-f0-9]{64}", v)
                                                   for v in evidence.values())):
        raise ValueError("invalid JEV release evidence, kernel or rollback")
    chat = dict(state="S0", sha256=S0, protocol_sha256=PROTOCOL,
                sampling=SAMPLING, path="rwkv/states/chat.safetensors")
    if package.get("chat") != chat:
        raise ValueError("unexpected JEV companion chat state")
    for name, digest in BASE.items():
        path = "jev/" + name
        result[path] = checked_jev_file(local_dir, path).read_bytes()
        if hashlib.sha256(result[path]).hexdigest() != digest:
            raise ValueError(f"JEV rollback head drift: {name}")
    # pack_release retains training inputs and calibration statistics in its
    # local package. Expose only the runtime contract and evidence digests.
    public = {key: package[key] for key in (
        "model_version", "feature_version", "model_sha256", "vocab_sha256", "locale",
        "enabled", "files", "rollback", "baseline_files", "inference", "chat", "evidence",
    )}
    result[JEV_MANIFEST] = (json.dumps(public, indent=2) + "\n").encode()
    return result


def collect_signed_updates(root: Path, channel: str = "stable") -> dict[str, int]:
    """Collect only release assets referenced by fixed channel manifests."""
    files = {}

    def add(folder: Path, name: str, meta: dict | None = None):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name):
            raise ValueError("invalid asset name")
        file = folder / name
        if not file.is_file() or file.resolve() != file.absolute():
            raise ValueError(f"missing or linked update asset: {name}")
        size = file.stat().st_size
        if not size or (meta and (meta["size"] != size or meta["sha256"] != sha256_of(file))):
            raise ValueError(f"invalid asset: {name}")
        if name.endswith(".json"):
            data = json.loads(file.read_bytes())
            entries = data if isinstance(data, list) else [data]
            if not entries or any(entry.get("channel", "stable") != channel for entry in entries):
                raise ValueError(f"wrong update channel: {name}")
        files["resources/" + file.relative_to(root).as_posix()] = size

    for kind in ("engine", "dsh", "jev"):
        folder = root / f"{kind}-{channel}"
        if not folder.exists():
            continue
        name = f"{kind}-manifest.json"
        add(folder, name)
        add(folder, name + ".sig")
        data = json.loads((folder / name).read_bytes())
        if data["component"] != kind or not re.fullmatch(r"\d+\.\d+\.\d+", data["version"]):
            raise ValueError("invalid channel")
        if kind == "jev":
            for key in ("backbone", "heads"):
                asset = data[key]
                if not re.fullmatch(r"jev-(backbone|heads)-\d+\.\d+\.\d+\.zip", asset["file"]):
                    raise ValueError("invalid JEV archive")
                add(folder, asset["file"], asset)
        else:
            archive = f"{kind}-{data['version']}-windows-x86_64.zip"
            add(folder, archive, data)
            if kind == "engine":
                if (data.get("guiFormat") != "engine-v3-f16"
                        or data.get("protocol") != 1 or data.get("format") != 1
                        or data.get("target") != "windows-x86_64"
                        or not re.fullmatch(r"[0-9a-f]{40}", data.get("commit", ""))
                        or not re.fullmatch(r"[0-9a-f]{64}", data.get("guiModelSha256", ""))):
                    raise ValueError("invalid GUI engine metadata")
                with zipfile.ZipFile(folder / archive) as bundle:
                    entries = [item for item in bundle.infolist() if not item.is_dir()]
                    names = [item.filename.removeprefix("./") for item in entries]
                    if sorted(names) != sorted(["ai00-engine.exe", "LICENSE-APACHE", "LICENSE-MIT", "NOTICE.md"]):
                        raise ValueError("unexpected engine package contents")
                    with bundle.open(entries[names.index("ai00-engine.exe")]) as exe:
                        digest = hashlib.sha256()
                        for chunk in iter(lambda: exe.read(1024 * 1024), b""):
                            digest.update(chunk)
                        if digest.hexdigest() != data.get("exeSha256"):
                            raise ValueError("engine executable digest mismatch")
    if (root / "models-manifest.json").exists():
        if channel != "beta":
            raise ValueError("models-manifest.json requires beta channel")
        add(root, "models-manifest.json")
        add(root, "models-manifest.json.sig")
    if (root / "local-models-manifest.json").exists():
        add(root, "local-models-manifest.json")
        add(root, "local-models-manifest.json.sig")
    for pattern in ("latest-*.json", "resources-manifest-*.json"):
        for path in root.glob(pattern):
            add(root, path.name)
            add(root, path.name + ".sig")
            data = json.loads(path.read_bytes())
            if pattern.startswith("latest"):
                for platform in data["platforms"].values():
                    name = platform["url"].rsplit("/", 1)[-1]
                    if not name.endswith((".exe", ".msi", ".AppImage", ".tar.gz", ".zip", ".deb", ".rpm")):
                        raise ValueError("invalid installer")
                    add(root, name)
                    add(root, name + ".sig")
                    if (root / (name + ".sig")).read_text().strip() != platform["signature"]:
                        raise ValueError("installer signature mismatch")
            else:
                for asset in data["resources"].values():
                    if not asset["file"].endswith(".zip"):
                        raise ValueError("invalid resource")
                    add(root, asset["file"], asset)
    return files


def collect_resource_files(resources_dir: Path) -> dict[str, int]:
    """Installer resources from the build dist dir, mapped to resources/<file>.

    Includes the per-platform `resources-manifest-<os>-<arch>.json` — the
    client fetches it from `resources/` on the model repos (MS first), so a
    missing manifest means every launch falls back to local state.
    """
    files: dict[str, int] = {}
    for p in sorted(resources_dir.iterdir()):
        if not p.is_file():
            continue
        is_manifest = p.name.startswith("resources-manifest-") and p.name.endswith(".json")
        if (
            p.name in RESOURCE_FILES
            or is_manifest
            or (p.name.startswith("runtime-") and p.name.endswith(".zip"))
            or (p.name.startswith("cua-driver-") and p.name.endswith(".zip"))
        ):
            files[f"resources/{p.name}"] = p.stat().st_size
    return files


def load_existing_manifest(local_dir: Path) -> dict:
    """Previous manifest: local copy first (fresh), then ModelScope (remote)."""
    local = local_dir / "manifest.json"
    if local.exists():
        try:
            return json.loads(local.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    try:
        with direct_urlopen(MANIFEST_HOSTS["ms"]["base"] + "/manifest.json", timeout=30) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception as e:  # noqa: BLE001
        log(f"warn: no previous manifest ({e}); building fresh")
        return {"version": "2.0.0", "components": {}}


def merge_jev(components: dict, files: dict[str, int], prev: dict) -> dict:
    """Keep an existing deployment without importing candidate or stale local entries."""
    previous = prev.get("components", {}).get("jev", {})
    models = {}
    for key, entry in previous.get("models", {}).items():
        path = entry["url"]
        if path in JEV_DEFAULT_FILES and path not in files:
            models[key] = entry
        if JEV_MANIFEST in files:
            continue
        # Never copy arbitrary paths out of an old, unfiltered manifest.
        parts = path.split("/")
        if path == JEV_MANIFEST or (
            len(parts) == 4 and parts[:2] == ["jev", "releases"]
            and re.fullmatch(JEV_VERSION_RE, parts[2]) and not parts[2].endswith(".")
            and parts[3] in JEV_RELEASE_HEADS
        ):
            models[key] = entry
    for key, entry in components.get("jev", {}).get("models", {}).items():
        if entry["url"] not in files:
            continue
        base, i = key, 2
        while key in models:
            key = f"{base}-{i}"
            i += 1
        models[key] = entry
    result = dict(components)
    if models:
        result["jev"] = {"models": models}
        if "version" in previous and JEV_MANIFEST not in files:
            result["jev"]["version"] = previous["version"]
    else:
        result.pop("jev", None)
    return result


def build_manifest(local_dir: Path, files: dict[str, int], prev: dict,
                   release_files: dict[str, bytes] | None = None) -> dict:
    """Index previous entries by url so semantic keys/hashes survive re-syncs.

    MANIFEST_EXCLUDE_* are skipped here (still uploaded, just not registered —
    see the comment at their definition).
    """
    files = {
        p: s
        for p, s in files.items()
        if p.split("/", 1)[0] not in MANIFEST_EXCLUDE_COMPONENTS
        and p not in MANIFEST_EXCLUDE_FILES
    }
    prev_entries: dict[str, tuple[str, dict]] = {}  # url -> (key, entry)
    for comp in prev.get("components", {}).values():
        for key, entry in comp.get("models", {}).items():
            prev_entries[entry["url"]] = (key, entry)

    companions = {}
    if release_files:
        package = json.loads(release_files[JEV_MANIFEST])
        companions = {
            "rwkv/rwkv-3B-int8.st": package["model_sha256"],
            "rwkv/vocab.json": package["vocab_sha256"],
            package["chat"]["path"]: package["chat"]["sha256"],
        }
        if not companions.keys() <= files.keys():
            raise ValueError("JEV deployment requires the G1N backbone, vocabulary and S0 chat state")
    components: dict[str, dict] = {}
    for path, size in files.items():
        top = path.split("/", 1)[0]
        comp = components.setdefault(top, {"models": {}})
        old_key, old = prev_entries.get(path, (None, None))
        # A JEV head can be replaced in place without changing its byte size.
        # Always recompute its digest so a stale manifest cannot bless changed
        # weights.  Other model entries retain the historical fast path.
        if old and old.get("size") == size and not path.startswith(("jev/", "gui/")) and path not in companions:
            # path+size unchanged: reuse the semantic key and cached hash
            entry = dict(old)
            key = old_key
        else:
            key = old_key or Path(path).stem
            base, i = key, 2
            while key in comp["models"]:
                key = f"{base}-{i}"
                i += 1
            digest = (hashlib.sha256(release_files[path]).hexdigest()
                      if release_files and path in release_files else sha256_of(local_dir / path))
            if path in companions and digest != companions[path]:
                raise ValueError(f"JEV deployment companion mismatch: {path}")
            entry = {
                "name": Path(path).name,
                "size": size,
                "hash": f"sha256:{digest}",
                "url": path,
                "required": bool(old.get("required", True)) if old else True,
            }
        if (
            path.startswith(OPTIONAL_TTS_PREFIXES)
            or path.startswith(OPTIONAL_ASR_PREFIXES)
            or (path.startswith("asr/") and path.endswith((".tzf", ".tzf.gz"))
                and path not in TINYASR_DEFAULT)
        ):
            entry["required"] = False
        comp["models"][key] = entry
        if path == GUI_MODEL:
            comp["version"] = "3.0.0"
            entry["required"] = True

    return {
        "version": prev.get("version", "2.0.0"),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "components": merge_jev(components, files, prev),
        "hosts": MANIFEST_HOSTS,
    }


# 无代理 opener：urllib 在 Windows 上会静默读取注册表系统代理（IE 设置），
# 而本地代理（Clash 等）对 Python 的 TLS ClientHello 指纹可能分流失效导致
# SSL EOF。ModelScope/HF 的 API 元数据请求走直连最稳。
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def direct_urlopen(url: str, timeout: int = 30):
    return _DIRECT_OPENER.open(url, timeout=timeout)


def ms_remote_files() -> dict[str, int]:
    with direct_urlopen(MS_API_FILES, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    blobs = data.get("Data", {}).get("Files") or []
    return {f["Path"]: f["Size"] for f in blobs if f.get("Type") == "blob"}


def ms_credentials() -> tuple[str, str]:
    cred = Path.home() / ".modelscope" / "credentials"
    user = (cred / "user").read_text(encoding="utf-8").strip().split(":", 1)[0]
    token = (cred / "git_token").read_text(encoding="utf-8").strip()
    return user, token


def remote_manifest_text(host_base: str) -> str:
    """Fetch the manifest.json currently deployed on a host ("" on failure)."""
    try:
        with direct_urlopen(host_base + "/manifest.json", timeout=30) as r:
            return r.read().decode("utf-8").strip()
    except Exception:  # noqa: BLE001
        return ""


def plan_upload(host: str, remote: dict[str, int], files: dict[str, int],
                manifest: dict, upload_model_manifest: bool) -> tuple[list[str], dict, bool]:
    """Use this host's deployed JEV release, independent of any local or other host cache."""
    changed = {p for p, size in files.items() if remote.get(p) != size}
    if not upload_model_manifest:
        # Same-size replacements include signatures. Commit payloads before pointers.
        if any(p.endswith(".json.sig") for p in files):
            return sorted(files, key=lambda p: (p.endswith(".json"), p.endswith(".sig"), p)), manifest, False
        return sorted(changed), manifest, False
    old_text = remote_manifest_text(MANIFEST_HOSTS[host]["base"])
    if not old_text:
        raise ValueError(f"cannot verify the {host} manifest; refusing to overwrite a deployed JEV release")
    prev = json.loads(old_text)
    if not isinstance(prev, dict) or not isinstance(prev.get("components"), dict):
        raise ValueError(f"invalid {host} manifest")
    components = merge_jev(manifest["components"], files, prev)
    if GUI_MODEL not in files and "gui" in prev["components"]:
        components["gui"] = prev["components"]["gui"]
    elif GUI_MODEL in files:
        before = prev["components"].get("gui", {}).get("models", {}).get(Path(GUI_MODEL).stem, {})
        if before.get("hash") != components["gui"]["models"][Path(GUI_MODEL).stem]["hash"]:
            changed.add(GUI_MODEL)
    manifest = {**manifest, "components": components}
    for component in ("jev", "rwkv") if JEV_MANIFEST in files else ("jev",):
        previous = prev["components"].get(component, {}).get("models", {})
        old_hashes = {v["url"]: v["hash"] for v in previous.values()}
        for entry in components.get(component, {}).get("models", {}).values():
            path = entry["url"]
            if component == "rwkv" and path not in JEV_COMPANIONS:
                continue
            if path in files and entry["hash"] != old_hashes.get(path):
                if (JEV_MANIFEST in old_hashes and JEV_MANIFEST not in files
                        and path.startswith("jev/island-") and path in old_hashes):
                    raise ValueError(f"refusing to replace the deployed JEV rollback head: {path}")
                changed.add(path)
    # HuggingFace publishes files individually. Activate only after all heads.
    ordered = sorted(changed, key=lambda path: (path == JEV_MANIFEST, path))
    return ordered, manifest, old_text != json.dumps(manifest, indent=2, ensure_ascii=False)


def push_to_modelscope(
    local_dir: Path,
    resources_dir: Path | None,
    files: dict[str, int],
    manifest: dict,
    dry: bool,
    upload_model_manifest: bool = True,
    release_files: dict[str, bytes] | None = None,
) -> None:
    def src_of(p: str) -> Path:
        return (resources_dir / p.removeprefix("resources/").removeprefix("beta/")) if p.startswith("resources/") else local_dir / p

    remote = ms_remote_files()
    changed, manifest, manifest_changed = plan_upload("ms", remote, files, manifest, upload_model_manifest)

    extra = sorted(set(remote) - set(files) - {"manifest.json", ".gitattributes"})
    if extra:
        log(f"warn: remote-only files on ModelScope (NOT deleted): {extra}")

    if not changed and not manifest_changed:
        log("ModelScope already up to date")
        return

    log(f"ModelScope: {len(changed)} file(s) + manifest.json (manifest changed: {manifest_changed})")
    for p in changed:
        log(f"  - {p} ({files[p]} bytes)")
    if dry:
        return

    user, token = ms_credentials()
    work = Path(tempfile.mkdtemp(prefix="ms-sync-"))
    env = {**os.environ, "GIT_LFS_SKIP_SMUDGE": "1"}

    # LFS 稳定性参数：
    # - concurrenttransfers=1：默认并行上传在大文件（GB 级）+ 代理/TUN 环境下
    #   易触发 Windows 端口耗尽（connectex 10048）或对端限流，单线程最稳
    # - locksverify=false：ModelScope 不支持 LFS locking API，避免每次探测
    # - SYNC_GIT_PROXY（可选）：显式 http.proxy 注入，绕过 TUN 的 fake-IP 直连
    #   （例：SYNC_GIT_PROXY=http://127.0.0.1:7890）
    git_extra: list[str] = [
        "-c", "lfs.concurrenttransfers=1",
        "-c", "lfs.locksverify=false",
        "-c", "lfs.activitytimeout=120",
        "-c", "lfs.dialtimeout=60",
    ]
    proxy = os.environ.get("SYNC_GIT_PROXY", "").strip()
    if proxy:
        git_extra += ["-c", f"http.proxy={proxy}"]
        log(f"using explicit git http proxy: {proxy}")

    try:
        url = f"https://{user}:{token}@www.modelscope.cn/{MS_REPO}.git"
        run(["git", *git_extra, "clone", "--depth", "1", url, str(work)], env=env)

        # Ensure big files of unknown extensions go through LFS. Use
        # `git lfs track` — the canonical writer — instead of hand-editing
        # .gitattributes (manual newline handling corrupted the file once and
        # silently broke LFS tracking -> modelscope push rejection).
        need = {
            f"*{p[p.rfind('.'):]}"
            for p in changed
            if p.rfind(".") > 0 and files[p] > LFS_THRESHOLD
        }
        for pattern in sorted(need):
            run(["git", "lfs", "track", pattern], cwd=work)

        for p in changed:
            dst = work / p
            dst.parent.mkdir(parents=True, exist_ok=True)
            if release_files and p in release_files:
                dst.write_bytes(release_files[p])
            else:
                shutil.copy2(src_of(p), dst)
        if upload_model_manifest:
            (work / "manifest.json").write_text(
                json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
            )
        run(["git", "add", "-A"], cwd=work)
        if not run(["git", "diff", "--cached", "--name-only"], cwd=work).stdout.strip():
            log("ModelScope already matches")
            return
        run(["git", "commit", "-m", "Sync models from local directory"], cwd=work)
        run(["git", *git_extra, "push", "origin", "master"], cwd=work, env=env)
        # keep the token out of the on-disk remote url before cleanup
        run(["git", "remote", "set-url", "origin", f"https://www.modelscope.cn/{MS_REPO}.git"], cwd=work)
        log("ModelScope push done")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def push_to_huggingface(
    local_dir: Path,
    resources_dir: Path | None,
    files: dict[str, int],
    manifest: dict,
    dry: bool,
    upload_model_manifest: bool = True,
    release_files: dict[str, bytes] | None = None,
) -> None:
    from huggingface_hub import HfApi

    def src_of(p: str) -> Path:
        return (resources_dir / p.removeprefix("resources/").removeprefix("beta/")) if p.startswith("resources/") else local_dir / p

    api = HfApi()
    try:
        remote = {
            f.rfilename: (f.size or 0)
            for f in api.list_repo_tree(HF_REPO, repo_type="model", recursive=True)
            if hasattr(f, "size")
        }
    except Exception as e:  # noqa: BLE001
        log(f"warn: cannot list HF repo ({e}); uploading everything")
        remote = {}

    changed, manifest, manifest_changed = plan_upload("hf", remote, files, manifest, upload_model_manifest)
    if not changed and not manifest_changed:
        log("HuggingFace already up to date")
        return
    log(f"HuggingFace: {len(changed)} file(s) + manifest.json (manifest changed: {manifest_changed})")
    for p in changed:
        log(f"  - {p}")
    if dry:
        return
    try:
        if not upload_model_manifest and any(p.endswith(".json.sig") for p in files):
            from huggingface_hub import CommitOperationAdd

            api.create_commit(
                repo_id=HF_REPO, repo_type="model",
                operations=[CommitOperationAdd(path_in_repo=p, path_or_fileobj=str(src_of(p)))
                            for p in changed],
                commit_message="sync signed updates and manifests together",
            )
            log("HuggingFace signed updates committed")
            return
        for p in changed:
            api.upload_file(
                path_or_fileobj=release_files[p] if release_files and p in release_files else str(src_of(p)),
                path_in_repo=p,
                repo_id=HF_REPO,
                repo_type="model",
                commit_message=f"sync {p}",
            )
        if upload_model_manifest:
            api.upload_file(
                path_or_fileobj=(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode(),
                path_in_repo="manifest.json",
                repo_id=HF_REPO,
                repo_type="model",
                commit_message="sync manifest.json",
            )
        log("HuggingFace push done")
    except Exception as e:  # noqa: BLE001
        if any(p.endswith(".json.sig") for p in files):
            raise RuntimeError("signed HF mirror upload failed") from e
        log(f"warn: HF upload failed ({e}). A *write* token is required: "
            "https://huggingface.co/settings/tokens -> save to ~/.cache/huggingface/token")


def main() -> int:
    ap = argparse.ArgumentParser(description="Sync local models dir to ModelScope + HF", allow_abbrev=False)
    ap.add_argument("--local-dir", default=".ai00-x-dev/models", help="local models directory")
    ap.add_argument(
        "--resources-dir",
        default=None,
        help="build dist dir with installer resource zips (uploaded under resources/)",
    )
    ap.add_argument("--skip-ms", action="store_true", help="skip ModelScope upload")
    ap.add_argument("--skip-hf", action="store_true", help="skip HuggingFace upload")
    ap.add_argument("--signed-updates", action="store_true", help="mirror a staged release or stable channel folders only")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument(
        "--only-resources",
        action="store_true",
        help="upload only resources/* zips (models assumed already synced)",
    )
    mode.add_argument(
        "--publish-jev-release",
        metavar="VERSION",
        help="publish the enabled, installed JEV release matching this exact version",
    )
    ap.add_argument("--dry-run", action="store_true", help="print changes, upload nothing")
    ap.add_argument(
        "--exclude",
        action="append",
        default=[],
        metavar="GLOB",
        help="skip files matching glob (relative path, repeatable), e.g. --exclude 'rwkv/router-0.1B.st'",
    )
    ap.add_argument("--channel", choices=["stable", "beta"], default="stable")
    args = ap.parse_args()
    if args.channel == "beta" and not args.signed_updates:
        ap.error("beta requires --signed-updates")

    local_dir = Path(args.local_dir).resolve()
    if args.signed_updates and (not args.only_resources or not args.resources_dir or args.exclude):
        ap.error("--signed-updates requires --only-resources --resources-dir without exclusions")
    if not args.only_resources and not local_dir.is_dir():
        log(f"local dir not found: {local_dir} (pass --local-dir)")
        return 1

    resources_dir = Path(args.resources_dir).resolve() if args.resources_dir else None
    if resources_dir is not None and not resources_dir.is_dir():
        log(f"resources dir not found: {resources_dir}")
        return 1

    try:
        files = {} if args.only_resources else collect_local_files(local_dir)
        release_files = {}
        if args.publish_jev_release is not None:
            release_files = collect_jev_release_files(local_dir, args.publish_jev_release)
            files.update({p: len(data) for p, data in release_files.items()})
    except (OSError, ValueError, KeyError, TypeError, ImportError) as exc:
        log(f"cannot collect models: {exc}")
        return 1
    if not files and not args.only_resources:
        log(f"no model files under {local_dir}")
        return 1
    if resources_dir is not None:
        res = collect_signed_updates(resources_dir, args.channel) if args.signed_updates else collect_resource_files(resources_dir)
        if args.channel == "beta":
            res = {p.replace("resources/", "resources/beta/", 1): size for p, size in res.items()}
        if not res:
            log(f"warn: no resource zips found under {resources_dir}")
        files.update(res)
    for pat in args.exclude:
        before = len(files)
        if any(fnmatch.fnmatch(p, pat) for p in release_files):
            log(f"exclude '{pat}' would publish an incomplete JEV release")
            return 1
        files = {p: s for p, s in files.items() if not fnmatch.fnmatch(p, pat)}
        log(f"exclude '{pat}': {before - len(files)} file(s) skipped")
    if args.only_resources:
        files = {p: s for p, s in files.items() if p.startswith("resources/")}
        if not files:
            log("no resources/* files to upload (pass --resources-dir)")
            return 1
    log(f"{len(files)} local file(s), {sum(files.values()) / 1e9:.2f} GB total")

    if args.only_resources:
        # Keep the existing model manifest untouched (files was filtered to
        # resources/* only — rebuilding from it would wipe the components).
        manifest = load_existing_manifest(local_dir)
        log(f"only-resources: manifest left as-is ({len(manifest.get('components', {}))} components)")
    else:
        try:
            manifest = build_manifest(local_dir, files, load_existing_manifest(local_dir), release_files)
        except (OSError, ValueError) as exc:
            log(f"cannot prepare manifest: {exc}")
            return 1
        (local_dir / "manifest.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        log(f"manifest.json written ({len(manifest['components'])} components)")

    upload_model_manifest = not args.only_resources
    try:
        if not args.skip_ms:
            push_to_modelscope(
                local_dir, resources_dir, files, manifest, args.dry_run,
                upload_model_manifest, release_files
            )
        if not args.skip_hf:
            push_to_huggingface(
                local_dir, resources_dir, files, manifest, args.dry_run,
                upload_model_manifest, release_files
            )
    except (OSError, RuntimeError, ValueError, KeyError, TypeError) as exc:
        log(f"sync aborted safely: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
