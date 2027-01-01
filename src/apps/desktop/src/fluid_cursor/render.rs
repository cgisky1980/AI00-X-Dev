//! CPU 光栅渲染器（Rust 移植自 lyfiiu/FluidCursor `sdf_rasterizer.cpp` + `ribbon_halo_selector.h`，MIT）。
//!
//! 将一帧 `MotionSnapshot` 合成到 32bpp 预乘 BGRA 缓冲区：光标 SDF 主体、外发光、
//! 投影、5 种拖尾风格（含虹彩流体与光晕渐变）、斜切光刃、火花粒子、点击涟漪，
//! 以及基于桌面背景采样的亚像素抗锯齿实时反色。

use crate::fluid_cursor::config::{
    FluidCursorConfig, InvertMode, MorphAnimation, ThemeColors, TrailStyle,
};
use crate::fluid_cursor::motion::{MotionSnapshot, MAX_SHADER_TRAIL_POINTS, MAX_SPARKS};
use crate::fluid_cursor::shapes::{
    eval_unified_cursor_sdf, is_arrow_like_shape, lerp, saturate, sd_segment, shape_slender_weight,
    smin, smoothstep, PrecompDart, PI, REST_ANGLE_RAD, SHAPE_IBEAM, SHAPE_RIGHT_ARROW,
    SHAPE_VERT_TEXT, V2,
};

const TILE_CURSOR: u8 = 1 << 0;
const TILE_CLICK: u8 = 1 << 1;
const TILE_SLASH_HEAD: u8 = 1 << 2;
const TILE_TRAIL: u8 = 1 << 3;

/// 桌面背景快照（物理虚拟屏幕坐标索引）。
pub struct BackdropSnapshot {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: i32,
    pub height: i32,
    pub bgra: Vec<u8>,
}

impl BackdropSnapshot {
    pub fn valid(&self) -> bool {
        self.width > 0
            && self.height > 0
            && self.bgra.len() == (self.width as usize) * (self.height as usize) * 4
    }

    pub fn sample_rgb(&self, sx: i32, sy: i32) -> [f32; 3] {
        let lx = (sx - self.origin_x).clamp(0, self.width - 1);
        let ly = (sy - self.origin_y).clamp(0, self.height - 1);
        let idx = ((ly as usize) * (self.width as usize) + (lx as usize)) * 4;
        const INV: f32 = 1.0 / 255.0;
        [
            f32::from(self.bgra[idx + 2]) * INV,
            f32::from(self.bgra[idx + 1]) * INV,
            f32::from(self.bgra[idx]) * INV,
        ]
    }
}

/// 全屏 32bpp 顶向下预乘 BGRA 渲染目标。
pub struct RasterTarget<'a> {
    pub bgra: &'a mut [u8],
    pub width: i32,
    pub height: i32,
    pub origin_x: f32,
    pub origin_y: f32,
    pub clip_x: i32,
    pub clip_y: i32,
    pub clip_w: i32,
    pub clip_h: i32,
}

#[derive(Clone, Copy, Default)]
struct TileCell {
    seg_lo: u64,
    seg_hi: u64,
    flags: u8,
}

#[derive(Clone, Copy, Default)]
struct PreparedSeg {
    ax: f32,
    ay: f32,
    ar: f32,
    aa: f32,
    bx: f32,
    by: f32,
    br: f32,
    ba: f32,
    bax: f32,
    bay: f32,
    inv_ba_len_sq: f32,
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
}

#[derive(Clone, Copy, Default)]
struct RibbonCandidate {
    d: f32,
    alpha: f32,
    arc: f32,
    phase: f32,
}

struct RibbonHalo {
    d: f32,
    alpha: f32,
    arc: f32,
    phase: f32,
    peak_coverage: f32,
    w_sum: f32,
    w_cos: f32,
    w_sin: f32,
}

impl RibbonHalo {
    fn new() -> Self {
        Self {
            d: f32::INFINITY,
            alpha: 0.0,
            arc: 0.0,
            phase: 0.0,
            peak_coverage: 0.0,
            w_sum: 0.0,
            w_cos: 0.0,
            w_sin: 0.0,
        }
    }

    fn add(&mut self, c: RibbonCandidate, glow_radius: f32, want_phase: bool) {
        // SelectRibbonHalo
        let tie = 1e-5f32;
        let delta = c.d - self.d;
        let mut best = RibbonCandidate {
            d: self.d,
            alpha: self.alpha,
            arc: self.arc,
            phase: self.phase,
        };
        if delta > tie {
            // keep best
        } else if delta < -tie {
            best = c;
        } else {
            let w = 0.5 + delta / (2.0 * tie);
            best.alpha += (c.alpha - best.alpha) * w;
            best.arc += (c.arc - best.arc) * w;
            best.phase += (c.phase - best.phase) * w;
            best.d += delta * 0.5;
        }
        self.d = best.d;
        self.alpha = best.alpha;
        self.arc = best.arc;
        self.phase = best.phase;

        let cov = if c.d >= glow_radius {
            0.0
        } else {
            let half = (glow_radius * 0.48).max(1.0);
            let g_cov = (-c.d.max(0.0) / half).exp() * (1.0 - smoothstep(0.0, glow_radius, c.d));
            c.alpha * g_cov
        };
        self.peak_coverage = self.peak_coverage.max(cov);
        self.w_sum += cov;
        if want_phase {
            self.w_cos += cov * c.phase.cos();
            self.w_sin += cov * c.phase.sin();
        }
    }

    fn coverage(&self) -> f32 {
        self.peak_coverage
    }

    fn weighted_phase(&self) -> f32 {
        let len = (self.w_cos * self.w_cos + self.w_sin * self.w_sin).sqrt();
        if self.w_sum > 1e-8 && len > 1e-3 * self.w_sum {
            self.w_sin.atan2(self.w_cos)
        } else {
            self.phase
        }
    }
}

#[inline]
fn blade_coverage(distance_px: f32, radius: f32, alpha: f32, dpi: f32, slash_z: f32) -> f32 {
    let width = (0.42 * dpi).max(radius * lerp(0.32, 0.97, slash_z));
    if distance_px >= width + 0.35 {
        return 0.0;
    }
    let profile = 1.0 - smoothstep(0.0, width + 0.35, distance_px);
    profile * saturate(alpha).sqrt()
}

#[inline]
fn store_premul_bgra(dst: &mut [u8], r: f32, g: f32, b: f32, a: f32) {
    let a8 = (saturate(a) * 255.0 + 0.5) as u8;
    if a8 == 0 {
        dst[0] = 0;
        dst[1] = 0;
        dst[2] = 0;
        dst[3] = 0;
        return;
    }
    let b8 = (saturate(b) * 255.0 + 0.5) as u8;
    let g8 = (saturate(g) * 255.0 + 0.5) as u8;
    let r8 = (saturate(r) * 255.0 + 0.5) as u8;
    dst[0] = b8.min(a8);
    dst[1] = g8.min(a8);
    dst[2] = r8.min(a8);
    dst[3] = a8;
}

#[inline]
fn blend_over_premul_bgra(dst: &mut [u8], sr: f32, sg: f32, sb: f32, sa: f32) {
    if sa <= 0.0005 {
        return;
    }
    let inv_a = 1.0 - sa;
    let db = f32::from(dst[0]) * (1.0 / 255.0);
    let dg = f32::from(dst[1]) * (1.0 / 255.0);
    let dr = f32::from(dst[2]) * (1.0 / 255.0);
    let da = f32::from(dst[3]) * (1.0 / 255.0);
    let out_a = saturate(sa + da * inv_a);
    let out_r = (sr + dr * inv_a).clamp(0.0, out_a);
    let out_g = (sg + dg * inv_a).clamp(0.0, out_a);
    let out_b = (sb + db * inv_a).clamp(0.0, out_a);
    store_premul_bgra(dst, out_r, out_g, out_b, out_a);
}

#[allow(clippy::too_many_arguments, clippy::needless_range_loop)]
pub fn render_frame(
    target: &mut RasterTarget<'_>,
    snap: &MotionSnapshot,
    cfg: &FluidCursorConfig,
    show_arrow: bool,
    theme: &ThemeColors,
    backdrop: Option<&BackdropSnapshot>,
) {
    let width = target.width;
    let height = target.height;
    if width <= 0 || height <= 0 || target.bgra.len() < (width as usize) * (height as usize) * 4 {
        return;
    }
    let rx0 = target.clip_x.clamp(0, width);
    let ry0 = target.clip_y.clamp(0, height);
    let rx1 = (target.clip_x + target.clip_w).clamp(rx0, width);
    let ry1 = (target.clip_y + target.clip_h).clamp(ry0, height);
    let rw = rx1 - rx0;
    let rh = ry1 - ry0;
    if rw <= 0 || rh <= 0 {
        return;
    }
    let stride = (width as usize) * 4;

    let master_opacity = saturate(snap.master_opacity);
    if master_opacity <= 0.002 {
        return;
    }

    let effective_invert_mode = cfg.invert_mode;
    let use_backdrop_invert = effective_invert_mode != InvertMode::Off
        && show_arrow
        && backdrop.map(|b| b.valid()).unwrap_or(false);
    let is_bw_invert = use_backdrop_invert && effective_invert_mode == InvertMode::Bw;
    let use_rainbow_cursor =
        cfg.rainbow_cursor && !use_backdrop_invert && effective_invert_mode == InvertMode::Off;

    let mut head_mid_gray_target = 0.96f32;
    let mut bw_light_on_dark = true;
    if use_backdrop_invert {
        if let Some(bd) = backdrop {
            let hxs = snap.head_x.floor() as i32;
            let hys = snap.head_y.floor() as i32;
            let d = ((if is_bw_invert { 9.0 } else { 6.0 }) * snap.dpi_scale)
                .round()
                .max(4.0) as i32;
            let offsets: [[i32; 2]; 9] = [
                [0, 0],
                [-d, 0],
                [d, 0],
                [0, -d],
                [0, d],
                [-d, -d],
                [d, -d],
                [-d, d],
                [d, d],
            ];
            let mut sum_luma = 0.0f32;
            for o in offsets {
                let rgb = bd.sample_rgb(hxs + o[0], hys + o[1]);
                sum_luma += 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
            }
            let avg_luma = sum_luma / 9.0;
            bw_light_on_dark = avg_luma < 0.50;
            head_mid_gray_target = if bw_light_on_dark { 0.96 } else { 0.06 };
        }
    }

    let breath_wave = if cfg.breathing_effect {
        0.5 + 0.5 * (snap.time_sec * 2.4).sin()
    } else {
        0.0
    };
    let arrow_fill_rgb = [theme.arrow_fill.r, theme.arrow_fill.g, theme.arrow_fill.b];
    let arrow_fill_a = if use_backdrop_invert {
        lerp(theme.arrow_fill.a, 1.0, 0.72)
    } else {
        theme.arrow_fill.a
    };
    let arrow_rim_rgb = [theme.arrow_rim.r, theme.arrow_rim.g, theme.arrow_rim.b];
    let arrow_rim_a = (theme.arrow_rim.a + 0.16 * breath_wave).clamp(0.0, 1.0);
    let arrow_shadow_rgb = [
        theme.arrow_shadow.r,
        theme.arrow_shadow.g,
        theme.arrow_shadow.b,
    ];
    let arrow_shadow_a = if theme.arrow_shadow.a > 0.001 {
        (theme.arrow_shadow.a + 0.12 * breath_wave).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let shadow_blur_scale = cfg.shadow_blur.clamp(0.40, 2.50);
    let trail_core_rgb = [theme.trail_core.r, theme.trail_core.g, theme.trail_core.b];
    let trail_edge_rgb = [theme.trail_edge.r, theme.trail_edge.g, theme.trail_edge.b];
    let trail_edge_a = theme.trail_edge.a;
    let glow_width = cfg.glow_width.clamp(0.30, 3.00);

    let origin_x = target.origin_x;
    let origin_y = target.origin_y;
    let origin_xi = origin_x.round() as i32;
    let origin_yi = origin_y.round() as i32;
    let head = V2::new(snap.head_x - origin_x, snap.head_y - origin_y);
    let morph = saturate(snap.morph);
    let angle = snap.arrow_angle;
    let ca = angle.cos();
    let sa = angle.sin();
    let fwd = V2::new(ca, sa);

    let dpi = snap.dpi_scale;
    let cursor_size = cfg.arrow_size * dpi * snap.click_scale;

    let width_mult = match cfg.trail_style {
        TrailStyle::Minimal => 0.62,
        TrailStyle::Neon => 1.08,
        TrailStyle::Beads => 0.92,
        TrailStyle::Fluid => 1.12,
        TrailStyle::Comet => 1.0,
    };
    let r_head = (cfg.trail_width * 0.5 * width_mult) * dpi;

    let range = (cfg.morph_full_speed - cfg.morph_start_speed).max(1.0);
    let heat_raw = ((snap.speed_dip - cfg.morph_start_speed) / (2.0 * range)).clamp(0.0, 1.0);
    let heat = if cfg.speed_colors {
        let raw = heat_raw;
        raw * raw * (3.0 - 2.0 * raw)
    } else {
        0.0
    };

    let peak_opacity = (cfg.trail_opacity * theme.trail_alpha_scale).clamp(0.04, 0.98);
    let trail_peak_opacity = lerp(peak_opacity, 1.0, 0.82 * heat);
    let glow_boost = theme.glow_boost + 0.65 * breath_wave;

    let trail_count = snap.trail.len().min(MAX_SHADER_TRAIL_POINTS);
    let prev_shape = snap.prev_shape;
    let curr_shape = snap.curr_shape;
    let shape_blend = saturate(snap.shape_blend);
    let curve_spin = snap.curve_spin;
    let cursor_style = cfg.cursor_style.as_id();
    let prev_cursor_style = if (0..=8).contains(&snap.prev_cursor_style) {
        snap.prev_cursor_style
    } else {
        cursor_style
    };
    let trail_style = cfg.trail_style.as_id();
    let time_sec = snap.time_sec;
    let grow_mode = cfg.morph_animation == MorphAnimation::Grow;

    let prev_arrow_center_style = if prev_cursor_style == 2 || prev_cursor_style == 3 {
        0.0
    } else {
        1.0
    };
    let curr_arrow_center_style = if cursor_style == 2 || cursor_style == 3 {
        0.0
    } else {
        1.0
    };
    let prev_is_arrow = if is_arrow_like_shape(prev_shape) {
        prev_arrow_center_style
    } else {
        0.0
    };
    let curr_is_arrow = if is_arrow_like_shape(curr_shape) {
        curr_arrow_center_style
    } else {
        0.0
    };
    let arrow_factor = lerp(prev_is_arrow, curr_is_arrow, shape_blend);
    let text_factor = lerp(
        if prev_shape == SHAPE_IBEAM || prev_shape == SHAPE_VERT_TEXT {
            1.0
        } else {
            0.0
        },
        if curr_shape == SHAPE_IBEAM || curr_shape == SHAPE_VERT_TEXT {
            1.0
        } else {
            0.0
        },
        shape_blend,
    );

    let breath_margin = if breath_wave > 0.001 { 12.0 * dpi } else { 0.0 };
    let glow_extra_margin = (glow_width - 1.0).max(0.0) * 6.5 * dpi;
    let shadow_extra_margin = (shadow_blur_scale - 1.0).max(0.0) * 5.0 * dpi;
    let max_cursor_r =
        cursor_size * 1.55 + 10.0 * dpi + breath_margin + glow_extra_margin + shadow_extra_margin;
    let max_cursor_r_sq = max_cursor_r * max_cursor_r;
    let cursor_presence_base = 1.0 - smoothstep(0.08, 0.85 + 0.14 * text_factor, morph);
    let rim_presence_base = 1.0 - smoothstep(0.04, 0.62 + 0.32 * text_factor, morph);
    let eval_cursor_field = show_arrow || breath_wave > 0.005;
    let shadow_off = V2::new(0.0, 1.35 * dpi);

    let aa_trail = (0.85f32).max(0.95 * dpi);
    let glow_scale = if trail_style == 1 {
        2.15
    } else if trail_style == 4 {
        2.35
    } else if trail_style == 3 {
        0.85
    } else {
        1.35
    };
    let glow_radius = (3.6 * dpi).max(r_head * glow_scale) * glow_width;
    let inv_glow_half = 1.0 / (glow_radius * if trail_style == 2 { 0.52 } else { 0.48 }).max(1.0);

    let mut slash_x = 0.0f32;
    let mut slash_y = 0.0f32;
    let mut slash_z = 0.0f32;
    if cfg.slash_effect && snap.slash > 0.0 && trail_count >= 2 {
        let dx = snap.trail[0].x - snap.trail[1].x;
        let dy = snap.trail[0].y - snap.trail[1].y;
        let len = (dx * dx + dy * dy).sqrt();
        if len > 0.001 {
            slash_x = dx / len;
            slash_y = dy / len;
            slash_z = snap.slash;
        }
    }

    let mut head_inset = if show_arrow {
        (1.0 - smoothstep(0.24, 0.86, morph)) * (cursor_size * 0.40) * arrow_factor
    } else {
        0.0
    };
    if trail_count >= 2 && head_inset > 0.01 {
        let dx = snap.trail[0].x - snap.trail[trail_count - 1].x;
        let dy = snap.trail[0].y - snap.trail[trail_count - 1].y;
        let total_chord = (dx * dx + dy * dy).sqrt();
        head_inset = head_inset.min(total_chord * 0.38);
    }
    let head_rad_scale = if show_arrow {
        lerp(0.58, 1.0, smoothstep(0.10, 0.65, morph))
    } else {
        1.0
    };

    // 16x16 tile grid
    let tiles_x = (rw + 15) >> 4;
    let tiles_y = (rh + 15) >> 4;
    let mut tiles = vec![TileCell::default(); (tiles_x as usize) * (tiles_y as usize)];

    let mark_rect_flag =
        |tiles: &mut Vec<TileCell>, x0: f32, y0: f32, x1: f32, y1: f32, flag: u8| {
            if x1 < rx0 as f32 || x0 >= rx1 as f32 || y1 < ry0 as f32 || y0 >= ry1 as f32 {
                return;
            }
            let tx0 = (((x0.floor() as i32) - rx0) >> 4).clamp(0, tiles_x - 1);
            let ty0 = (((y0.floor() as i32) - ry0) >> 4).clamp(0, tiles_y - 1);
            let tx1 = (((x1.ceil() as i32) - rx0) >> 4).clamp(0, tiles_x - 1);
            let ty1 = (((y1.ceil() as i32) - ry0) >> 4).clamp(0, tiles_y - 1);
            for ty in ty0..=ty1 {
                let row = (ty as usize) * (tiles_x as usize);
                for tx in tx0..=tx1 {
                    tiles[row + tx as usize].flags |= flag;
                }
            }
        };

    let mark_rect_seg =
        |tiles: &mut Vec<TileCell>, x0: f32, y0: f32, x1: f32, y1: f32, idx: usize| {
            if x1 < rx0 as f32 || x0 >= rx1 as f32 || y1 < ry0 as f32 || y0 >= ry1 as f32 {
                return;
            }
            let tx0 = (((x0.floor() as i32) - rx0) >> 4).clamp(0, tiles_x - 1);
            let ty0 = (((y0.floor() as i32) - ry0) >> 4).clamp(0, tiles_y - 1);
            let tx1 = (((x1.ceil() as i32) - rx0) >> 4).clamp(0, tiles_x - 1);
            let ty1 = (((y1.ceil() as i32) - ry0) >> 4).clamp(0, tiles_y - 1);
            let lo_bit = if idx < 64 { 1u64 << idx } else { 0u64 };
            let hi_bit = if idx >= 64 { 1u64 << (idx - 64) } else { 0u64 };
            for ty in ty0..=ty1 {
                let row = (ty as usize) * (tiles_x as usize);
                for tx in tx0..=tx1 {
                    let cell = &mut tiles[row + tx as usize];
                    cell.seg_lo |= lo_bit;
                    cell.seg_hi |= hi_bit;
                    cell.flags |= TILE_TRAIL;
                }
            }
        };

    // 1. cursor AABB
    if eval_cursor_field {
        mark_rect_flag(
            &mut tiles,
            head.x - max_cursor_r,
            head.y - max_cursor_r,
            head.x + max_cursor_r,
            head.y + max_cursor_r,
            TILE_CURSOR,
        );
    }
    // 2. slash head halo
    if slash_z > 0.0 {
        let slash_scale = r_head.min(7.0 * dpi);
        let slash_r = 2.80 * slash_scale + 2.0;
        mark_rect_flag(
            &mut tiles,
            head.x - slash_r,
            head.y - slash_r,
            head.x + slash_r,
            head.y + slash_r,
            TILE_SLASH_HEAD,
        );
    }
    // 3. click ripple
    let click_pulse = snap.click_pulse;
    let has_click = click_pulse > 0.001 && click_pulse < 0.999;
    let click_pos = V2::new(snap.click_x - origin_x, snap.click_y - origin_y);
    let mut click_ring_r = 0.0f32;
    let mut click_base_a = 0.0f32;
    if has_click {
        let inv_p = 1.0 - click_pulse;
        let ease = 1.0 - inv_p * inv_p * inv_p;
        click_ring_r = lerp(cursor_size * 0.22, cursor_size * 1.15, ease);
        click_base_a = inv_p * inv_p * 0.34;
        let c_pad = click_ring_r + 1.65 * dpi + 2.0;
        mark_rect_flag(
            &mut tiles,
            click_pos.x - c_pad,
            click_pos.y - c_pad,
            click_pos.x + c_pad,
            click_pos.y + c_pad,
            TILE_CLICK,
        );
    }

    // 4. trail segments
    let has_trail = trail_count >= 2;
    let mut item_count = 0usize;
    let fluid_pad = if trail_style == 4 { r_head * 0.45 } else { 0.0 };
    let mut inv_seg = 1.0f32;
    let mut segs = vec![PreparedSeg::default(); MAX_SHADER_TRAIL_POINTS];

    if has_trail {
        if trail_style == 2 {
            item_count = trail_count;
            for i in 0..item_count {
                let nd = snap.trail[i];
                let ps = &mut segs[i];
                ps.ax = nd.x - origin_x;
                ps.ay = nd.y - origin_y;
                ps.ar = nd.radius;
                ps.aa = nd.alpha;
                let max_r = ps.ar * 1.05 + glow_radius + aa_trail;
                let mut x0 = ps.ax - max_r;
                let mut y0 = ps.ay - max_r;
                let mut x1 = ps.ax + max_r;
                let mut y1 = ps.ay + max_r;
                if slash_z > 0.0 && i + 1 < item_count {
                    let next_nd = snap.trail[i + 1];
                    ps.bx = next_nd.x - origin_x;
                    ps.by = next_nd.y - origin_y;
                    ps.bax = ps.bx - ps.ax;
                    ps.bay = ps.by - ps.ay;
                    ps.inv_ba_len_sq = 1.0 / (ps.bax * ps.bax + ps.bay * ps.bay).max(1e-6);
                    let b_pad = (0.42 * dpi).max(ps.ar * 0.65 * lerp(0.32, 0.97, slash_z)) + 1.5;
                    x0 = x0.min(ps.ax.min(ps.bx) - b_pad);
                    y0 = y0.min(ps.ay.min(ps.by) - b_pad);
                    x1 = x1.max(ps.ax.max(ps.bx) + b_pad);
                    y1 = y1.max(ps.ay.max(ps.by) + b_pad);
                }
                ps.min_x = x0;
                ps.min_y = y0;
                ps.max_x = x1;
                ps.max_y = y1;
                mark_rect_seg(&mut tiles, x0, y0, x1, y1, i);
            }
        } else {
            item_count = (trail_count - 1).min(127);
            inv_seg = 1.0 / (item_count as f32).max(1.0);
            for i in 0..item_count {
                let a = snap.trail[i];
                let b = snap.trail[i + 1];
                let ps = &mut segs[i];
                ps.ax = a.x - origin_x;
                ps.ay = a.y - origin_y;
                ps.ar = a.radius;
                ps.aa = a.alpha;
                ps.bx = b.x - origin_x;
                ps.by = b.y - origin_y;
                ps.br = b.radius;
                ps.ba = b.alpha;

                if i == 0 {
                    if grow_mode {
                        ps.ar *= head_rad_scale;
                        if head_inset > 0.01 {
                            let s0x = ps.bx - ps.ax;
                            let s0y = ps.by - ps.ay;
                            let s0_len = (s0x * s0x + s0y * s0y).sqrt();
                            if s0_len > 1e-4 {
                                let tdx = s0x / s0_len;
                                let tdy = s0y / s0_len;
                                let body_overlap = saturate(tdx * (-fwd.x) + tdy * (-fwd.y));
                                let eff_inset = (head_inset * body_overlap).min(s0_len * 0.85);
                                ps.ax += tdx * eff_inset;
                                ps.ay += tdy * eff_inset;
                            }
                        }
                    } else if head_inset > 0.01 {
                        ps.ax -= fwd.x * head_inset;
                        ps.ay -= fwd.y * head_inset;
                        ps.ar *= head_rad_scale;
                        if item_count > 1 {
                            ps.bx -= fwd.x * (head_inset * 0.35);
                            ps.by -= fwd.y * (head_inset * 0.35);
                        }
                    }
                }

                ps.bax = ps.bx - ps.ax;
                ps.bay = ps.by - ps.ay;
                ps.inv_ba_len_sq = 1.0 / (ps.bax * ps.bax + ps.bay * ps.bay).max(1e-5);

                let max_r = ps.ar.max(ps.br) + glow_radius + aa_trail + fluid_pad;
                let halo_pad = max_r.max(ps.ar.max(ps.br) + glow_radius + aa_trail);
                ps.min_x = ps.ax.min(ps.bx) - halo_pad;
                ps.min_y = ps.ay.min(ps.by) - halo_pad;
                ps.max_x = ps.ax.max(ps.bx) + halo_pad;
                ps.max_y = ps.ay.max(ps.by) + halo_pad;
                mark_rect_seg(&mut tiles, ps.min_x, ps.min_y, ps.max_x, ps.max_y, i);
            }
        }
    }

    // per-frame rim/halo constants
    let aa_cursor = (0.62f32).max(0.70 * dpi);
    let slender_factor = lerp(
        shape_slender_weight(prev_shape, prev_cursor_style),
        shape_slender_weight(curr_shape, cursor_style),
        shape_blend,
    );
    let high_contrast_boost = smoothstep(0.92, 0.98, arrow_rim_a);
    let rim_width = (lerp(1.02, 0.92, slender_factor)
        + 0.14 * high_contrast_boost * (1.0 - 0.65 * slender_factor))
        * dpi;
    let outer_extend =
        (0.52 * slender_factor + 0.24 * high_contrast_boost + (glow_width - 1.0).max(0.0) * 0.45)
            * dpi;
    let glow_alpha_boost = lerp(0.65, 1.0, saturate((glow_width - 0.30) / 0.70))
        * (1.0 + 0.55 * (glow_width - 1.0).max(0.0));
    let halo_boost = if trail_style == 1 || trail_style == 4 {
        0.60 + glow_boost * 0.95
    } else {
        0.38 + glow_boost * 0.85
    };
    let halo_alpha_scale =
        (trail_edge_a * halo_boost + 0.32 * heat) * lerp(1.0, glow_alpha_boost, 0.55);
    let shadow_blur = 3.1 * shadow_blur_scale * dpi;
    let inv_shadow_half = 1.0 / (shadow_blur * 0.55).max(1.0);
    let aura_r = (5.5 * glow_width + 9.5 * breath_wave) * dpi;
    let inv_aura_half = 1.0 / (aura_r * 0.45).max(1.0);
    let base_aura_edge_a = if glow_width > 1.05 {
        trail_edge_a.max(0.32)
    } else {
        trail_edge_a
    };
    let aura_color_rgb = [
        lerp(trail_edge_rgb[0], trail_core_rgb[0], 0.48 * breath_wave),
        lerp(trail_edge_rgb[1], trail_core_rgb[1], 0.48 * breath_wave),
        lerp(trail_edge_rgb[2], trail_core_rgb[2], 0.48 * breath_wave),
    ];
    let smin_join_k = (morph * PI).sin() * r_head * 0.38;
    let inv_dpi_safe = 0.14 / dpi.max(0.5);
    let inv_cursor_grad = 1.0 / (cursor_size * 1.1).max(1.0);
    let slash_scale_inv = 1.0 / r_head.min(7.0 * dpi).max(1e-4);
    let white_hot = [
        lerp(trail_core_rgb[0], 1.0, 0.96),
        lerp(trail_core_rgb[1], 1.0, 0.96),
        lerp(trail_core_rgb[2], 1.0, 0.96),
    ];
    let precomp_dart = PrecompDart::build(
        cursor_size,
        r_head,
        ca,
        sa,
        morph,
        curve_spin,
        cursor_style,
        grow_mode,
    );
    let right_dart = if prev_shape == SHAPE_RIGHT_ARROW || curr_shape == SHAPE_RIGHT_ARROW {
        PrecompDart::build(
            cursor_size,
            r_head,
            REST_ANGLE_RAD.cos(),
            REST_ANGLE_RAD.sin(),
            morph,
            0.0,
            if cursor_style == 2 || cursor_style == 3 {
                1
            } else {
                cursor_style
            },
            grow_mode,
        )
    } else {
        PrecompDart::default()
    };
    let prev_precomp_dart = if prev_cursor_style != cursor_style {
        PrecompDart::build(
            cursor_size,
            r_head,
            ca,
            sa,
            morph,
            curve_spin,
            prev_cursor_style,
            grow_mode,
        )
    } else {
        precomp_dart
    };
    let prev_right_dart = if prev_cursor_style != cursor_style && prev_shape == SHAPE_RIGHT_ARROW {
        PrecompDart::build(
            cursor_size,
            r_head,
            REST_ANGLE_RAD.cos(),
            REST_ANGLE_RAD.sin(),
            morph,
            0.0,
            if prev_cursor_style == 2 || prev_cursor_style == 3 {
                1
            } else {
                prev_cursor_style
            },
            grow_mode,
        )
    } else {
        right_dart
    };
    let shadow_eval_cutoff = shadow_blur * 1.5 + 2.0 * dpi;

    // 5. shade occupied tiles
    for ty in 0..tiles_y {
        let py0 = ry0 + (ty << 4);
        let py1 = (py0 + 16).min(ry1);
        let tile_row = (ty as usize) * (tiles_x as usize);
        for tx in 0..tiles_x {
            let cell = tiles[tile_row + tx as usize];
            if cell.flags == 0 {
                continue;
            }
            let px0 = rx0 + (tx << 4);
            let px1 = (px0 + 16).min(rx1);
            let tile_cursor = (cell.flags & TILE_CURSOR) != 0;
            let tile_trail = (cell.flags & TILE_TRAIL) != 0;
            let tile_click = (cell.flags & TILE_CLICK) != 0;
            let tile_slash_head = (cell.flags & TILE_SLASH_HEAD) != 0;

            for y in py0..py1 {
                let py = y as f32 + 0.5;
                let row_off = (y as usize) * stride;
                for x in px0..px1 {
                    let px = x as f32 + 0.5;
                    let pix = V2::new(px, py);
                    let rel = V2::new(px - head.x, py - head.y);

                    let mut d_cursor = 1e6f32;
                    let mut d_shadow = 1e6f32;
                    let near_head = tile_cursor && rel.dot(rel) <= max_cursor_r_sq;
                    let cursor_presence = if near_head { cursor_presence_base } else { 0.0 };
                    let rim_presence = if near_head { rim_presence_base } else { 0.0 };

                    if near_head {
                        d_cursor = eval_unified_cursor_sdf(
                            rel,
                            cursor_size,
                            r_head,
                            ca,
                            sa,
                            morph,
                            prev_shape,
                            curr_shape,
                            shape_blend,
                            curve_spin,
                            prev_cursor_style,
                            cursor_style,
                            time_sec,
                            grow_mode,
                            &prev_precomp_dart,
                            &prev_right_dart,
                            &precomp_dart,
                            &right_dart,
                        );
                        if show_arrow
                            && arrow_shadow_a > 0.001
                            && cursor_presence > 0.005
                            && d_cursor < shadow_eval_cutoff
                        {
                            d_shadow = eval_unified_cursor_sdf(
                                rel.sub(shadow_off),
                                cursor_size,
                                r_head,
                                ca,
                                sa,
                                morph,
                                prev_shape,
                                curr_shape,
                                shape_blend,
                                curve_spin,
                                prev_cursor_style,
                                cursor_style,
                                time_sec,
                                grow_mode,
                                &prev_precomp_dart,
                                &prev_right_dart,
                                &precomp_dart,
                                &right_dart,
                            );
                        }
                    }

                    let mut trail_core_alpha = 0.0f32;
                    let mut cross_trail = 1.0f32;
                    let mut trail_glow_alpha = 0.0f32;
                    let mut halo = RibbonHalo::new();
                    let mut d_trail_near = 1e6f32;
                    let mut trail_near_alpha = 0.0f32;
                    let mut fluid_phase = 0.0f32;
                    let mut blade = 0.0f32;

                    if tile_trail {
                        let px_v = px;
                        let py_v = py;
                        let mut eval_seg = |i: usize| {
                            let ps = segs[i];
                            if px_v < ps.min_x
                                || px_v > ps.max_x
                                || py_v < ps.min_y
                                || py_v > ps.max_y
                            {
                                return;
                            }
                            if trail_style == 2 {
                                if slash_z > 0.0 && i + 1 < item_count {
                                    let pax = px_v - ps.ax;
                                    let pay = py_v - ps.ay;
                                    let h =
                                        saturate((pax * ps.bax + pay * ps.bay) * ps.inv_ba_len_sq);
                                    let sx = pax - ps.bax * h;
                                    let sy = pay - ps.bay * h;
                                    let spine = (sx * sx + sy * sy).sqrt();
                                    blade = blade.max(blade_coverage(
                                        spine,
                                        ps.ar * 0.65,
                                        ps.aa,
                                        dpi,
                                        slash_z,
                                    ));
                                }
                                let bead_r = ps.ar * 1.05;
                                let dx = px_v - ps.ax;
                                let dy = py_v - ps.ay;
                                let max_r = bead_r + glow_radius + aa_trail;
                                if dx.abs() > max_r || dy.abs() > max_r {
                                    return;
                                }
                                let dist = (dx * dx + dy * dy).sqrt();
                                let d_bead = dist - bead_r;
                                cross_trail = cross_trail.min(dist / bead_r.max(0.5));
                                let cov = 1.0 - smoothstep(-aa_trail * 0.5, aa_trail * 1.1, d_bead);
                                trail_core_alpha = trail_core_alpha.max(cov * ps.aa);
                                if d_bead < glow_radius {
                                    let g_exp = if d_bead <= 0.0 {
                                        1.0
                                    } else {
                                        (-d_bead * inv_glow_half).exp()
                                    };
                                    let g_cov =
                                        g_exp * (1.0 - smoothstep(0.0, glow_radius, d_bead));
                                    let g_val = g_cov * ps.aa;
                                    if g_val >= trail_glow_alpha {
                                        trail_glow_alpha = g_val;
                                    }
                                }
                                if i < 3 && d_bead < d_trail_near {
                                    d_trail_near = d_bead;
                                    trail_near_alpha = ps.aa;
                                }
                            } else {
                                let pax = px_v - ps.ax;
                                let pay = py_v - ps.ay;
                                let h = saturate((pax * ps.bax + pay * ps.bay) * ps.inv_ba_len_sq);
                                let mut r_seg = lerp(ps.ar, ps.br, h);
                                let a_seg = lerp(ps.aa, ps.ba, h);
                                let perpx = pax - ps.bax * h;
                                let perpy = pay - ps.bay * h;
                                let d_raw = (perpx * perpx + perpy * perpy).sqrt();
                                let s_arc = (i as f32 + h) * inv_seg;
                                let mut phase = 0.0f32;

                                if slash_z > 0.0 {
                                    blade = blade
                                        .max(blade_coverage(d_raw, r_seg, a_seg, dpi, slash_z));
                                }
                                let core_radius = ps.ar.max(ps.br);
                                if (core_radius + glow_radius + aa_trail)
                                    .max(core_radius + fluid_pad)
                                    < d_raw
                                {
                                    return;
                                }
                                if trail_style == 4 {
                                    let wave = (s_arc * 16.0 - time_sec * 7.5
                                        + d_raw * inv_dpi_safe)
                                        .sin();
                                    r_seg *= 1.0 + 0.24 * wave * (1.0 - s_arc * 0.35);
                                    phase = s_arc * 5.2 - time_sec * 2.8 + wave * 0.65;
                                }
                                let d_seg = d_raw - r_seg;
                                halo.add(
                                    RibbonCandidate {
                                        d: d_seg,
                                        alpha: a_seg,
                                        arc: s_arc,
                                        phase,
                                    },
                                    glow_radius,
                                    trail_style == 4,
                                );
                                cross_trail = cross_trail.min(d_raw / r_seg.max(0.5));
                                let cov =
                                    1.0 - smoothstep(-aa_trail * 0.55, aa_trail * 0.95, d_seg);
                                trail_core_alpha = trail_core_alpha.max(cov * a_seg);
                                if i < 5 && d_seg < d_trail_near {
                                    d_trail_near = d_seg;
                                    trail_near_alpha = a_seg;
                                }
                            }
                        };
                        let mut lo = cell.seg_lo;
                        while lo != 0 {
                            let idx = lo.trailing_zeros() as usize;
                            lo &= lo - 1;
                            eval_seg(idx);
                        }
                        let mut hi = cell.seg_hi;
                        while hi != 0 {
                            let idx = 64 + hi.trailing_zeros() as usize;
                            hi &= hi - 1;
                            eval_seg(idx);
                        }
                        if trail_style != 2 && halo.d < glow_radius {
                            trail_glow_alpha = halo.coverage();
                            fluid_phase = halo.weighted_phase();
                        }
                    }

                    // unified single-pass composition
                    let mut d_fused = d_cursor;
                    if show_arrow && near_head && trail_style != 2 && trail_near_alpha > 0.0 {
                        let joined = smin(d_cursor, d_trail_near, smin_join_k);
                        let join_weight = smoothstep(0.0, 0.65, trail_near_alpha)
                            * (1.0 - text_factor)
                            * cursor_presence;
                        d_fused = lerp(d_cursor, joined, join_weight);
                    }
                    let cursor_cov = if show_arrow && near_head {
                        1.0 - smoothstep(-aa_cursor * 0.45, aa_cursor * 0.85, d_fused)
                    } else {
                        0.0
                    };
                    let cursor_body_a =
                        cursor_cov * lerp(trail_peak_opacity, arrow_fill_a, cursor_presence);
                    let trail_body_a = trail_core_alpha * trail_peak_opacity;
                    let body_a = saturate(trail_body_a.max(cursor_body_a));

                    let mut out_rgb = [0.0f32, 0.0, 0.0];
                    let mut out_a = 0.0f32;

                    let mut dynamic_trail_core = trail_core_rgb;
                    let mut dynamic_trail_edge = trail_edge_rgb;
                    if trail_style == 4 && (trail_glow_alpha > 0.0005 || trail_core_alpha > 0.0005)
                    {
                        let irid = [
                            0.56 + 0.44 * fluid_phase.cos(),
                            0.56 + 0.44 * (fluid_phase + 2.094).cos(),
                            0.56 + 0.44 * (fluid_phase + 4.188).cos(),
                        ];
                        for c in 0..3 {
                            dynamic_trail_core[c] = lerp(trail_core_rgb[c], irid[c], 0.78);
                            dynamic_trail_edge[c] =
                                lerp(trail_edge_rgb[c], saturate(irid[c] * 1.15), 0.85);
                        }
                    }
                    if heat > 0.0 && (trail_glow_alpha > 0.0005 || trail_core_alpha > 0.0005) {
                        let profile =
                            1.0 - smoothstep(0.15 * heat, 0.32 + 0.68 * heat, cross_trail);
                        for c in 0..3 {
                            let shoulders =
                                lerp(dynamic_trail_core[c], dynamic_trail_edge[c], 0.32 * heat);
                            dynamic_trail_core[c] = lerp(shoulders, white_hot[c], heat * profile);
                            dynamic_trail_edge[c] =
                                lerp(dynamic_trail_edge[c], arrow_shadow_rgb[c], heat * 0.52);
                        }
                    }

                    // Layer A: trail outer halo
                    let trail_halo_a = saturate(trail_glow_alpha * halo_alpha_scale);
                    if trail_halo_a > 0.0005 {
                        for c in 0..3 {
                            out_rgb[c] = dynamic_trail_edge[c] * trail_halo_a;
                        }
                        out_a = trail_halo_a;
                    }

                    // Layer B: soft shadow + aura
                    if near_head && cursor_presence > 0.005 {
                        let outside_mask = if show_arrow {
                            1.0
                        } else {
                            smoothstep(-0.20 * dpi, 0.65 * dpi, d_cursor)
                        };
                        if show_arrow && arrow_shadow_a > 0.001 && d_shadow < shadow_blur * 1.5 {
                            let sh_pos = d_shadow + 0.35 * dpi;
                            let sh_exp = if sh_pos <= 0.0 {
                                1.0
                            } else {
                                (-sh_pos * inv_shadow_half).exp()
                            };
                            let shadow_cov = sh_exp
                                * (1.0 - smoothstep(-0.5 * dpi, shadow_blur * 1.5, d_shadow));
                            let shadow_mult = if use_backdrop_invert { 0.75 } else { 1.0 };
                            let s_a = shadow_cov * arrow_shadow_a * cursor_presence * shadow_mult;
                            if s_a > 0.0005 {
                                let shadow_col = arrow_shadow_rgb;
                                let inv_s = 1.0 - s_a;
                                for c in 0..3 {
                                    out_rgb[c] = shadow_col[c] * s_a + out_rgb[c] * inv_s;
                                }
                                out_a = s_a + out_a * inv_s;
                            }
                        }

                        let aura_fade = cursor_presence * (0.22 + glow_boost * 0.85);
                        let breath_aura_base = breath_wave * 0.50 * cursor_presence;
                        if (show_arrow || breath_wave > 0.005)
                            && (aura_fade > 0.01 || breath_aura_base > 0.005)
                            && d_fused < aura_r
                        {
                            let a_exp = if d_fused <= 0.0 {
                                1.0
                            } else {
                                (-d_fused * inv_aura_half).exp()
                            };
                            let aura_cov = a_exp * (1.0 - smoothstep(0.0, aura_r, d_fused));
                            let base_aura_a = if show_arrow && !use_backdrop_invert {
                                saturate(base_aura_edge_a * aura_fade * 0.42 * glow_alpha_boost)
                            } else {
                                0.0
                            };
                            let a_a = saturate(
                                aura_cov * (base_aura_a + breath_aura_base) * outside_mask,
                            );
                            if a_a > 0.0005 {
                                let inv_au = 1.0 - a_a;
                                for c in 0..3 {
                                    out_rgb[c] = aura_color_rgb[c] * a_a + out_rgb[c] * inv_au;
                                }
                                out_a = a_a + out_a * inv_au;
                            }
                        }
                    }

                    // per-pixel backdrop invert sampling
                    let mut has_sampled_inv = false;
                    let mut sampled_inv_rgb = [1.0f32, 1.0, 1.0];
                    let mut sampled_inv_luma = 1.0f32;
                    let mut sampled_gray_prox = 0.0f32;
                    let ensure_backdrop_inv =
                        |has: &mut bool, rgb: &mut [f32; 3], luma: &mut f32, gray: &mut f32| {
                            if *has {
                                return;
                            }
                            *has = true;
                            if is_bw_invert {
                                *rgb = if bw_light_on_dark {
                                    [0.97, 0.98, 1.00]
                                } else {
                                    [0.06, 0.08, 0.11]
                                };
                                *luma = if bw_light_on_dark { 0.98 } else { 0.07 };
                                *gray = 0.85;
                                return;
                            }
                            if let Some(bd) = backdrop {
                                let bg = bd.sample_rgb(origin_xi + x, origin_yi + y);
                                *rgb = [1.0 - bg[0], 1.0 - bg[1], 1.0 - bg[2]];
                                let bg_luma = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2];
                                let bg_max = bg[0].max(bg[1]).max(bg[2]);
                                let bg_min = bg[0].min(bg[1]).min(bg[2]);
                                let bg_chroma = bg_max - bg_min;
                                *gray = (1.0 - smoothstep(0.05, 0.22, (bg_luma - 0.5).abs()))
                                    * (1.0 - smoothstep(0.08, 0.28, bg_chroma));
                                if *gray > 0.001 {
                                    for c in 0..3 {
                                        rgb[c] = lerp(rgb[c], head_mid_gray_target, *gray * 0.82);
                                    }
                                }
                                *luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
                            }
                        };

                    // Layer C: unified body
                    if body_a > 0.0005 {
                        let rest_grad_rgb: [f32; 3];
                        if use_backdrop_invert && near_head && cursor_presence > 0.005 {
                            ensure_backdrop_inv(
                                &mut has_sampled_inv,
                                &mut sampled_inv_rgb,
                                &mut sampled_inv_luma,
                                &mut sampled_gray_prox,
                            );
                            let mut rg = sampled_inv_rgb;
                            if cursor_style == 4 && arrow_factor > 0.05 && cursor_presence > 0.02 {
                                let side_pos = rel.x * (-sa) + rel.y * ca;
                                let wing_side = smoothstep(-0.75 * dpi, 0.75 * dpi, side_pos);
                                let fold_delta = if sampled_inv_luma > 0.5 {
                                    lerp(-0.14, 0.02, wing_side)
                                } else {
                                    lerp(0.14, 0.0, wing_side)
                                };
                                let w = arrow_factor * cursor_presence;
                                for c in 0..3 {
                                    rg[c] = saturate(rg[c] + fold_delta * w);
                                }
                            }
                            if cursor_style == 5 && arrow_factor > 0.05 && cursor_presence > 0.02 {
                                let core_hot = smoothstep(-0.5 * dpi, -2.6 * dpi, d_cursor);
                                let target_c = if sampled_inv_luma > 0.5 { 1.0 } else { 0.28 };
                                for c in 0..3 {
                                    rg[c] = saturate(lerp(
                                        rg[c],
                                        target_c,
                                        0.42 * core_hot * arrow_factor * cursor_presence,
                                    ));
                                }
                            }
                            rest_grad_rgb = rg;
                        } else {
                            let mut base_fill = arrow_fill_rgb;
                            if use_rainbow_cursor && near_head {
                                let rb_phase = time_sec * 1.65
                                    + (rel.x * 0.030 + rel.y * 0.030) / dpi.max(0.5);
                                base_fill = [
                                    0.56 + 0.44 * rb_phase.cos(),
                                    0.56 + 0.44 * (rb_phase + 2.094_395_1).cos(),
                                    0.56 + 0.44 * (rb_phase + 4.188_790_2).cos(),
                                ];
                            }
                            let grad_t = saturate((rel.y + cursor_size * 0.35) * inv_cursor_grad);
                            let mut rg = [0.0f32; 3];
                            for c in 0..3 {
                                rg[c] = saturate(lerp(
                                    base_fill[c] * 1.04,
                                    base_fill[c] * 0.91,
                                    grad_t,
                                ));
                            }
                            if cursor_style == 4 && arrow_factor > 0.05 && cursor_presence > 0.02 {
                                let side_pos = rel.x * (-sa) + rel.y * ca;
                                let wing_side = smoothstep(-0.75 * dpi, 0.75 * dpi, side_pos);
                                let fold_shade = lerp(0.81, 1.03, wing_side);
                                let w = arrow_factor * cursor_presence;
                                for c in 0..3 {
                                    rg[c] = saturate(lerp(rg[c], rg[c] * fold_shade, w));
                                }
                            }
                            if cursor_style == 5 && arrow_factor > 0.05 && cursor_presence > 0.02 {
                                let core_hot = smoothstep(-0.5 * dpi, -2.6 * dpi, d_cursor);
                                let k = core_hot * arrow_factor * cursor_presence;
                                for c in 0..3 {
                                    let hot = lerp(rg[c], 1.0, 0.58);
                                    rg[c] = saturate(lerp(rg[c], hot, k));
                                }
                            }
                            rest_grad_rgb = rg;
                        }
                        let mut rest_grad = rest_grad_rgb;
                        if breath_wave > 0.005 && cursor_presence > 0.02 {
                            let breath_tint = [
                                lerp(trail_core_rgb[0], 1.0, 0.42),
                                lerp(trail_core_rgb[1], 1.0, 0.42),
                                lerp(trail_core_rgb[2], 1.0, 0.42),
                            ];
                            let k = 0.22 * breath_wave * cursor_presence;
                            for c in 0..3 {
                                rest_grad[c] = saturate(lerp(rest_grad[c], breath_tint[c], k));
                            }
                        }
                        let color_mix = saturate(cursor_cov * cursor_presence);
                        let inv_b = 1.0 - body_a;
                        for c in 0..3 {
                            let body_rgb = lerp(dynamic_trail_core[c], rest_grad[c], color_mix);
                            out_rgb[c] = body_rgb * body_a + out_rgb[c] * inv_b;
                        }
                        out_a = body_a + out_a * inv_b;
                    }

                    // SlashLight
                    if slash_z > 0.0 && (blade > 0.0 || tile_slash_head) {
                        let mut highlight = 0.0f32;
                        let mut glow = 0.0f32;
                        if tile_slash_head {
                            let along = rel.x * slash_x + rel.y * slash_y;
                            let across = rel.x * (-slash_y) + rel.y * slash_x;
                            let qx =
                                (along / if along < 0.0 { 1.85 } else { 0.84 }) * slash_scale_inv;
                            let qy = (across / 0.63) * slash_scale_inv;
                            let dist2 = qx * qx + qy * qy;
                            if dist2 < 2.2 {
                                highlight = 1.0 - smoothstep(0.0, 1.0, dist2);
                                glow = 1.0 - smoothstep(0.0, 2.2, dist2);
                            }
                        }
                        let core = blade.max(highlight);
                        let la = (0.86 * core + 0.14 * glow) * slash_z;
                        if la > 0.0005 {
                            let inv_l = 1.0 - la;
                            for c in 0..3 {
                                let lrgb = lerp(trail_core_rgb[c], 1.0, 0.30 + 0.65 * core);
                                out_rgb[c] = lrgb * la + out_rgb[c] * inv_l;
                            }
                            out_a = la + out_a * inv_l;
                        }
                    }

                    // Layer D: contrast rim (+ PaperPlane fold crease)
                    if show_arrow && near_head && rim_presence > 0.005 {
                        if cursor_style == 4 && arrow_factor > 0.05 && d_cursor < -0.15 * dpi {
                            let p_loc =
                                V2::new(rel.x * ca + rel.y * sa, rel.x * (-sa) + rel.y * ca);
                            let d_crease = sd_segment(
                                p_loc,
                                V2::new(-cursor_size * 0.04, 0.0),
                                V2::new(-cursor_size * 0.94, 0.0),
                            );
                            let crease_w = (0.45 * dpi).max(cursor_size * 0.022);
                            let crease_mask =
                                (1.0 - smoothstep(
                                    crease_w * 0.45,
                                    crease_w + aa_cursor * 0.75,
                                    d_crease,
                                )) * smoothstep(0.0, -aa_cursor * 0.9, d_cursor);
                            if crease_mask > 0.001 {
                                let mut crease_col = arrow_rim_rgb;
                                let mut crease_strength = arrow_rim_a * 0.54;
                                if use_backdrop_invert {
                                    ensure_backdrop_inv(
                                        &mut has_sampled_inv,
                                        &mut sampled_inv_rgb,
                                        &mut sampled_inv_luma,
                                        &mut sampled_gray_prox,
                                    );
                                    crease_col = if sampled_inv_luma > 0.5 {
                                        [0.08, 0.10, 0.14]
                                    } else {
                                        [0.90, 0.92, 0.96]
                                    };
                                    crease_strength = 0.48;
                                }
                                let crease_a =
                                    crease_mask * crease_strength * rim_presence * arrow_factor;
                                if crease_a > 0.0005 {
                                    let inv_cr = 1.0 - crease_a;
                                    for c in 0..3 {
                                        out_rgb[c] = crease_col[c] * crease_a + out_rgb[c] * inv_cr;
                                    }
                                    out_a = crease_a + out_a * inv_cr;
                                }
                            }
                        }
                        if use_backdrop_invert {
                            let inv_rim_inner = -0.35 * dpi;
                            let inv_rim_outer = (0.72 + 0.35 * slender_factor) * dpi;
                            if d_cursor > inv_rim_inner - aa_cursor
                                && d_cursor < inv_rim_outer + aa_cursor
                            {
                                ensure_backdrop_inv(
                                    &mut has_sampled_inv,
                                    &mut sampled_inv_rgb,
                                    &mut sampled_inv_luma,
                                    &mut sampled_gray_prox,
                                );
                                let rim_mask = smoothstep(
                                    inv_rim_inner - aa_cursor,
                                    inv_rim_inner * 0.15,
                                    d_cursor,
                                ) * (1.0
                                    - smoothstep(
                                        inv_rim_outer * 0.25,
                                        inv_rim_outer + aa_cursor,
                                        d_cursor,
                                    ));
                                let inv_rim_rgb = if sampled_inv_luma > 0.5 {
                                    [0.06, 0.07, 0.10]
                                } else {
                                    [0.95, 0.96, 0.98]
                                };
                                let rim_a =
                                    rim_mask * lerp(0.42, 0.90, sampled_gray_prox) * rim_presence;
                                if rim_a > 0.0005 {
                                    let inv_r = 1.0 - rim_a;
                                    for c in 0..3 {
                                        out_rgb[c] = inv_rim_rgb[c] * rim_a + out_rgb[c] * inv_r;
                                    }
                                    out_a = rim_a + out_a * inv_r;
                                }
                            }
                        } else if d_cursor > -rim_width - aa_cursor
                            && d_cursor < aa_cursor * 0.72 + outer_extend
                        {
                            let rim_mask =
                                smoothstep(-rim_width - aa_cursor, -rim_width * 0.25, d_cursor)
                                    * (1.0
                                        - smoothstep(
                                            -aa_cursor * 0.25,
                                            aa_cursor * 0.72 + outer_extend,
                                            d_cursor,
                                        ));
                            let rim_a = rim_mask * arrow_rim_a * rim_presence;
                            if rim_a > 0.0005 {
                                let inv_r = 1.0 - rim_a;
                                for c in 0..3 {
                                    out_rgb[c] = arrow_rim_rgb[c] * rim_a + out_rgb[c] * inv_r;
                                }
                                out_a = rim_a + out_a * inv_r;
                            }
                        }
                    }

                    // Layer E: click ripple
                    if tile_click {
                        let dx = pix.x - click_pos.x;
                        let dy = pix.y - click_pos.y;
                        let ring_dist =
                            ((dx * dx + dy * dy).sqrt() - click_ring_r).abs() - (0.75 * dpi);
                        if ring_dist < 0.9 * dpi {
                            let ring_cov = 1.0 - smoothstep(-0.6 * dpi, 0.9 * dpi, ring_dist);
                            let ring_a = ring_cov * click_base_a;
                            if ring_a > 0.0005 {
                                let inv_c = 1.0 - ring_a;
                                for c in 0..3 {
                                    out_rgb[c] = trail_core_rgb[c] * ring_a + out_rgb[c] * inv_c;
                                }
                                out_a = ring_a + out_a * inv_c;
                            }
                        }
                    }

                    if out_a > 0.0005 {
                        let final_a = saturate(out_a * master_opacity);
                        let final_r = (out_rgb[0] * master_opacity).clamp(0.0, final_a);
                        let final_g = (out_rgb[1] * master_opacity).clamp(0.0, final_a);
                        let final_b = (out_rgb[2] * master_opacity).clamp(0.0, final_a);
                        let off = row_off + (x as usize) * 4;
                        store_premul_bgra(
                            &mut target.bgra[off..off + 4],
                            final_r,
                            final_g,
                            final_b,
                            final_a,
                        );
                    }
                }
            }
        }
    }

    // 6. sparks pass
    if !snap.sparks.is_empty() {
        let spark_tint = [
            lerp(trail_edge_rgb[0], trail_core_rgb[0], 0.48),
            lerp(trail_edge_rgb[1], trail_core_rgb[1], 0.48),
            lerp(trail_edge_rgb[2], trail_core_rgb[2], 0.48),
        ];
        let spark_count = snap.sparks.len().min(MAX_SPARKS);
        for sp in snap.sparks.iter().take(spark_count) {
            if sp.alpha <= 0.001 {
                continue;
            }
            let sx = sp.x - origin_x;
            let sy = sp.y - origin_y;
            let half_len = (sp.dx * sp.dx + sp.dy * sp.dy).sqrt().max(0.001);
            let ax = sp.dx / half_len;
            let ay = sp.dy / half_len;
            let px_axis = -ay;
            let py_axis = ax;
            let rad = sp.radius;
            let ext_x = half_len + 3.0 * rad + 1.0;
            let ext_y = 3.0 * rad + 1.0;
            let hw = ax.abs() * ext_x + px_axis.abs() * ext_y + 1.0;
            let hh = ay.abs() * ext_x + py_axis.abs() * ext_y + 1.0;

            let x0 = rx0.max((sx - hw).floor() as i32);
            let y0 = ry0.max((sy - hh).floor() as i32);
            let x1 = rx1.min((sx + hw).ceil() as i32);
            let y1 = ry1.min((sy + hh).ceil() as i32);
            if x0 >= x1 || y0 >= y1 {
                continue;
            }
            let inv_axis_x = 1.0 / (half_len + rad);
            let inv_axis_y = 1.0 / (rad + 0.45);
            let inv_halo_x = 1.0 / (half_len + 2.7 * rad);
            let inv_halo_y = 1.0 / (2.7 * rad + 0.45);
            let sp_bright = sp.alpha * master_opacity;
            for y in y0..y1 {
                let dy = (y as f32 + 0.5) - sy;
                let row_off = (y as usize) * stride;
                for x in x0..x1 {
                    let dx = (x as f32 + 0.5) - sx;
                    let mut qx = dx * ax + dy * ay;
                    let qy = dx * px_axis + dy * py_axis;
                    qx += 0.18 * half_len;
                    qx *= if qx < 0.0 { 1.08 } else { 0.94 };
                    let hx = qx * inv_halo_x;
                    let hy = qy * inv_halo_y;
                    let h2 = hx * hx + hy * hy;
                    if h2 >= 1.0 {
                        continue;
                    }
                    let cx = qx * inv_axis_x;
                    let cy = qy * inv_axis_y;
                    let c2 = cx * cx + cy * cy;
                    let core = if c2 < 1.0 {
                        1.0 - smoothstep(0.0, 1.0, c2)
                    } else {
                        0.0
                    };
                    let halo = 1.0 - smoothstep(0.0, 1.0, h2);
                    let alpha = (0.74 * core + 0.26 * halo) * sp_bright;
                    if alpha <= 0.0005 {
                        continue;
                    }
                    let off = row_off + (x as usize) * 4;
                    let rgb = [
                        lerp(spark_tint[0], 1.0, 0.28 + 0.65 * core),
                        lerp(spark_tint[1], 1.0, 0.28 + 0.65 * core),
                        lerp(spark_tint[2], 1.0, 0.28 + 0.65 * core),
                    ];
                    blend_over_premul_bgra(
                        &mut target.bgra[off..off + 4],
                        rgb[0] * alpha,
                        rgb[1] * alpha,
                        rgb[2] * alpha,
                        alpha,
                    );
                }
            }
        }
    }
}
