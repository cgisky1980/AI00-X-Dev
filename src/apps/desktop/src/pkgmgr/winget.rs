//! Windows winget CLI 适配：探测可执行文件、读取版本、解析 `winget list` 输出。
//!
//! `winget list` 输出为本地化表格（列宽随内容变化、表头随语言变化），这里不依赖表头
//! 文案：跳过「表头 + 全横线分隔行」后按 ≥2 个连续空格切列，再按列数判断
//! `可用版本 / 源` 两列。解析器带中英文样例单测。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

/// 一条 `winget list` 数据行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WingetRow {
    pub name: String,
    pub id: String,
    pub version: Option<String>,
    pub available: Option<String>,
    pub source: Option<String>,
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const KNOWN_SOURCES: [&str; 2] = ["winget", "msstore"];

/// 查找 winget 可执行文件：已知路径优先，其次扫描 PATH。
///
/// 注意：部分环境（实测本机工具 shell）PATH 解析不到 winget，但
/// `%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe` 存在，所以必须先查已知路径。
pub(crate) fn find_winget() -> Option<PathBuf> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let candidate = PathBuf::from(local)
            .join("Microsoft")
            .join("WindowsApps")
            .join("winget.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let candidate = dir.join("winget.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

async fn run(exe: &Path, args: &[&str], timeout_secs: u64) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = cmd
        .spawn()
        .map_err(|error| format!("启动 {} 失败: {error}", exe.display()))?;
    match tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output()).await {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(error)) => Err(format!("等待 {} 失败: {error}", exe.display())),
        Err(_) => Err(format!("{} 执行超时（{timeout_secs}s）", exe.display())),
    }
}

pub(crate) async fn version(exe: &Path) -> Option<String> {
    let output = run(exe, &["--version"], 10).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let text = decode_output(&output.stdout);
    let version = text.trim().lines().next().unwrap_or("").trim().to_string();
    if version.is_empty() {
        None
    } else {
        Some(version)
    }
}

pub(crate) async fn list_installed(exe: &Path) -> Result<Vec<WingetRow>, String> {
    let output = run(
        exe,
        &[
            "list",
            "--disable-interactivity",
            "--accept-source-agreements",
        ],
        90,
    )
    .await?;
    if !output.status.success() {
        let stderr = decode_output(&output.stderr);
        return Err(format!(
            "winget list 退出码 {:?}: {}",
            output.status.code(),
            stderr.trim()
        ));
    }
    Ok(parse_list(&decode_output(&output.stdout)))
}

/// 解码命令行输出：优先 UTF-8，兼容 UTF-16LE（BOM 或大量奇数字节为 0）。
pub(crate) fn decode_output(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let sample = &bytes[..bytes.len().min(512)];
    if sample.len() >= 4 {
        let odd_nuls = sample
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|&&b| b == 0)
            .count();
        let even_nuls = sample.iter().step_by(2).filter(|&&b| b == 0).count();
        if odd_nuls > sample.len() / 4 && even_nuls == 0 {
            let units: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
                .collect();
            return String::from_utf16_lossy(&units);
        }
    }
    String::from_utf8_lossy(bytes).to_string()
}

/// 按 ≥2 个连续空格切分表格行（单个空格保留在列内容里）。
pub(crate) fn split_columns(line: &str) -> Vec<&str> {
    let mut columns = Vec::new();
    let mut column_start: Option<usize> = None;
    let mut last_non_space_end = 0usize;
    let mut space_run = 0usize;
    for (idx, ch) in line.char_indices() {
        if ch == ' ' || ch == '\t' {
            if column_start.is_some() {
                space_run += 1;
            }
        } else {
            match column_start {
                Some(start) => {
                    if space_run >= 2 {
                        columns.push(&line[start..last_non_space_end]);
                        column_start = Some(idx);
                    }
                }
                None => column_start = Some(idx),
            }
            space_run = 0;
            last_non_space_end = idx + ch.len_utf8();
        }
    }
    if let Some(start) = column_start {
        columns.push(&line[start..last_non_space_end]);
    }
    columns
}

fn is_separator_line(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.len() >= 10 && trimmed.chars().all(|c| c == '-' || c == ' ')
}

/// 解析 `winget list` 的完整输出（跳过表头与分隔线）。
pub(crate) fn parse_list(text: &str) -> Vec<WingetRow> {
    let mut rows = Vec::new();
    let mut in_table = false;
    for raw_line in text.lines() {
        let line = raw_line.trim_end();
        if !in_table {
            if is_separator_line(line) {
                in_table = true;
            }
            continue;
        }
        if line.trim().is_empty() {
            continue;
        }
        let columns = split_columns(line);
        if columns.len() < 3 {
            continue;
        }
        let name = columns[0].trim().to_string();
        let id = columns[1].trim().to_string();
        let version = Some(columns[2].trim().to_string()).filter(|value| !value.is_empty());
        let (available, source) = match columns.len() {
            3 => (None, None),
            4 => {
                let fourth = columns[3].trim();
                if KNOWN_SOURCES
                    .iter()
                    .any(|known| fourth.eq_ignore_ascii_case(known))
                {
                    (None, Some(fourth.to_string()))
                } else {
                    (Some(fourth.to_string()), None)
                }
            }
            _ => (
                Some(columns[3].trim().to_string()).filter(|value| !value.is_empty()),
                Some(columns[4].trim().to_string()).filter(|value| !value.is_empty()),
            ),
        };
        if name.is_empty() || id.is_empty() {
            continue;
        }
        rows.push(WingetRow {
            name,
            id,
            version,
            available,
            source,
        });
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_columns_on_double_spaces() {
        assert_eq!(
            split_columns("7-Zip 24.09 (x64)    7zip.7zip    24.09    26.07    winget"),
            vec!["7-Zip 24.09 (x64)", "7zip.7zip", "24.09", "26.07", "winget"]
        );
        assert_eq!(
            split_columns("ACE Studio 版本 2.1.9    ARP\\Machine\\X86\\{GUID}    2.1.9"),
            vec![
                "ACE Studio 版本 2.1.9",
                "ARP\\Machine\\X86\\{GUID}",
                "2.1.9"
            ]
        );
    }

    #[test]
    fn parses_chinese_winget_list() {
        let sample = "\
名称                  ID                 版本      可用      源
----------------------------------------------------------------------
7-Zip 24.09 (x64)     7zip.7zip          24.09     26.07     winget
AccuPOSE Plug-in       ARP\\Machine\\X86\\{GUID}   1.05.1816.1
123云盘                123.123pan         3.2.6.0              winget
";
        let rows = parse_list(sample);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].name, "7-Zip 24.09 (x64)");
        assert_eq!(rows[0].id, "7zip.7zip");
        assert_eq!(rows[0].available.as_deref(), Some("26.07"));
        assert_eq!(rows[0].source.as_deref(), Some("winget"));
        assert_eq!(rows[1].available, None);
        assert_eq!(rows[1].source, None);
        assert_eq!(rows[2].version.as_deref(), Some("3.2.6.0"));
        assert_eq!(rows[2].source.as_deref(), Some("winget"));
    }

    #[test]
    fn parses_english_winget_list() {
        let sample = "\
Name               Id             Version   Available  Source
----------------------------------------------------------------
Mozilla Firefox    Mozilla.Firefox  129.0     130.0      winget
Some App           Some.App        1.0.0
";
        let rows = parse_list(sample);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].available.as_deref(), Some("130.0"));
        assert_eq!(rows[1].source, None);
    }

    #[test]
    fn decodes_utf16_and_utf8() {
        let utf16: Vec<u8> = "名称"
            .encode_utf16()
            .flat_map(|unit| unit.to_le_bytes())
            .collect();
        assert_eq!(decode_output(&utf16), "名称");
        assert_eq!(decode_output("名称".as_bytes()), "名称");
    }
}
