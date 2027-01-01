//! FluidCursor 风格流体光标配置模型（Rust 复刻自 lyfiiu/FluidCursor，MIT）。
//!
//! 字段名与上游 `config.json` 对齐（camelCase），预设模板与主题解析逐项移植自
//! 上游 `config.cpp` 的 `MakePresetTemplate` / `AppConfig::ResolveTheme`。

use serde::{Deserialize, Serialize};

/// 视觉预设。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Preset {
    /// 极简雾银：半透明银白，干净彗尾。
    Mist,
    /// 冰蓝流光：Skydive 冰蓝光晕 + 全特效。
    Skydive,
    /// 墨曜高反差：深墨描边 + 纯白轮廓。
    Obsidian,
    /// 霓虹流体：虹彩流涡拖尾 + 折纸纸飞机。
    #[serde(rename = "fluid")]
    Fluid,
    /// 黑白自适应：实时背景反色高对比指针。
    #[default]
    Invert,
    /// 自定义（颜色等被手动改过后）。
    Custom,
}

impl Preset {
    pub fn as_key(self) -> &'static str {
        match self {
            Self::Mist => "mist",
            Self::Skydive => "skydive",
            Self::Obsidian => "obsidian",
            Self::Fluid => "fluid",
            Self::Invert => "invert",
            Self::Custom => "custom",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "mist" => Some(Self::Mist),
            "skydive" => Some(Self::Skydive),
            "obsidian" => Some(Self::Obsidian),
            "fluid" => Some(Self::Fluid),
            "invert" => Some(Self::Invert),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }
}

/// 指针造型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CursorStyle {
    /// 招牌圆润无柄飞镖。
    #[default]
    Skydive,
    /// 经典带柄箭头。
    Classic,
    /// osu! 风格发光圆环 + 中心点。
    Osu,
    /// 极简光球，高速拉成彗尾。
    Dot,
    /// 折纸纸飞机。
    Paperplane,
    /// 闪电指针。
    Lightning,
    /// 保留系统原生指针，只叠加流体拖尾。
    Native,
}

impl CursorStyle {
    pub fn as_id(self) -> i32 {
        match self {
            Self::Skydive => 0,
            Self::Classic => 1,
            Self::Osu => 2,
            Self::Dot => 3,
            Self::Paperplane => 4,
            Self::Lightning => 5,
            Self::Native => 6,
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "skydive" => Some(Self::Skydive),
            "classic" => Some(Self::Classic),
            "osu" => Some(Self::Osu),
            "dot" => Some(Self::Dot),
            "paperplane" => Some(Self::Paperplane),
            "lightning" => Some(Self::Lightning),
            "native" => Some(Self::Native),
            _ => None,
        }
    }
}

/// 拖尾渲染风格。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum TrailStyle {
    /// 无缝收尖液体彗尾。
    #[default]
    Comet,
    /// 强光晕能量飘带。
    Neon,
    /// osu! 风格渐隐光珠。
    Beads,
    /// 极细利落丝带。
    Minimal,
    /// 虹彩流涡飘带。
    Fluid,
}

impl TrailStyle {
    pub fn as_id(self) -> i32 {
        match self {
            Self::Comet => 0,
            Self::Neon => 1,
            Self::Beads => 2,
            Self::Minimal => 3,
            Self::Fluid => 4,
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "comet" => Some(Self::Comet),
            "neon" => Some(Self::Neon),
            "beads" => Some(Self::Beads),
            "minimal" => Some(Self::Minimal),
            "fluid" => Some(Self::Fluid),
            _ => None,
        }
    }
}

/// 形态过渡动画。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MorphAnimation {
    /// 保持指针自身朝向伸缩。
    Grow,
    /// 对齐运动方向并沿曲率回旋（默认）。
    #[default]
    Spin,
}

/// 指针反色模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum InvertMode {
    Off,
    #[default]
    Color,
    Bw,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct ColorRgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl ColorRgba {
    pub const fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }
}

/// 由配置解析出的主题调色（对应上游 `ThemeColors`）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ThemeColors {
    pub arrow_fill: ColorRgba,
    pub arrow_rim: ColorRgba,
    pub arrow_shadow: ColorRgba,
    pub trail_core: ColorRgba,
    pub trail_edge: ColorRgba,
    pub trail_alpha_scale: f32,
    pub glow_boost: f32,
}

/// 用户配置（持久化在 `ui_prefs.json` 的 `desktop.fluid_cursor.config`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FluidCursorConfig {
    /// 客户端总开关（默认关闭，用户显式开启后才启动覆盖层）。
    pub enabled: bool,
    pub preset: Preset,
    /// 配色跟随桌面皮肤（`skin_*` 种子 → 指针填充 / 描边 / 拖尾 / 光晕）。
    pub follow_skin: bool,
    /// 最近一次由前端同步的桌面皮肤种子（hex），供覆盖层脱离前端时也能按主题绘制。
    pub skin_accent: String,
    pub skin_ink: String,
    pub skin_bg: String,
    pub skin_mark: String,
    pub cursor_style: CursorStyle,
    pub trail_style: TrailStyle,
    pub morph_animation: MorphAnimation,
    pub invert_mode: InvertMode,
    /// 是否用透明系统光标替换 16 个标准光标槽位并自绘指针（关闭 = 原生指针 + 仅拖尾）。
    pub hide_system_cursor: bool,
    pub arrow_size: f32,
    pub trail_width: f32,
    pub trail_duration_ms: f32,
    pub trail_opacity: f32,
    pub arrow_opacity: f32,
    pub glow_strength: f32,
    pub glow_width: f32,
    pub shadow_opacity: f32,
    pub shadow_blur: f32,
    pub morph_start_speed: f32,
    pub morph_full_speed: f32,
    pub morph_in_ms: f32,
    pub morph_out_ms: f32,
    pub max_trail_nodes: i32,
    pub enable_trail: bool,
    pub enable_morph: bool,
    pub rainbow_cursor: bool,
    pub breathing_effect: bool,
    pub speed_colors: bool,
    pub slash_effect: bool,
    pub spark_particles: bool,
    pub physics_motion_blur: bool,
    pub click_pulse: bool,
    pub shake_to_locate: bool,
    pub shake_max_scale: f32,
    pub auto_hide_delay_sec: f32,
    pub custom_color: String,
    pub custom_accent: String,
    pub custom_trail_color: String,
}

impl Default for FluidCursorConfig {
    fn default() -> Self {
        let mut cfg = Self {
            enabled: false,
            preset: Preset::Invert,
            follow_skin: true,
            // 默认皮肤「黑曜画廊 · 暗」obsidian-atelier 的种子色（前端就绪后会推送最新皮肤）
            skin_accent: "#e2b76b".to_string(),
            skin_ink: "#f3f1ec".to_string(),
            skin_bg: "#0e0f12".to_string(),
            skin_mark: "#ff6b4a".to_string(),
            cursor_style: CursorStyle::Skydive,
            trail_style: TrailStyle::Minimal,
            morph_animation: MorphAnimation::Spin,
            invert_mode: InvertMode::Color,
            hide_system_cursor: true,
            arrow_size: 22.0,
            trail_width: 16.0,
            trail_duration_ms: 145.0,
            trail_opacity: 0.46,
            arrow_opacity: 0.94,
            glow_strength: 0.14,
            glow_width: 1.0,
            shadow_opacity: 0.30,
            shadow_blur: 1.0,
            morph_start_speed: 260.0,
            morph_full_speed: 1050.0,
            morph_in_ms: 70.0,
            morph_out_ms: 125.0,
            max_trail_nodes: 48,
            enable_trail: true,
            enable_morph: true,
            rainbow_cursor: false,
            breathing_effect: false,
            speed_colors: false,
            slash_effect: false,
            spark_particles: false,
            physics_motion_blur: false,
            click_pulse: true,
            shake_to_locate: false,
            shake_max_scale: 2.6,
            auto_hide_delay_sec: 0.0,
            custom_color: String::new(),
            custom_accent: String::new(),
            custom_trail_color: String::new(),
        };
        cfg.apply_preset(Preset::Invert);
        cfg
    }
}

impl FluidCursorConfig {
    /// 应用内置预设模板（保留 enabled 与 hide_system_cursor 用户选择）。
    pub fn apply_preset(&mut self, preset: Preset) {
        if preset == Preset::Custom {
            self.preset = Preset::Custom;
            return;
        }
        let enabled = self.enabled;
        let hide_system_cursor = self.hide_system_cursor;
        let follow_skin = self.follow_skin;
        self.preset = preset;
        self.enable_trail = true;
        self.enable_morph = true;
        self.breathing_effect = false;
        self.shake_to_locate = false;
        self.shake_max_scale = 2.6;
        self.arrow_opacity = 0.94;
        self.glow_width = 1.0;
        self.shadow_opacity = 0.30;
        self.shadow_blur = 1.0;
        self.morph_full_speed = 1050.0;
        self.rainbow_cursor = false;
        self.physics_motion_blur = false;
        self.click_pulse = true;
        match preset {
            Preset::Mist => {
                self.cursor_style = CursorStyle::Skydive;
                self.trail_style = TrailStyle::Comet;
                self.morph_animation = MorphAnimation::Grow;
                self.invert_mode = InvertMode::Off;
                self.speed_colors = false;
                self.slash_effect = false;
                self.spark_particles = false;
                self.arrow_size = 22.0;
                self.trail_width = 10.5;
                self.trail_duration_ms = 175.0;
                self.trail_opacity = 0.42;
                self.glow_strength = 0.16;
                self.morph_start_speed = 240.0;
                self.morph_full_speed = 1050.0;
                self.morph_in_ms = 75.0;
                self.morph_out_ms = 135.0;
                self.max_trail_nodes = 48;
                self.custom_color = "#E3E8F2".into();
                self.custom_accent = "#333B4D".into();
                self.custom_trail_color = "#A8B2C2".into();
            }
            Preset::Skydive => {
                self.cursor_style = CursorStyle::Skydive;
                self.trail_style = TrailStyle::Comet;
                self.morph_animation = MorphAnimation::Grow;
                self.invert_mode = InvertMode::Off;
                self.speed_colors = true;
                self.slash_effect = true;
                self.spark_particles = true;
                self.arrow_size = 22.0;
                self.trail_width = 11.0;
                self.trail_duration_ms = 185.0;
                self.trail_opacity = 0.48;
                self.glow_strength = 0.42;
                self.morph_start_speed = 220.0;
                self.morph_full_speed = 1050.0;
                self.morph_in_ms = 70.0;
                self.morph_out_ms = 135.0;
                self.max_trail_nodes = 64;
                self.custom_color = "#F2FAFF".into();
                self.custom_accent = "#47A3FA".into();
                self.custom_trail_color = "#B8E3FF".into();
            }
            Preset::Fluid => {
                self.cursor_style = CursorStyle::Paperplane;
                self.trail_style = TrailStyle::Fluid;
                self.morph_animation = MorphAnimation::Spin;
                self.invert_mode = InvertMode::Off;
                self.speed_colors = true;
                self.slash_effect = true;
                self.spark_particles = true;
                self.arrow_size = 24.0;
                self.trail_width = 13.0;
                self.trail_duration_ms = 210.0;
                self.trail_opacity = 0.56;
                self.glow_strength = 0.50;
                self.morph_start_speed = 200.0;
                self.morph_full_speed = 1050.0;
                self.morph_in_ms = 65.0;
                self.morph_out_ms = 145.0;
                self.max_trail_nodes = 80;
                self.custom_color = "#F5F3FF".into();
                self.custom_accent = "#7D5CFF".into();
                self.custom_trail_color = "#66E8FA".into();
            }
            Preset::Obsidian => {
                self.cursor_style = CursorStyle::Classic;
                self.trail_style = TrailStyle::Minimal;
                self.morph_animation = MorphAnimation::Grow;
                self.invert_mode = InvertMode::Off;
                self.speed_colors = false;
                self.slash_effect = false;
                self.spark_particles = false;
                self.arrow_size = 22.0;
                self.trail_width = 8.0;
                self.trail_duration_ms = 145.0;
                self.trail_opacity = 0.46;
                self.glow_strength = 0.14;
                self.morph_start_speed = 260.0;
                self.morph_full_speed = 1050.0;
                self.morph_in_ms = 70.0;
                self.morph_out_ms = 125.0;
                self.max_trail_nodes = 48;
                self.custom_color = "#1F212B".into();
                self.custom_accent = "#FCFCFF".into();
                self.custom_trail_color = "#3D4557".into();
            }
            Preset::Invert | Preset::Custom => {
                self.cursor_style = CursorStyle::Skydive;
                self.trail_style = TrailStyle::Minimal;
                self.morph_animation = MorphAnimation::Spin;
                self.invert_mode = InvertMode::Color;
                self.speed_colors = false;
                self.slash_effect = false;
                self.spark_particles = false;
                self.arrow_size = 22.0;
                self.trail_width = 16.0;
                self.trail_duration_ms = 145.0;
                self.trail_opacity = 0.46;
                self.glow_strength = 0.14;
                self.morph_start_speed = 260.0;
                self.morph_full_speed = 1050.0;
                self.morph_in_ms = 70.0;
                self.morph_out_ms = 125.0;
                self.max_trail_nodes = 48;
                self.custom_color = "#2E3645".into();
                self.custom_accent = "#FFFFFF".into();
                self.custom_trail_color = "#EBF2FF".into();
            }
        }
        self.enabled = enabled;
        self.hide_system_cursor = hide_system_cursor;
        self.follow_skin = follow_skin;
    }

    /// 解析当前缓存桌面皮肤种子色；任一字段非法时返回 None。
    pub fn skin_palette(&self) -> Option<SkinPalette> {
        let accent = parse_hex_rgb(&self.skin_accent)?;
        let ink = parse_hex_rgb(&self.skin_ink)?;
        let bg = parse_hex_rgb(&self.skin_bg)?;
        let mark = parse_hex_rgb(&self.skin_mark)?;
        Some(SkinPalette {
            accent: [accent.0, accent.1, accent.2],
            ink: [ink.0, ink.1, ink.2],
            bg: [bg.0, bg.1, bg.2],
            mark: [mark.0, mark.1, mark.2],
        })
    }

    /// 把字段钳制到合法范围，并修正不变量（如 morphFullSpeed >= morphStartSpeed + 120）。
    pub fn clamp(&mut self) {
        self.arrow_size = clamp_finite(self.arrow_size, 12.0, 56.0, 22.0);
        self.glow_width = clamp_finite(self.glow_width, 0.30, 3.00, 1.0);
        self.trail_width = clamp_finite(self.trail_width, 3.0, 32.0, 16.0);
        self.trail_duration_ms = clamp_finite(self.trail_duration_ms, 60.0, 600.0, 145.0);
        self.trail_opacity = clamp_finite(self.trail_opacity, 0.05, 1.0, 0.46);
        self.arrow_opacity = clamp_finite(self.arrow_opacity, 0.20, 1.0, 0.94);
        self.glow_strength = clamp_finite(self.glow_strength, 0.0, 1.0, 0.14);
        self.shadow_opacity = clamp_finite(self.shadow_opacity, 0.0, 1.0, 0.30);
        self.shadow_blur = clamp_finite(self.shadow_blur, 0.40, 2.50, 1.0);
        self.morph_start_speed = clamp_finite(self.morph_start_speed, 40.0, 1200.0, 260.0);
        self.morph_full_speed = clamp_finite(self.morph_full_speed, 160.0, 4000.0, 1050.0);
        if self.morph_full_speed < self.morph_start_speed + 120.0 {
            self.morph_full_speed = (self.morph_start_speed + 120.0).min(4000.0);
        }
        self.morph_in_ms = clamp_finite(self.morph_in_ms, 15.0, 300.0, 70.0);
        self.morph_out_ms = clamp_finite(self.morph_out_ms, 30.0, 500.0, 125.0);
        self.max_trail_nodes = self.max_trail_nodes.clamp(12, 128);
        self.shake_max_scale = clamp_finite(self.shake_max_scale, 1.5, 4.5, 2.6);
        self.auto_hide_delay_sec = clamp_finite(self.auto_hide_delay_sec, 0.0, 300.0, 0.0);
    }

    /// 解析主题配色（移植自上游 `AppConfig::ResolveTheme`）。
    pub fn resolve_theme(&self) -> ThemeColors {
        let effective_base = if self.preset == Preset::Custom {
            Preset::Invert
        } else {
            self.preset
        };
        let mut tpl = Self::default();
        tpl.apply_preset(effective_base);

        let mut cr = 0.89f32;
        let mut cg = 0.91f32;
        let mut cb = 0.95f32;
        let mut ar = 0.28f32;
        let mut ag = 0.64f32;
        let mut ab = 0.98f32;
        let mut tr = 0.66f32;
        let mut tg = 0.70f32;
        let mut tb = 0.76f32;
        if let Some((r, g, b)) = parse_hex_rgb(&tpl.custom_color) {
            cr = r;
            cg = g;
            cb = b;
        }
        if let Some((r, g, b)) = parse_hex_rgb(&tpl.custom_accent) {
            ar = r;
            ag = g;
            ab = b;
        }
        if let Some((r, g, b)) = parse_hex_rgb(&tpl.custom_trail_color) {
            tr = r;
            tg = g;
            tb = b;
        }

        if let Some((r, g, b)) = parse_hex_rgb(&self.custom_color) {
            cr = r;
            cg = g;
            cb = b;
        }
        if let Some((r, g, b)) = parse_hex_rgb(&self.custom_accent) {
            ar = r;
            ag = g;
            ab = b;
        }
        if let Some((r, g, b)) = parse_hex_rgb(&self.custom_trail_color) {
            tr = r;
            tg = g;
            tb = b;
        }

        let fill_luma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        let accent_luma = 0.2126 * ar + 0.7152 * ag + 0.0722 * ab;
        let trail_luma = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
        let arrow_opacity = self.arrow_opacity;
        let glow_strength = self.glow_strength;
        let invert_active = self.invert_mode != InvertMode::Off;

        let mut t = ThemeColors {
            arrow_fill: ColorRgba::new(cr, cg, cb, arrow_opacity),
            arrow_rim: ColorRgba::new(ar, ag, ab, 0.82),
            arrow_shadow: ColorRgba::new(ar * 0.45, ag * 0.45, ab * 0.45, 0.28),
            trail_core: ColorRgba::new(tr, tg, tb, 1.0),
            trail_edge: ColorRgba::new(ar, ag, ab, 0.48),
            trail_alpha_scale: 1.20,
            glow_boost: glow_strength.max(0.32),
        };

        match effective_base {
            Preset::Mist => {
                t.arrow_fill = ColorRgba::new(cr, cg, cb, arrow_opacity);
                t.arrow_rim = ColorRgba::new(ar, ag, ab, 0.56);
                t.arrow_shadow = ColorRgba::new(0.04, 0.05, 0.08, 0.32);
                t.trail_core = ColorRgba::new(tr, tg, tb, 1.0);
                t.trail_edge = ColorRgba::new(ar * 0.80, ag * 0.82, ab * 0.83, 0.22);
                t.trail_alpha_scale = 1.0;
                t.glow_boost = glow_strength;
            }
            Preset::Skydive => {
                t.arrow_fill = ColorRgba::new(cr, cg, cb, arrow_opacity);
                t.arrow_rim = ColorRgba::new(ar, ag, ab, 0.82);
                t.arrow_shadow = ColorRgba::new(ar * 0.64, ag * 0.88, ab, 0.42);
                t.trail_core = ColorRgba::new(tr, tg, tb, 1.0);
                t.trail_edge = ColorRgba::new(ar * 0.79, ag * 0.97, ab, 0.48);
                t.trail_alpha_scale = 1.25;
                t.glow_boost = glow_strength.max(0.42);
            }
            Preset::Obsidian => {
                t.arrow_fill = ColorRgba::new(cr, cg, cb, (arrow_opacity + 0.05).min(1.0));
                t.arrow_rim = ColorRgba::new(ar, ag, ab, 0.97);
                t.arrow_shadow = ColorRgba::new(0.02, 0.03, 0.06, 0.36);
                t.trail_core = ColorRgba::new(tr, tg, tb, 1.0);
                t.trail_edge = ColorRgba::new(ar * 0.95, ag * 0.97, ab, 0.42);
                t.trail_alpha_scale = 1.15;
                t.glow_boost = glow_strength * 0.6;
            }
            Preset::Fluid => {
                t.arrow_fill = ColorRgba::new(cr, cg, cb, arrow_opacity);
                t.arrow_rim = ColorRgba::new(ar, ag, ab, 0.86);
                t.arrow_shadow = ColorRgba::new(ar * 0.78, ag * 0.67, ab * 0.92, 0.44);
                t.trail_core = ColorRgba::new(tr, tg, tb, 1.0);
                t.trail_edge = ColorRgba::new(ar, ag, ab, 0.56);
                t.trail_alpha_scale = 1.25;
                t.glow_boost = glow_strength.max(0.48);
            }
            Preset::Invert | Preset::Custom => {
                let use_dual_polarity =
                    invert_active || (fill_luma < 0.30 && accent_luma > 0.88 && trail_luma > 0.75);
                if use_dual_polarity {
                    t.arrow_fill = ColorRgba::new(cr, cg, cb, arrow_opacity.min(0.86));
                    t.arrow_rim = ColorRgba::new(ar, ag, ab, 0.98);
                    t.arrow_shadow = ColorRgba::new(0.02, 0.02, 0.04, 0.42);
                    t.trail_core = ColorRgba::new(tr, tg, tb, 1.0);
                    if trail_luma > 0.65 && accent_luma > 0.85 {
                        t.trail_edge = ColorRgba::new(0.08, 0.10, 0.15, 0.62);
                    } else {
                        t.trail_edge = ColorRgba::new(ar, ag, ab, 0.48);
                    }
                    t.trail_alpha_scale = 1.12;
                    t.glow_boost = glow_strength.max(0.30);
                } else {
                    let mut rim_r = ar;
                    let mut rim_g = ag;
                    let mut rim_b = ab;
                    let mut rim_a = 0.82;
                    if fill_luma < 0.25 {
                        rim_r = ar.max(0.85);
                        rim_g = ag.max(0.85);
                        rim_b = ab.max(0.85);
                        rim_a = 0.88;
                    }
                    t.arrow_fill = ColorRgba::new(cr, cg, cb, arrow_opacity);
                    t.arrow_rim = ColorRgba::new(rim_r, rim_g, rim_b, rim_a);
                    t.arrow_shadow = ColorRgba::new(ar * 0.45, ag * 0.45, ab * 0.45, 0.28);
                    t.trail_core = ColorRgba::new(tr, tg, tb, 1.0);
                    t.trail_edge = ColorRgba::new(ar, ag, ab, 0.48);
                    t.trail_alpha_scale = 1.20;
                    t.glow_boost = glow_strength.max(0.32);
                }
            }
        }

        // 配色跟随桌面皮肤：用当前皮肤种子覆盖填充 / 描边 / 投影 / 拖尾 / 光晕，
        // 之后仍叠加阴影不透明度与拖尾风格调整，保持各项微调生效。
        if self.follow_skin {
            if let Some(palette) = self.skin_palette() {
                apply_skin_palette(&mut t, &palette, arrow_opacity, glow_strength);
            }
        }

        let clamped_shadow_alpha = self.shadow_opacity.clamp(0.0, 1.0);
        if clamped_shadow_alpha <= 0.001 {
            t.arrow_shadow.a = 0.0;
        } else if clamped_shadow_alpha <= 0.30 {
            t.arrow_shadow.a *= clamped_shadow_alpha / 0.30;
        } else {
            let u = (clamped_shadow_alpha - 0.30) / 0.70;
            t.arrow_shadow.a += (1.0 - t.arrow_shadow.a) * u;
        }

        match self.trail_style {
            TrailStyle::Neon => {
                t.glow_boost = (t.glow_boost + 0.55).clamp(0.55, 1.0);
                t.trail_alpha_scale = (t.trail_alpha_scale * 1.18).min(1.6);
                t.trail_edge.a = t.trail_edge.a.max(0.58);
            }
            TrailStyle::Fluid => {
                t.glow_boost = (t.glow_boost + 0.50).clamp(0.52, 1.0);
                t.trail_alpha_scale = (t.trail_alpha_scale * 1.22).min(1.65);
                t.trail_edge.a = t.trail_edge.a.max(0.54);
            }
            TrailStyle::Minimal => {
                t.glow_boost *= 0.45;
                t.trail_alpha_scale *= 0.85;
            }
            TrailStyle::Comet | TrailStyle::Beads => {}
        }

        t
    }
}

/// 桌面皮肤种子色（由前端 `FluidCursorSkinSync` 推送并缓存）。
#[derive(Debug, Clone, Copy)]
pub struct SkinPalette {
    pub accent: [f32; 3],
    pub ink: [f32; 3],
    pub bg: [f32; 3],
    pub mark: [f32; 3],
}

/// 将皮肤种子映射为流体光标主题：
/// - 指针填充 = 皮肤正文色 ink（深色皮肤偏亮、浅色皮肤偏暗，保证对比）
/// - 描边 / 光晕 = 皮肤交互色 accent
/// - 拖尾主色 = accent 与 ink 的提亮混合；拖尾边缘 = accent 混入少量 mark 高亮笔
/// - 投影 = 皮肤底色 bg 压暗
fn apply_skin_palette(
    t: &mut ThemeColors,
    p: &SkinPalette,
    arrow_opacity: f32,
    glow_strength: f32,
) {
    let mix = |a: [f32; 3], b: [f32; 3], k: f32| -> [f32; 3] {
        [
            a[0] + (b[0] - a[0]) * k,
            a[1] + (b[1] - a[1]) * k,
            a[2] + (b[2] - a[2]) * k,
        ]
    };
    let ink_luma = 0.2126 * p.ink[0] + 0.7152 * p.ink[1] + 0.0722 * p.ink[2];
    let dark_skin = ink_luma > 0.5;

    t.arrow_fill = ColorRgba::new(p.ink[0], p.ink[1], p.ink[2], arrow_opacity);
    t.arrow_rim = ColorRgba::new(p.accent[0], p.accent[1], p.accent[2], 0.88);
    let shadow = mix(p.bg, [0.0, 0.0, 0.0], 0.55);
    t.arrow_shadow = ColorRgba::new(shadow[0], shadow[1], shadow[2], 0.42);
    let core = mix(p.accent, p.ink, if dark_skin { 0.42 } else { 0.30 });
    t.trail_core = ColorRgba::new(core[0], core[1], core[2], 1.0);
    let edge = mix(p.accent, p.mark, 0.25);
    t.trail_edge = ColorRgba::new(edge[0], edge[1], edge[2], 0.58);
    t.trail_alpha_scale = 1.18;
    t.glow_boost = (0.34 + 0.5 * glow_strength).clamp(0.32, 0.72);
}

fn clamp_finite(value: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

fn parse_hex_rgb(hex: &str) -> Option<(f32, f32, f32)> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()?;
    let g = u8::from_str_radix(&h[2..4], 16).ok()?;
    let b = u8::from_str_radix(&h[4..6], 16).ok()?;
    const INV: f32 = 1.0 / 255.0;
    Some((f32::from(r) * INV, f32::from(g) * INV, f32::from(b) * INV))
}
