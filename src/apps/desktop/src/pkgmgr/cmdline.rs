//! 命令行字符串解析（纯 Rust，跨平台可测）：把注册表里的卸载命令串拆成
//! `(program, args)`，不经过 shell。

use std::path::Path;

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
