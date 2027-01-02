//! 合并注册表卸载项与 winget 列表，去重并生成统一模型。
//!
//! 匹配策略：
//! 1. winget 的 ARP 行（`ARP\<Machine|User>\<X64|X86>\<子键>`）按注册表键精确匹配，
//!    只补充「可用版本」，不改卸载方式（ARP 行不是 winget 包 id）。
//! 2. winget 源包（`source=winget/msstore`）按规范化名称匹配未命中的注册表条目，
//!    命中后走 `winget uninstall`；未命中则作为独立条目展示。

use std::collections::{HashMap, HashSet};
use std::path::Path;

use super::cmdline::parse_command_line;
use super::registry_win::{resolve_icon_path, RegistryApp};
use super::types::InstalledPackage;
use super::winget::WingetRow;

struct RegState {
    app: RegistryApp,
    winget_id: Option<String>,
    available: Option<String>,
    winget_managed: bool,
}

fn parse_arp_id(id: &str) -> Option<(String, String, String)> {
    let mut parts = id.splitn(4, '\\');
    if !parts.next()?.eq_ignore_ascii_case("ARP") {
        return None;
    }
    let scope = parts.next()?.to_ascii_lowercase();
    let arch = parts.next()?.to_ascii_lowercase();
    let key = parts.next()?.to_ascii_lowercase();
    if key.is_empty() {
        return None;
    }
    Some((scope, arch, key))
}

fn arp_key(scope: &str, arch: &str, key_name: &str) -> String {
    format!(
        "{}:{}:{}",
        scope.to_ascii_lowercase(),
        arch.to_ascii_lowercase(),
        key_name.to_ascii_lowercase()
    )
}

fn normalize_name(name: &str) -> String {
    let lower = name.to_lowercase();
    let stripped = lower
        .replace("(x64)", "")
        .replace("(x86)", "")
        .replace("(64-bit)", "")
        .replace("(32-bit)", "")
        .replace("64-bit", "")
        .replace("32-bit", "");
    stripped.chars().filter(|c| c.is_alphanumeric()).collect()
}

fn versions_equal(a: Option<&str>, b: Option<&str>) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => x.trim().eq_ignore_ascii_case(y.trim()),
        _ => false,
    }
}

fn is_protected_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower == "ai00-x"
        || lower.starts_with("ai00-x ")
        || lower.starts_with("ai00-x-")
        || lower.starts_with("ai00-x_")
}

fn path_exists(raw: &str) -> bool {
    let trimmed = raw.trim().trim_matches('"');
    !trimmed.is_empty() && Path::new(trimmed).exists()
}

/// 注册表残留判定：卸载命令指向的绝对路径文件不存在（且安装目录也不存在）。
/// 裸命令名（`MsiExec.exe` / `rundll32.exe` 等系统程序）不算残留。
pub(crate) fn is_stale_registry_app(app: &RegistryApp) -> bool {
    let install_exists = app.install_location.as_deref().is_some_and(path_exists);
    let raw = app
        .quiet_uninstall_string
        .as_deref()
        .or(app.uninstall_string.as_deref())
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let Some(raw) = raw else {
        // 没有卸载命令：安装目录也不存在才视为残留
        return !install_exists
            && app
                .install_location
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty());
    };
    let Some((program, _)) = parse_command_line(raw) else {
        return false;
    };
    let program = program.trim().trim_matches('"');
    if program.is_empty() {
        return false;
    }
    let is_absolute =
        (program.len() >= 3 && program.as_bytes()[1] == b':') || program.starts_with("\\\\");
    if !is_absolute || Path::new(program).is_file() {
        return false;
    }
    !install_exists
}

fn state_to_package(state: RegState) -> InstalledPackage {
    let app = state.app;
    let protected = is_protected_name(&app.name);
    let (uninstall_kind, uninstall_preview) = if state.winget_managed && state.winget_id.is_some() {
        let id = state.winget_id.as_deref().unwrap_or_default();
        (
            "winget".to_string(),
            Some(format!("winget uninstall --id {id} --exact --silent")),
        )
    } else if let Some(quiet) = app
        .quiet_uninstall_string
        .as_ref()
        .filter(|value| !value.trim().is_empty())
    {
        ("registry-quiet".to_string(), Some(quiet.clone()))
    } else if let Some(command) = app
        .uninstall_string
        .as_ref()
        .filter(|value| !value.trim().is_empty())
    {
        ("registry".to_string(), Some(command.clone()))
    } else {
        ("none".to_string(), None)
    };
    let can_uninstall = !protected && uninstall_kind != "none";
    let stale = !state.winget_managed && is_stale_registry_app(&app);
    let icon_path = resolve_icon_path(app.display_icon.as_deref());
    InstalledPackage {
        id: format!("reg:{}:{}:{}", app.scope, app.arch, app.key_name),
        name: app.name,
        publisher: app.publisher,
        version: app.version,
        install_date: app.install_date,
        size_bytes: app.size_bytes,
        source: "registry".to_string(),
        scope: app.scope.to_string(),
        install_location: app.install_location,
        icon_path,
        winget_id: state.winget_id,
        available_version: state.available,
        uninstall_kind,
        uninstall_preview,
        can_uninstall,
        protected,
        stale,
    }
}

fn winget_only_package(row: &WingetRow) -> InstalledPackage {
    let protected = is_protected_name(&row.name);
    InstalledPackage {
        id: format!("winget:{}", row.id),
        name: row.name.clone(),
        publisher: None,
        version: row.version.clone(),
        install_date: None,
        size_bytes: None,
        source: "winget".to_string(),
        scope: "unknown".to_string(),
        install_location: None,
        icon_path: None,
        winget_id: Some(row.id.clone()),
        available_version: row.available.clone(),
        uninstall_kind: "winget".to_string(),
        uninstall_preview: Some(format!("winget uninstall --id {} --exact --silent", row.id)),
        can_uninstall: !protected,
        protected,
        stale: false,
    }
}

/// 合并注册表条目与 winget 行，返回按名称排序的统一列表。
pub(crate) fn merge(
    registry: Vec<RegistryApp>,
    winget_rows: Vec<WingetRow>,
) -> Vec<InstalledPackage> {
    let mut states: Vec<RegState> = registry
        .into_iter()
        .map(|app| RegState {
            app,
            winget_id: None,
            available: None,
            winget_managed: false,
        })
        .collect();

    let mut arp_index: HashMap<String, usize> = HashMap::new();
    let mut name_index: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, state) in states.iter().enumerate() {
        arp_index.insert(
            arp_key(state.app.scope, state.app.arch, &state.app.key_name),
            idx,
        );
        name_index
            .entry(normalize_name(&state.app.name))
            .or_default()
            .push(idx);
    }

    let mut winget_only: Vec<InstalledPackage> = Vec::new();
    let mut seen_winget_only: HashSet<String> = HashSet::new();

    for row in winget_rows {
        // UWP/MSIX 首期不做（名称多为未解析的 ms-resource 占位）。
        if row.id.starts_with("MSIX\\") || row.name.starts_with("@{") {
            continue;
        }
        if let Some((scope, arch, key)) = parse_arp_id(&row.id) {
            if let Some(&idx) = arp_index.get(&arp_key(&scope, &arch, &key)) {
                let state = &mut states[idx];
                if row.available.is_some() {
                    state.available = row.available.clone();
                }
                if state.app.version.is_none() {
                    state.app.version = row.version.clone();
                }
            }
            continue;
        }
        if row.source.is_none() {
            continue;
        }
        let norm = normalize_name(&row.name);
        let matched = name_index.get(&norm).and_then(|candidates| {
            candidates
                .iter()
                .copied()
                .find(|&idx| {
                    states[idx].winget_id.is_none()
                        && versions_equal(
                            states[idx].app.version.as_deref(),
                            row.version.as_deref(),
                        )
                })
                .or_else(|| {
                    candidates
                        .iter()
                        .copied()
                        .find(|&idx| states[idx].winget_id.is_none())
                })
        });
        if let Some(idx) = matched {
            let state = &mut states[idx];
            state.winget_id = Some(row.id.clone());
            state.winget_managed = true;
            if row.available.is_some() {
                state.available = row.available.clone();
            }
            if state.app.version.is_none() {
                state.app.version = row.version.clone();
            }
        } else {
            // winget list 可能对同一包 id 输出多行（多版本/多架构），按 id 去重避免主键重复
            if seen_winget_only.insert(format!("winget:{}", row.id)) {
                winget_only.push(winget_only_package(&row));
            }
        }
    }

    let mut packages: Vec<InstalledPackage> = states.into_iter().map(state_to_package).collect();
    packages.extend(winget_only);
    packages.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| {
                b.version
                    .as_deref()
                    .unwrap_or("")
                    .cmp(a.version.as_deref().unwrap_or(""))
            })
    });
    packages
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reg_app(
        key: &str,
        scope: &'static str,
        arch: &'static str,
        name: &str,
        version: &str,
    ) -> RegistryApp {
        RegistryApp {
            key_name: key.to_string(),
            scope,
            arch,
            name: name.to_string(),
            publisher: Some("Test Publisher".to_string()),
            version: Some(version.to_string()),
            install_date: Some("2026-01-02".to_string()),
            size_bytes: Some(1024 * 1024),
            uninstall_string: Some(format!(r"MsiExec.exe /I{{{key}}}")),
            quiet_uninstall_string: None,
            display_icon: None,
            install_location: None,
        }
    }

    fn winget_row(
        name: &str,
        id: &str,
        version: &str,
        available: Option<&str>,
        source: Option<&str>,
    ) -> WingetRow {
        WingetRow {
            name: name.to_string(),
            id: id.to_string(),
            version: Some(version.to_string()),
            available: available.map(str::to_string),
            source: source.map(str::to_string),
        }
    }

    #[test]
    fn matches_arp_rows_by_registry_key() {
        let registry = vec![reg_app(
            "{E7209089-B53E-4A3E-81D5-20CB43A93343}",
            "machine",
            "x86",
            "AccuPOSE Plug-in",
            "1.05.1816.1",
        )];
        let rows = vec![winget_row(
            "AccuPOSE Plug-in v1.05",
            r"ARP\Machine\X86\{E7209089-B53E-4A3E-81D5-20CB43A93343}",
            "1.05.1816.1",
            Some("1.06.0"),
            None,
        )];
        let packages = merge(registry, rows);
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].available_version.as_deref(), Some("1.06.0"));
        assert_eq!(packages[0].uninstall_kind, "registry");
    }

    #[test]
    fn matches_winget_source_rows_by_name() {
        let registry = vec![reg_app(
            "{11111111-2222-3333-4444-555555555555}",
            "machine",
            "x64",
            "7-Zip 24.09 (x64)",
            "24.09",
        )];
        let rows = vec![winget_row(
            "7-Zip 24.09 (x64)",
            "7zip.7zip",
            "24.09",
            Some("26.07"),
            Some("winget"),
        )];
        let packages = merge(registry, rows);
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].winget_id.as_deref(), Some("7zip.7zip"));
        assert_eq!(packages[0].uninstall_kind, "winget");
        assert_eq!(packages[0].available_version.as_deref(), Some("26.07"));
    }

    #[test]
    fn detects_stale_registry_entries() {
        let mut missing = reg_app(
            "{AAAA1111-2222-3333-4444-555555555555}",
            "user",
            "x64",
            "Ghost App",
            "1.0",
        );
        missing.uninstall_string =
            Some(r#""C:\Program Files\Ghost App\uninst.exe" /S"#.to_string());
        assert!(is_stale_registry_app(&missing));

        // MSI 系统命令不算残留
        let mut msi = missing.clone();
        msi.uninstall_string =
            Some("MsiExec.exe /I{12345678-1234-5678-9ABC-DEF012345678}".to_string());
        assert!(!is_stale_registry_app(&msi));

        // 卸载程序存在（用当前测试 exe 路径模拟）→ 非残留
        if let Ok(exe) = std::env::current_exe() {
            let mut existing = missing.clone();
            existing.uninstall_string = Some(format!("\"{}\" /S", exe.display()));
            assert!(!is_stale_registry_app(&existing));
        }

        // 卸载程序缺失但安装目录存在 → 非残留
        let mut with_dir = missing.clone();
        with_dir.install_location = Some(std::env::temp_dir().to_string_lossy().to_string());
        assert!(!is_stale_registry_app(&with_dir));
    }

    #[test]
    fn dedupes_winget_only_rows_with_same_id() {
        let rows = vec![
            winget_row(
                "Microsoft.DirectX",
                "Microsoft.DirectX",
                "1.0",
                None,
                Some("winget"),
            ),
            winget_row(
                "Microsoft.DirectX",
                "Microsoft.DirectX",
                "1.1",
                None,
                Some("winget"),
            ),
        ];
        let packages = merge(Vec::new(), rows);
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].id, "winget:Microsoft.DirectX");
    }

    #[test]
    fn protects_client_and_filters_msix() {
        let registry = vec![reg_app("Ai00-X", "user", "x64", "Ai00-X", "0.1.1")];
        let rows = vec![
            winget_row("Ai00-X", r"ARP\User\X64\Ai00-X", "0.1.1", None, None),
            winget_row(
                "@{MicrosoftCorp.Widget?ms-resource://x}",
                r"MSIX\MicrosoftCorp.Widget_1.0_x64__abc",
                "1.0",
                None,
                None,
            ),
        ];
        let packages = merge(registry, rows);
        assert_eq!(packages.len(), 1);
        assert!(packages[0].protected);
        assert!(!packages[0].can_uninstall);
    }
}
