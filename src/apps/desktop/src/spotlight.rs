//! Spotlight 全局搜索。
//!
//! 查询源：计算器 / 开始菜单应用 / 打开窗口 / 系统设置页 / 常用目录文件 / 网页搜索；
//! 排序：前缀匹配 > 子串 > 模糊子序列，叠加使用频率加权。
//! 热键：Windows 侧 Win32 `RegisterHotKey` 全局监听（默认 Alt+Space，可改键/关闭），
//! 触发后 emit `desktop://spotlight-toggle` 给 overlay 面板。
//! 非 Windows 侧热键线程为空实现，查询接口仍可用。

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const HOTKEY_PREF_KEY: &str = "desktop.hotkeys.spotlight";
const USAGE_PREF_KEY: &str = "desktop.spotlight.usage";
const WEB_ENGINE_PREF_KEY: &str = "desktop.spotlight.webEngine";
const DEFAULT_HOTKEY: &str = "Alt+Space";
const HOTKEY_ID: i32 = 0x0A00;

static HOTKEY_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static HOTKEY_SPEC: Mutex<String> = Mutex::new(String::new());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotlightItem {
    pub id: String,
    /// calc | app | window | setting | file | web
    pub group: String,
    pub title: String,
    pub subtitle: String,
    /// 图标来源路径（exe / 快捷方式），前端按需取图标
    pub icon_path: Option<String>,
    /// launch（payload=LaunchTarget JSON）| activate_window（hwnd）| open_url | open_path | copy
    pub action: String,
    pub payload: String,
    pub score: i32,
}

// ============ 匹配与排序 ============

fn match_score(text: &str, query: &str) -> Option<i32> {
    let haystack = text.to_lowercase();
    let needle = query.to_lowercase();
    if needle.is_empty() {
        return None;
    }
    if haystack.starts_with(&needle) {
        return Some(100);
    }
    if let Some(index) = haystack.find(&needle) {
        // 词边界匹配（空格/连字符/下划线之后）加分
        let boundary = haystack[..index]
            .chars()
            .last()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        return Some(if boundary { 75 } else { 60 });
    }
    // 模糊子序列
    let mut chars = haystack.chars();
    let mut matched = 0;
    for target in needle.chars() {
        if chars.by_ref().any(|c| c == target) {
            matched += 1;
        } else {
            return None;
        }
    }
    if matched == needle.chars().count() {
        Some(30)
    } else {
        None
    }
}

fn group_rank(group: &str) -> u8 {
    match group {
        "calc" => 0,
        "app" => 1,
        "window" => 2,
        "setting" => 3,
        "file" => 4,
        _ => 5,
    }
}

// ============ 计算器（安全递归下降，仅算术） ============

struct ExprParser<'a> {
    tokens: &'a [char],
    pos: usize,
}

impl<'a> ExprParser<'a> {
    fn peek(&self) -> Option<char> {
        self.tokens.get(self.pos).copied()
    }

    fn parse_expr(&mut self) -> Option<f64> {
        let mut value = self.parse_term()?;
        while let Some(op @ ('+' | '-')) = self.peek() {
            self.pos += 1;
            let rhs = self.parse_term()?;
            value = if op == '+' { value + rhs } else { value - rhs };
        }
        Some(value)
    }

    fn parse_term(&mut self) -> Option<f64> {
        let mut value = self.parse_power()?;
        while let Some(op @ ('*' | '/' | '%')) = self.peek() {
            self.pos += 1;
            let rhs = self.parse_power()?;
            value = match op {
                '*' => value * rhs,
                '/' => value / rhs,
                _ => value % rhs,
            };
        }
        Some(value)
    }

    fn parse_power(&mut self) -> Option<f64> {
        let base = self.parse_unary()?;
        if self.peek() == Some('^') {
            self.pos += 1;
            let exponent = self.parse_power()?;
            return Some(base.powf(exponent));
        }
        Some(base)
    }

    fn parse_unary(&mut self) -> Option<f64> {
        if self.peek() == Some('-') {
            self.pos += 1;
            return Some(-self.parse_unary()?);
        }
        if self.peek() == Some('+') {
            self.pos += 1;
            return self.parse_unary();
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> Option<f64> {
        match self.peek()? {
            '(' => {
                self.pos += 1;
                let value = self.parse_expr()?;
                if self.peek() != Some(')') {
                    return None;
                }
                self.pos += 1;
                Some(value)
            }
            c if c.is_ascii_digit() || c == '.' => {
                let start = self.pos;
                while matches!(self.peek(), Some(ch) if ch.is_ascii_digit() || ch == '.') {
                    self.pos += 1;
                }
                let text: String = self.tokens[start..self.pos].iter().collect();
                text.parse::<f64>().ok()
            }
            _ => None,
        }
    }
}

fn try_calculate(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || !trimmed.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_digit() || "+-*/%^(). ".contains(c))
    {
        return None;
    }
    if !trimmed.chars().any(|c| "+-*/%^".contains(c)) {
        return None;
    }
    let tokens: Vec<char> = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    let mut parser = ExprParser {
        tokens: &tokens,
        pos: 0,
    };
    let value = parser.parse_expr()?;
    if parser.pos != tokens.len() || !value.is_finite() {
        return None;
    }
    let text = if (value - value.round()).abs() < 1e-9 && value.abs() < 1e15 {
        format!("{}", value.round() as i64)
    } else {
        let formatted = format!("{value:.10}");
        formatted
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    };
    Some(text)
}

// ============ 查询源 ============

fn settings_page_item(query: &str) -> Option<SpotlightItem> {
    const PAGES: &[(&str, &str, &str)] = &[
        (
            "显示设置 Display",
            "display resolution brightness 显示 分辨率 亮度 缩放",
            "ms-settings:display",
        ),
        (
            "声音 Sound",
            "sound volume audio 声音 音量",
            "ms-settings:sound",
        ),
        (
            "网络 Network",
            "network wifi ethernet vpn 网络 无线 以太网",
            "ms-settings:network",
        ),
        ("蓝牙 Bluetooth", "bluetooth 蓝牙", "ms-settings:bluetooth"),
        (
            "应用 Apps",
            "apps installed uninstall 应用 已安装 卸载",
            "ms-settings:appsfeatures",
        ),
        (
            "电源与睡眠 Power",
            "power sleep battery 电源 睡眠 电池",
            "ms-settings:powersleep",
        ),
        (
            "存储 Storage",
            "storage disk 存储 磁盘",
            "ms-settings:storagesense",
        ),
        (
            "个性化 Personalization",
            "personalization theme wallpaper background 个性化 主题 壁纸",
            "ms-settings:personalization",
        ),
        (
            "鼠标 Mouse",
            "mouse touchpad cursor 鼠标 触控板 光标",
            "ms-settings:mousetouchpad",
        ),
        (
            "Windows 更新 Update",
            "windows update 更新 补丁",
            "ms-settings:windowsupdate",
        ),
        (
            "日期与时间 Date & time",
            "date time language region 日期 时间 语言 区域",
            "ms-settings:dateandtime",
        ),
        ("隐私 Privacy", "privacy 隐私 权限", "ms-settings:privacy"),
    ];
    let mut best: Option<(&str, &str, &str, i32)> = None;
    for (title, keywords, uri) in PAGES {
        let score = match_score(title, query)
            .into_iter()
            .chain(match_score(keywords, query))
            .max();
        if let Some(score) = score {
            if best
                .map(|(_, _, _, current)| score > current)
                .unwrap_or(true)
            {
                best = Some((title, keywords, uri, score));
            }
        }
    }
    best.map(|(title, _, uri, score)| SpotlightItem {
        id: format!("setting:{uri}"),
        group: "setting".into(),
        title: title.to_string(),
        subtitle: uri.to_string(),
        icon_path: None,
        action: "open_url".into(),
        payload: uri.to_string(),
        score,
    })
}

fn collect_file_items(query: &str, out: &mut Vec<SpotlightItem>, limit: usize) {
    let roots: Vec<(&str, std::path::PathBuf)> = [
        ("桌面", dirs::desktop_dir()),
        ("下载", dirs::download_dir()),
        ("文档", dirs::document_dir()),
    ]
    .into_iter()
    .filter_map(|(label, dir)| dir.map(|path| (label, path)))
    .collect();
    let mut found = 0usize;
    for (label, root) in roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        let mut scanned = 0usize;
        for entry in entries.flatten() {
            scanned += 1;
            if scanned > 600 {
                break;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Some(score) = match_score(&name, query) else {
                continue;
            };
            let path = entry.path().to_string_lossy().to_string();
            out.push(SpotlightItem {
                id: format!("file:{path}"),
                group: "file".into(),
                title: name,
                subtitle: format!("{label} · {path}"),
                icon_path: None,
                action: "open_path".into(),
                payload: path,
                score,
            });
            found += 1;
            if found >= limit {
                return;
            }
        }
    }
}

fn web_search_item(query: &str, engine: &str) -> Option<SpotlightItem> {
    let encoded = urlencoding::encode(query.trim());
    let (label, url) = match engine {
        "baidu" => ("百度", format!("https://www.baidu.com/s?wd={encoded}")),
        "google" => (
            "Google",
            format!("https://www.google.com/search?q={encoded}"),
        ),
        _ => ("Bing", format!("https://www.bing.com/search?q={encoded}")),
    };
    Some(SpotlightItem {
        id: format!("web:{engine}:{encoded}"),
        group: "web".into(),
        title: format!("在 {label} 搜索 “{}”", query.trim()),
        subtitle: url.clone(),
        icon_path: None,
        action: "open_url".into(),
        payload: url,
        score: 10,
    })
}

async fn load_usage() -> HashMap<String, u32> {
    let Some(raw) = crate::kv_store::pref_get_value(USAGE_PREF_KEY).await else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, u32>>(&raw).unwrap_or_default()
}

/// Spotlight 查询：返回按分组 + 分数排序的候选条目。
#[tauri::command]
pub async fn spotlight_query(query: String) -> Result<Vec<SpotlightItem>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut items: Vec<SpotlightItem> = Vec::new();

    // 计算器优先
    if let Some(result) = try_calculate(trimmed) {
        items.push(SpotlightItem {
            id: format!("calc:{trimmed}"),
            group: "calc".into(),
            title: result.clone(),
            subtitle: trimmed.to_string(),
            icon_path: None,
            action: "copy".into(),
            payload: result,
            score: 200,
        });
    }

    // 开始菜单应用（复用 Dock 的 LaunchTarget 目录与启动链路）
    if let Ok(apps) = crate::dock::dock_list_apps().await {
        for app in apps {
            let Some(score) = match_score(&app.label, trimmed) else {
                continue;
            };
            let Ok(payload) = serde_json::to_string(&app) else {
                continue;
            };
            let icon_path = app
                .path
                .clone()
                .filter(|path| !path.to_lowercase().ends_with(".lnk"));
            items.push(SpotlightItem {
                id: format!("app:{}", app.id),
                group: "app".into(),
                title: app.label.clone(),
                subtitle: app.source.clone(),
                icon_path,
                action: "launch".into(),
                payload,
                score,
            });
        }
    }

    // 打开中的窗口
    if let Ok(windows) = crate::dock::dock_list_windows().await {
        for window in windows {
            let title = if window.title.trim().is_empty() {
                window.display_name.clone()
            } else {
                window.title.clone()
            };
            let Some(score) =
                match_score(&title, trimmed).or_else(|| match_score(&window.display_name, trimmed))
            else {
                continue;
            };
            items.push(SpotlightItem {
                id: format!("window:{}", window.hwnd),
                group: "window".into(),
                title,
                subtitle: format!(
                    "{}{}",
                    window.display_name,
                    if window.is_minimized {
                        " · 已最小化"
                    } else {
                        ""
                    }
                ),
                icon_path: window.exe_path.clone(),
                action: "activate_window".into(),
                payload: window.hwnd.clone(),
                score,
            });
        }
    }

    if let Some(item) = settings_page_item(trimmed) {
        items.push(item);
    }

    collect_file_items(trimmed, &mut items, 8);

    let engine = crate::kv_store::pref_get_value(WEB_ENGINE_PREF_KEY)
        .await
        .unwrap_or_else(|| "bing".to_string());
    if let Some(item) = web_search_item(trimmed, &engine) {
        items.push(item);
    }

    // 使用频率加权
    let usage = load_usage().await;
    for item in &mut items {
        if let Some(count) = usage.get(&item.id) {
            item.score += (*count).min(20) as i32 * 3;
        }
    }

    items.sort_by(|a, b| {
        group_rank(&a.group)
            .cmp(&group_rank(&b.group))
            .then_with(|| b.score.cmp(&a.score))
            .then_with(|| a.title.cmp(&b.title))
    });
    // 每个分组最多保留合理条数，避免结果列表过长
    let mut counts: HashMap<String, usize> = HashMap::new();
    items.retain(|item| {
        let count = counts.entry(item.group.clone()).or_insert(0);
        *count += 1;
        *count
            <= if item.group == "app" || item.group == "file" {
                8
            } else {
                5
            }
    });
    Ok(items)
}

/// 记录一次使用（用于排序频率加权）。
#[tauri::command]
pub async fn spotlight_record_usage(id: String) -> Result<(), String> {
    let mut usage = load_usage().await;
    let entry = usage.entry(id).or_insert(0);
    *entry = entry.saturating_add(1);
    if let Ok(raw) = serde_json::to_string(&usage) {
        crate::kv_store::pref_set_value(USAGE_PREF_KEY, &raw).await?;
    }
    Ok(())
}

// ============ 全局热键 ============

/// 解析热键描述（如 `Alt+Space`、`Ctrl+Shift+Space`）为 (Win32 modifier 位, 虚拟键码)。
fn parse_hotkey(spec: &str) -> Option<(u32, u32)> {
    let mut mods = 0u32;
    let mut key: Option<u32> = None;
    for part in spec.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        let lower = part.to_ascii_lowercase();
        match lower.as_str() {
            "alt" => mods |= 0x1,
            "ctrl" | "control" => mods |= 0x2,
            "shift" => mods |= 0x4,
            "win" | "super" | "meta" => mods |= 0x8,
            other => {
                let vk = match other {
                    "space" => 0x20,
                    "enter" | "return" => 0x0D,
                    "tab" => 0x09,
                    "esc" | "escape" => 0x1B,
                    _ if other.len() == 1 => other.chars().next()?.to_ascii_uppercase() as u32,
                    _ if other.starts_with('f') => other[1..]
                        .parse::<u32>()
                        .ok()
                        .filter(|n| (1..=12).contains(n))
                        .map(|n| 0x70 + n - 1)?,
                    _ => return None,
                };
                key = Some(vk);
            }
        }
    }
    Some((mods, key?))
}

fn normalize_spec(spec: &str) -> Result<String, String> {
    let trimmed = spec.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("off")
        || trimmed.eq_ignore_ascii_case("none")
    {
        return Ok("off".into());
    }
    if parse_hotkey(trimmed).is_none() {
        return Err(format!("无法识别的热键：{spec}"));
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
pub async fn spotlight_get_hotkey() -> Result<String, String> {
    Ok(crate::kv_store::pref_get_value(HOTKEY_PREF_KEY)
        .await
        .unwrap_or_else(|| DEFAULT_HOTKEY.to_string()))
}

#[tauri::command]
pub async fn spotlight_set_hotkey(spec: String, app: AppHandle) -> Result<(), String> {
    let normalized = normalize_spec(&spec)?;
    crate::kv_store::pref_set_value(HOTKEY_PREF_KEY, &normalized).await?;
    if let Ok(mut guard) = HOTKEY_SPEC.lock() {
        *guard = normalized.clone();
    }
    let _ = app.emit("desktop://hotkey-changed", &normalized);
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn spawn_hotkey_thread(app: AppHandle) {
    use std::time::Duration;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT, MOD_WIN, VK_D, VK_E,
    };
    use windows::Win32::UI::WindowsAndMessaging::{PeekMessageW, MSG, PM_REMOVE, WM_HOTKEY};

    std::thread::spawn(move || {
        let initial = tauri::async_runtime::block_on(async {
            crate::kv_store::pref_get_value(HOTKEY_PREF_KEY).await
        })
        .unwrap_or_else(|| DEFAULT_HOTKEY.to_string());
        if let Ok(mut guard) = HOTKEY_SPEC.lock() {
            *guard = initial;
        }
        let thread_id = unsafe { GetCurrentThreadId() };
        HOTKEY_THREAD_ID.store(thread_id, Ordering::SeqCst);
        const FILES: i32 = HOTKEY_ID + 1;
        const DESKTOP: i32 = HOTKEY_ID + 2;
        if crate::taskbar::standalone() {
            for (id, key) in [(FILES, VK_E), (DESKTOP, VK_D)] {
                if let Err(error) =
                    unsafe { RegisterHotKey(None, id, MOD_WIN | MOD_NOREPEAT, u32::from(key.0)) }
                {
                    log::warn!("[shell] hotkey {id} unavailable: {error}");
                }
            }
        }

        let mut current = String::new();
        loop {
            let desired = HOTKEY_SPEC
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_else(|_| "off".into());
            if desired != current {
                let _ = unsafe { UnregisterHotKey(None, HOTKEY_ID) };
                current = desired;
                if !current.eq_ignore_ascii_case("off") {
                    if let Some((mods, vk)) = parse_hotkey(&current) {
                        let flags = HOT_KEY_MODIFIERS(mods | MOD_NOREPEAT.0);
                        if let Err(error) = unsafe { RegisterHotKey(None, HOTKEY_ID, flags, vk) } {
                            log::warn!(
                                "spotlight hotkey register failed: {current}: {error}（可能被其它程序占用）"
                            );
                        }
                    }
                }
            }
            let mut msg = MSG::default();
            while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
                if msg.message == WM_HOTKEY {
                    let event = match msg.wParam.0 as i32 {
                        HOTKEY_ID => "desktop://spotlight-toggle",
                        FILES => "desktop://open-files",
                        DESKTOP => "desktop://show-desktop",
                        _ => continue,
                    };
                    let _ = app.emit(event, ());
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn spawn_hotkey_thread(_app: AppHandle) {}
