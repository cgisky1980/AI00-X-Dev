//! Path validation, conflict resolution and atomic replacement helpers.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use super::error::{ArchiveError, ArchiveResult};

/// Normalize an archive entry path for display and prefix matching.
pub(crate) fn normalize_entry_path(raw: &str) -> String {
    let mut normalized = raw.replace('\\', "/");
    while let Some(rest) = normalized.strip_prefix("./") {
        normalized = rest.to_string();
    }
    while normalized.ends_with('/') {
        normalized.pop();
    }
    if normalized == "." {
        normalized.clear();
    }
    normalized
}

/// Validate an archive entry path and turn it into a safe relative path.
///
/// Rejects parent traversal, absolute/rooted paths, Windows drive prefixes,
/// NUL bytes, `:` (drive/ADS tricks) and Windows reserved device names.
pub(crate) fn sanitize_entry_path(raw: &str) -> ArchiveResult<PathBuf> {
    let normalized = raw.replace('\\', "/");
    if normalized.contains('\0') {
        return Err(ArchiveError::UnsafePath(raw.to_string()));
    }
    let mut relative = PathBuf::new();
    for component in Path::new(&normalized).components() {
        match component {
            Component::Normal(part) => {
                let part_text = part.to_string_lossy();
                if part_text.contains(':') {
                    return Err(ArchiveError::UnsafePath(raw.to_string()));
                }
                #[cfg(windows)]
                if is_windows_reserved_name(&part_text) {
                    return Err(ArchiveError::UnsafePath(raw.to_string()));
                }
                relative.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(ArchiveError::UnsafePath(raw.to_string()));
            }
        }
    }
    if relative.as_os_str().is_empty() {
        return Err(ArchiveError::UnsafePath(raw.to_string()));
    }
    Ok(relative)
}

#[cfg(windows)]
fn is_windows_reserved_name(name: &str) -> bool {
    let trimmed = name.trim_end_matches([' ', '.']);
    let stem = trimmed.split('.').next().unwrap_or(trimmed);
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    upper.len() == 4
        && (upper.starts_with("COM") || upper.starts_with("LPT"))
        && matches!(upper.as_bytes()[3], b'1'..=b'9')
}

/// Whether `path` equals `prefix` or lives underneath it (slash-separated normalized paths).
pub(crate) fn is_under_prefix(path: &str, prefix: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Reject destination paths whose existing components (or final target) are symlinks.
pub(crate) fn ensure_no_symlink_components(
    root: &Path,
    relative: &Path,
    include_last: bool,
) -> ArchiveResult<()> {
    let components: Vec<_> = relative.components().collect();
    let limit = if include_last {
        components.len()
    } else {
        components.len().saturating_sub(1)
    };
    let mut current = root.to_path_buf();
    for component in components.iter().take(limit) {
        current.push(component.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(ArchiveError::UnsafePath(format!(
                    "destination path contains a symlink: {}",
                    current.display()
                )));
            }
            _ => {}
        }
    }
    Ok(())
}

/// Pick a non-existing sibling path: `foo.txt` -> `foo (1).txt`, `foo (2).txt`, ...
pub(crate) fn unique_path(target: &Path) -> PathBuf {
    let parent = target.parent().unwrap_or_else(|| Path::new(""));
    let file_name = target
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let (stem, extension) = split_name_extension(&file_name);
    for index in 1..10_000u32 {
        let candidate_name = match extension {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = parent.join(candidate_name);
        match fs::symlink_metadata(&candidate) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => return candidate,
            _ => continue,
        }
    }
    parent.join(format!("{stem}-{}", uuid::Uuid::new_v4()))
}

/// Split a file name into stem and extension, keeping compound archive extensions intact.
pub(crate) fn split_name_extension(name: &str) -> (&str, Option<&str>) {
    let lower = name.to_ascii_lowercase();
    for compound in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(compound) && name.len() > compound.len() {
            let split = name.len() - compound.len();
            return (&name[..split], Some(&name[split + 1..]));
        }
    }
    match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], Some(&name[index + 1..])),
        _ => (name, None),
    }
}

/// Build a temporary path next to `target` so the final rename stays on the same volume.
pub(crate) fn temp_path_for(target: &Path) -> PathBuf {
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "entry".to_string());
    parent.join(format!(".{name}.ai00tmp-{}", uuid::Uuid::new_v4()))
}

/// Replace `target` with the finished temporary file, removing any existing entry first.
pub(crate) fn replace_file(temp: &Path, target: &Path) -> ArchiveResult<()> {
    match fs::symlink_metadata(target) {
        Ok(meta) => remove_existing(target, &meta)?,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    fs::rename(temp, target)?;
    Ok(())
}

fn remove_existing(target: &Path, meta: &fs::Metadata) -> io::Result<()> {
    if meta.file_type().is_symlink() {
        match fs::remove_file(target) {
            Ok(()) => Ok(()),
            Err(err) => fs::remove_dir(target).map_err(|_| err),
        }
    } else if meta.is_dir() {
        fs::remove_dir_all(target)
    } else {
        fs::remove_file(target)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)] // 测试断言便利

    use super::*;

    #[test]
    fn sanitize_accepts_relative_paths() {
        assert_eq!(
            sanitize_entry_path("a/b.txt").unwrap(),
            PathBuf::from("a").join("b.txt")
        );
        assert_eq!(
            sanitize_entry_path("./a\\b.txt").unwrap(),
            PathBuf::from("a").join("b.txt")
        );
    }

    #[test]
    fn sanitize_rejects_escape_paths() {
        for raw in [
            "../a.txt",
            "a/../../b.txt",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "a\\..\\..\\b.txt",
            "a:b.txt",
            "",
        ] {
            assert!(
                sanitize_entry_path(raw).is_err(),
                "expected rejection for {raw:?}"
            );
        }
    }

    #[test]
    fn normalize_strips_dot_and_trailing_slash() {
        assert_eq!(normalize_entry_path("./folder/"), "folder");
        assert_eq!(normalize_entry_path("folder\\sub\\"), "folder/sub");
        assert_eq!(normalize_entry_path("./"), "");
    }

    #[test]
    fn split_name_extension_keeps_compound_extensions() {
        assert_eq!(split_name_extension("a.tar.gz"), ("a", Some("tar.gz")));
        assert_eq!(split_name_extension("a.txt"), ("a", Some("txt")));
        assert_eq!(split_name_extension("plain"), ("plain", None));
    }
}
