//! Windows 卸载执行：解析卸载目标、构造命令（winget / MSI / exe / rundll32）、
//! 执行（普通 spawn 或 UAC `runas` 提权）。
//!
//! 安全约束：
//! - 绝不经过 `cmd /c` 或 shell 拼接：命令串先解析成 `(program, args)` 再以参数数组执行；
//! - MSI 只接受合法 GUID；机器级（HKLM）条目走 `runas` 提权（UAC 弹窗由用户确认）；
//! - 操作可取消、带超时；取消/超时会结束子进程。

use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::process::Command;

use super::ops::ExecOutcome;
use super::registry_win;
use super::winget;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const OPERATION_TIMEOUT_SECS: u64 = 600;
const CANCEL_POLL_MS: u64 = 200;

/// 解析后的卸载目标（从注册表或 winget 包 id 还原）。
#[derive(Debug, Clone)]
pub(crate) struct ResolvedTarget {
    pub scope: String,
    pub winget_id: Option<String>,
    pub quiet: Option<String>,
    pub uninstall: Option<String>,
}

/// 计划执行的卸载命令。
#[derive(Debug, Clone)]
pub(crate) struct PlannedCommand {
    pub program: String,
    pub args: Vec<String>,
    pub elevate: bool,
    pub preview: String,
}

/// 按包 id 还原卸载目标：`winget:<id>` 直接走 winget；`reg:<scope>:<arch>:<key>`
/// 重新枚举注册表拿到最新的卸载命令（避免使用过期缓存）。
pub(crate) fn resolve(package_id: &str) -> Result<ResolvedTarget, String> {
    if let Some(winget_id) = package_id.strip_prefix("winget:") {
        if winget_id.is_empty() {
            return Err("无效的 winget 包 id".to_string());
        }
        return Ok(ResolvedTarget {
            scope: "unknown".to_string(),
            winget_id: Some(winget_id.to_string()),
            quiet: None,
            uninstall: None,
        });
    }
    if !package_id.starts_with("reg:") {
        return Err(format!("未知的软件 id：{package_id}"));
    }
    let entry = registry_win::enumerate()
        .into_iter()
        .find(|app| format!("reg:{}:{}:{}", app.scope, app.arch, app.key_name) == package_id)
        .ok_or_else(|| format!("未在注册表中找到该软件（可能已被卸载）：{package_id}"))?;
    Ok(ResolvedTarget {
        scope: entry.scope.to_string(),
        winget_id: None,
        quiet: entry.quiet_uninstall_string,
        uninstall: entry.uninstall_string,
    })
}

/// 构造卸载命令：winget 优先 → MSI 静默化 → 通用 exe / rundll32。
pub(crate) fn plan(
    target: &ResolvedTarget,
    winget_id: Option<&str>,
    use_winget: bool,
    mode: &str,
) -> Result<PlannedCommand, String> {
    let silent = mode != "interactive";
    if use_winget {
        let id = winget_id.ok_or_else(|| "缺少 winget 包 id".to_string())?;
        let exe = winget::find_winget()
            .ok_or_else(|| "未检测到 winget，无法通过 winget 卸载".to_string())?;
        let mut args = vec![
            "uninstall".to_string(),
            "--id".to_string(),
            id.to_string(),
            "--exact".to_string(),
            "--disable-interactivity".to_string(),
            "--accept-source-agreements".to_string(),
        ];
        if silent {
            args.push("--silent".to_string());
        }
        let preview = format!("winget {}", args.join(" "));
        return Ok(PlannedCommand {
            program: exe.display().to_string(),
            args,
            elevate: false,
            preview,
        });
    }

    let raw = if silent {
        target.quiet.clone().or_else(|| target.uninstall.clone())
    } else {
        target.uninstall.clone().or_else(|| target.quiet.clone())
    }
    .filter(|value| !value.trim().is_empty())
    .ok_or_else(|| "该软件没有可用的卸载命令".to_string())?;

    if let Some(guid) = parse_msi_guid(&raw) {
        let mut args = vec!["/x".to_string(), guid];
        if silent {
            args.push("/qn".to_string());
            args.push("/norestart".to_string());
        }
        let preview = format!("msiexec {}", args.join(" "));
        return Ok(PlannedCommand {
            program: "msiexec.exe".to_string(),
            args,
            // 交互式 MSI 由 Windows Installer 自己弹 UAC；静默机器级卸载需 runas 提权。
            elevate: silent && target.scope == "machine",
            preview,
        });
    }

    let (program, args) = parse_command_line(&raw).ok_or_else(|| "无法解析卸载命令".to_string())?;
    Ok(PlannedCommand {
        elevate: target.scope == "machine",
        program,
        args,
        preview: raw.trim().to_string(),
    })
}

/// 识别 `MsiExec.exe /I{GUID}`、`/X{GUID}` 形式的 MSI 卸载命令，返回 GUID。
pub(crate) fn parse_msi_guid(raw: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    if !lower.contains("msiexec") {
        return None;
    }
    let start = raw.find('{')?;
    let end = raw[start..].find('}')? + start;
    let guid = &raw[start..=end];
    let valid = guid.len() == 38
        && guid.chars().enumerate().all(|(idx, ch)| match idx {
            0 => ch == '{',
            37 => ch == '}',
            9 | 14 | 19 | 24 => ch == '-',
            _ => ch.is_ascii_hexdigit(),
        });
    valid.then(|| guid.to_string())
}

/// 把命令行字符串解析成 `(program, args)`：支持引号路径、无引号含空格路径（取最长存在前缀）。
pub(crate) fn parse_command_line(raw: &str) -> Option<(String, Vec<String>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let (program, remainder) = match rest.split_once('"') {
            Some((program, remainder)) => (program, remainder),
            None => (rest, ""),
        };
        if program.is_empty() {
            return None;
        }
        return Some((program.to_string(), split_args(remainder)));
    }
    let mut best: Option<(usize, &str)> = None;
    for (idx, ch) in trimmed.char_indices() {
        if ch == ' ' || ch == '\t' {
            let candidate = &trimmed[..idx];
            if !candidate.is_empty() && Path::new(candidate).is_file() {
                best = Some((idx, candidate));
            }
        }
    }
    if let Some((idx, program)) = best {
        return Some((program.to_string(), split_args(&trimmed[idx..])));
    }
    match trimmed.find([' ', '\t']) {
        Some(idx) => {
            let program = trimmed[..idx].trim();
            if program.is_empty() {
                None
            } else {
                Some((program.to_string(), split_args(&trimmed[idx..])))
            }
        }
        None => Some((trimmed.to_string(), Vec::new())),
    }
}

fn split_args(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut has_token = false;
    for ch in input.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                has_token = true;
            }
            c if c.is_whitespace() && !in_quotes => {
                if has_token {
                    args.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            c => {
                current.push(c);
                has_token = true;
            }
        }
    }
    if has_token {
        args.push(current);
    }
    args
}

fn join_args(args: &[String]) -> String {
    args.iter()
        .map(|arg| {
            if arg.contains(' ') || arg.contains('\t') {
                format!("\"{arg}\"")
            } else {
                arg.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_success_code(code: Option<i32>) -> bool {
    // 0 = 成功；3010 = 成功但需重启；1641 = 卸载成功并已发起重启
    matches!(code, Some(0) | Some(3010) | Some(1641))
}

fn tail_text(text: &str) -> Option<String> {
    let line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let truncated: String = line.chars().take(300).collect();
    Some(truncated)
}

/// 执行计划命令（带超时与取消）。
pub(crate) async fn run(plan: PlannedCommand, cancel: &Arc<AtomicBool>) -> ExecOutcome {
    if cancel.load(Ordering::SeqCst) {
        return ExecOutcome::Cancelled {
            command_preview: Some(plan.preview),
        };
    }
    if plan.elevate {
        let preview = plan.preview.clone();
        let cancel_flag = cancel.clone();
        let result = tokio::task::spawn_blocking(move || run_elevated(&plan, &cancel_flag)).await;
        return match result {
            Ok(Ok(ElevatedWait::Exited(code))) => finish(preview, code),
            Ok(Ok(ElevatedWait::Cancelled)) => ExecOutcome::Cancelled {
                command_preview: Some(preview),
            },
            Ok(Err(error)) => ExecOutcome::Failed {
                exit_code: None,
                error,
                command_preview: Some(preview),
            },
            Err(error) => ExecOutcome::Failed {
                exit_code: None,
                error: format!("提权卸载任务失败: {error}"),
                command_preview: Some(preview),
            },
        };
    }

    let preview = plan.preview.clone();
    let mut cmd = Command::new(&plan.program);
    cmd.args(&plan.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            let message = if error.kind() == std::io::ErrorKind::NotFound {
                format!(
                    "找不到卸载程序（文件可能已被移除，注册表项可能已失效）：{}",
                    plan.program
                )
            } else {
                format!("启动卸载程序失败: {error}")
            };
            return ExecOutcome::Failed {
                exit_code: None,
                error: message,
                command_preview: Some(preview),
            };
        }
    };
    let wait_future = child.wait_with_output();
    tokio::pin!(wait_future);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(OPERATION_TIMEOUT_SECS);
    loop {
        tokio::select! {
            result = &mut wait_future => {
                return match result {
                    Ok(output) => {
                        let code = output.status.code();
                        if is_success_code(code) {
                            ExecOutcome::Succeeded { exit_code: code, command_preview: preview }
                        } else {
                            let stdout = winget::decode_output(&output.stdout);
                            let stderr = winget::decode_output(&output.stderr);
                            let detail = tail_text(&stderr).or_else(|| tail_text(&stdout)).unwrap_or_default();
                            let error = if detail.is_empty() {
                                format!("卸载程序退出码 {}", code.unwrap_or(-1))
                            } else {
                                format!("卸载程序退出码 {}：{}", code.unwrap_or(-1), detail)
                            };
                            ExecOutcome::Failed { exit_code: code, error, command_preview: Some(preview) }
                        }
                    }
                    Err(error) => ExecOutcome::Failed {
                        exit_code: None,
                        error: format!("等待卸载程序失败: {error}"),
                        command_preview: Some(preview),
                    },
                };
            }
            _ = tokio::time::sleep(Duration::from_millis(CANCEL_POLL_MS)) => {
                if cancel.load(Ordering::SeqCst) {
                    return ExecOutcome::Cancelled { command_preview: Some(preview) };
                }
                if tokio::time::Instant::now() >= deadline {
                    return ExecOutcome::Failed {
                        exit_code: None,
                        error: format!("卸载超时（{OPERATION_TIMEOUT_SECS} 秒）"),
                        command_preview: Some(preview),
                    };
                }
            }
        }
    }
}

fn finish(preview: String, code: Option<i32>) -> ExecOutcome {
    if is_success_code(code) {
        ExecOutcome::Succeeded {
            exit_code: code,
            command_preview: preview,
        }
    } else {
        ExecOutcome::Failed {
            exit_code: code,
            error: format!("卸载程序退出码 {}", code.unwrap_or(-1)),
            command_preview: Some(preview),
        }
    }
}

enum ElevatedWait {
    Exited(Option<i32>),
    Cancelled,
}

/// 以 `runas`（UAC 提权）运行命令并等待退出；期间轮询取消标记。
fn run_elevated(plan: &PlannedCommand, cancel: &AtomicBool) -> Result<ElevatedWait, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, TerminateProcess, WaitForSingleObject,
    };
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let wide = |text: &str| -> Vec<u16> {
        OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let verb = wide("runas");
    let file = wide(&plan.program);
    let params = wide(&join_args(&plan.args));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: 指向的 UTF-16 缓冲区在调用期间保持存活。
    if let Err(error) = unsafe { ShellExecuteExW(&mut info) } {
        // HRESULT_FROM_WIN32(ERROR_CANCELLED)：用户取消了 UAC 弹窗。
        if error.code().0 as u32 == 0x8007_04C7 {
            return Err("已取消管理员授权（UAC）".to_string());
        }
        // HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)：卸载程序文件已不存在。
        if error.code().0 as u32 == 0x8007_0002 {
            return Err(format!(
                "找不到卸载程序（文件可能已被移除，注册表项可能已失效）：{}",
                plan.program
            ));
        }
        return Err(format!("启动提权卸载失败: {error}"));
    }
    if info.hProcess.0.is_null() {
        return Ok(ElevatedWait::Exited(None));
    }
    loop {
        // SAFETY: hProcess 是 ShellExecuteExW 返回的有效进程句柄。
        let waited = unsafe { WaitForSingleObject(info.hProcess, CANCEL_POLL_MS as u32) };
        if waited == WAIT_OBJECT_0 {
            let mut exit_code: u32 = 0;
            let result = unsafe { GetExitCodeProcess(info.hProcess, &mut exit_code) };
            let _ = unsafe { CloseHandle(info.hProcess) };
            result.map_err(|error| format!("读取卸载进程退出码失败: {error}"))?;
            return Ok(ElevatedWait::Exited(Some(exit_code as i32)));
        }
        if cancel.load(Ordering::SeqCst) {
            let _ = unsafe { TerminateProcess(info.hProcess, 1) };
            let _ = unsafe { CloseHandle(info.hProcess) };
            return Ok(ElevatedWait::Cancelled);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_msi_guid_commands() {
        let guid = "{12345678-1234-5678-9ABC-DEF012345678}";
        assert_eq!(
            parse_msi_guid(&format!("MsiExec.exe /I{guid}")),
            Some(guid.to_string())
        );
        assert_eq!(
            parse_msi_guid(&format!("msiexec /x {guid} /qn")),
            Some(guid.to_string())
        );
        assert_eq!(parse_msi_guid(r"C:\App\uninst.exe /S"), None);
        assert_eq!(parse_msi_guid("MsiExec.exe /I{not-a-guid}"), None);
    }

    #[test]
    fn parses_quoted_and_unquoted_commands() {
        let (program, args) =
            parse_command_line(r#""C:\Program Files\App\uninst.exe" /S /NORESTART"#).unwrap();
        assert_eq!(program, r"C:\Program Files\App\uninst.exe");
        assert_eq!(args, vec!["/S", "/NORESTART"]);

        let (program, args) =
            parse_command_line("MsiExec.exe /X{12345678-1234-5678-9ABC-DEF012345678}").unwrap();
        assert_eq!(program, "MsiExec.exe");
        assert_eq!(args, vec!["/X{12345678-1234-5678-9ABC-DEF012345678}"]);

        assert_eq!(parse_command_line("   "), None);
    }

    #[test]
    fn plans_msi_silent_with_elevation() {
        let target = ResolvedTarget {
            scope: "machine".to_string(),
            winget_id: None,
            quiet: None,
            uninstall: Some("MsiExec.exe /I{12345678-1234-5678-9ABC-DEF012345678}".to_string()),
        };
        let plan = plan(&target, None, false, "silent").unwrap();
        assert_eq!(plan.program, "msiexec.exe");
        assert_eq!(
            plan.args,
            vec![
                "/x",
                "{12345678-1234-5678-9ABC-DEF012345678}",
                "/qn",
                "/norestart"
            ]
        );
        assert!(plan.elevate);
    }

    #[test]
    fn prefers_quiet_string_in_silent_mode() {
        let target = ResolvedTarget {
            scope: "user".to_string(),
            winget_id: None,
            quiet: Some(r#""C:\App\uninst.exe" /quiet"#.to_string()),
            uninstall: Some(r#""C:\App\uninst.exe""#.to_string()),
        };
        let plan = plan(&target, None, false, "silent").unwrap();
        assert_eq!(plan.program, r"C:\App\uninst.exe");
        assert_eq!(plan.args, vec!["/quiet"]);
        assert!(!plan.elevate);
    }
}
