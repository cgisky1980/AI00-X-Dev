//! 2D 有向距离场（SDF）光标造型库。
//!
//! 逐项移植自 lyfiiu/FluidCursor 的 `cursor_guard.h` 形状枚举与
//! `sdf_rasterizer.cpp` 的 SDF 造型 / 跨形状 morph（MIT）。

#![allow(clippy::too_many_arguments)]

pub const PI: f32 = std::f32::consts::PI;
pub const TWO_PI: f32 = std::f32::consts::TAU;
/// 标准左上指针静止朝向（屏幕 Y 向下坐标系，约 -116°）。
pub const REST_ANGLE_RAD: f32 = -2.024_582;

pub const SHAPE_ARROW: i32 = 0;
pub const SHAPE_HAND: i32 = 1;
pub const SHAPE_IBEAM: i32 = 2;
pub const SHAPE_RESIZE_H: i32 = 3;
pub const SHAPE_RESIZE_V: i32 = 4;
pub const SHAPE_RESIZE_NWSE: i32 = 5;
pub const SHAPE_RESIZE_NESW: i32 = 6;
pub const SHAPE_CROSS: i32 = 7;
pub const SHAPE_MOVE_ALL: i32 = 8;
pub const SHAPE_APP_STARTING: i32 = 9;
pub const SHAPE_WAIT: i32 = 10;
pub const SHAPE_NO: i32 = 11;
pub const SHAPE_HELP: i32 = 12;
pub const SHAPE_UP_ARROW: i32 = 13;
pub const SHAPE_PIN: i32 = 14;
pub const SHAPE_PERSON: i32 = 15;
pub const SHAPE_GRAB: i32 = 16;
pub const SHAPE_GRABBING: i32 = 17;
pub const SHAPE_PAN_ALL: i32 = 18;
pub const SHAPE_PAN_V: i32 = 19;
pub const SHAPE_PAN_H: i32 = 20;
pub const SHAPE_PAN_N: i32 = 21;
pub const SHAPE_PAN_NW: i32 = 28;
pub const SHAPE_ZOOM_IN: i32 = 29;
pub const SHAPE_ZOOM_OUT: i32 = 30;
pub const SHAPE_CELL: i32 = 31;
pub const SHAPE_COL_RESIZE: i32 = 32;
pub const SHAPE_ROW_RESIZE: i32 = 33;
pub const SHAPE_VERT_TEXT: i32 = 34;
pub const SHAPE_COPY: i32 = 35;
pub const SHAPE_ALIAS: i32 = 36;
pub const SHAPE_RIGHT_ARROW: i32 = 37;
pub const SHAPE_COUNT: i32 = 38;

/// 由系统透明光标槽位覆盖的 16 个标准形状上限（Grab 起为应用私有形状）。
pub const STANDARD_SLOT_COUNT: usize = 16;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct V2 {
    pub x: f32,
    pub y: f32,
}

#[allow(clippy::should_implement_trait)]
impl V2 {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }

    pub fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y)
    }

    pub fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y)
    }

    pub fn mul(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s)
    }

    pub fn div(self, s: f32) -> Self {
        Self::new(self.x / s, self.y / s)
    }

    pub fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y
    }

    pub fn len(self) -> f32 {
        (self.x * self.x + self.y * self.y).sqrt()
    }
}

#[inline]
pub fn saturate(x: f32) -> f32 {
    x.clamp(0.0, 1.0)
}

#[inline]
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
pub fn lerp_v2(a: V2, b: V2, t: f32) -> V2 {
    V2::new(lerp(a.x, b.x, t), lerp(a.y, b.y, t))
}

#[inline]
pub fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = saturate((x - e0) / (e1 - e0));
    t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn smin(a: f32, b: f32, k: f32) -> f32 {
    if k <= 1e-4 {
        return a.min(b);
    }
    let h = (k - (a - b).abs()).max(0.0) / k;
    a.min(b) - h * h * k * 0.25
}

#[inline]
pub fn smax(a: f32, b: f32, k: f32) -> f32 {
    -smin(-a, -b, k)
}

#[inline]
pub fn sd_segment(p: V2, a: V2, b: V2) -> f32 {
    let pa = p.sub(a);
    let ba = b.sub(a);
    let h = saturate(pa.dot(ba) / ba.dot(ba).max(1e-6));
    pa.sub(ba.mul(h)).len()
}

#[inline]
fn sd_rounded_box(p: V2, b: V2, r: f32) -> f32 {
    let qx = p.x.abs() - b.x + r;
    let qy = p.y.abs() - b.y + r;
    let mx = qx.max(0.0);
    let my = qy.max(0.0);
    qx.max(qy).min(0.0) + (mx * mx + my * my).sqrt() - r
}

#[inline]
fn sd_arc_ring(p: V2, spin_angle: f32, half_aperture: f32, radius: f32, thick: f32) -> f32 {
    let ca = (-spin_angle).cos();
    let sa = (-spin_angle).sin();
    let q = V2::new(p.x * ca - p.y * sa, (p.x * sa + p.y * ca).abs());
    let sc = V2::new(half_aperture.cos(), half_aperture.sin());
    let d = if sc.y * q.x > sc.x * q.y {
        q.sub(sc.mul(radius)).len()
    } else {
        (q.len() - radius).abs()
    };
    d - thick
}

#[inline]
fn sd_triangle(p: V2, p0: V2, p1: V2, p2: V2) -> f32 {
    let e0 = p1.sub(p0);
    let e1 = p2.sub(p1);
    let e2 = p0.sub(p2);

    let v0 = p.sub(p0);
    let v1 = p.sub(p1);
    let v2 = p.sub(p2);

    let pq0 = v0.sub(e0.mul(saturate(v0.dot(e0) / e0.dot(e0).max(1e-6))));
    let pq1 = v1.sub(e1.mul(saturate(v1.dot(e1) / e1.dot(e1).max(1e-6))));
    let pq2 = v2.sub(e2.mul(saturate(v2.dot(e2) / e2.dot(e2).max(1e-6))));

    let cross_area = e0.x * e2.y - e0.y * e2.x;
    let s = if cross_area >= 0.0 { 1.0 } else { -1.0 };

    let d0x = pq0.dot(pq0);
    let d0y = s * (v0.x * e0.y - v0.y * e0.x);
    let d1x = pq1.dot(pq1);
    let d1y = s * (v1.x * e1.y - v1.y * e1.x);
    let d2x = pq2.dot(pq2);
    let d2y = s * (v2.x * e2.y - v2.y * e2.x);

    let min_x = d0x.min(d1x).min(d2x);
    let min_y = d0y.min(d1y).min(d2y);

    let inside = if min_y > 0.0 { -1.0 } else { 1.0 };
    min_x.max(0.0).sqrt() * inside
}

#[inline]
pub fn is_arrow_like_shape(s: i32) -> bool {
    matches!(
        s,
        SHAPE_ARROW
            | SHAPE_APP_STARTING
            | SHAPE_HELP
            | SHAPE_PIN
            | SHAPE_PERSON
            | SHAPE_COPY
            | SHAPE_ALIAS
    )
}

#[inline]
fn is_resize_shape(s: i32) -> bool {
    (SHAPE_RESIZE_H..=SHAPE_RESIZE_NESW).contains(&s)
}

#[inline]
fn is_pan_center_shape(s: i32) -> bool {
    (SHAPE_PAN_ALL..=SHAPE_PAN_H).contains(&s)
}

#[inline]
fn is_pan_dir_shape(s: i32) -> bool {
    (SHAPE_PAN_N..=SHAPE_PAN_NW).contains(&s)
}

#[inline]
fn is_pan_shape(s: i32) -> bool {
    (SHAPE_PAN_ALL..=SHAPE_PAN_NW).contains(&s)
}

#[inline]
fn pan_dir_angle(s: i32) -> f32 {
    (-0.5 * PI) + (s - SHAPE_PAN_N) as f32 * (0.25 * PI)
}

#[inline]
fn resize_axis_angle(s: i32) -> f32 {
    if s == SHAPE_RESIZE_H {
        0.0
    } else if s == SHAPE_RESIZE_V {
        PI * 0.5
    } else if s == SHAPE_RESIZE_NWSE {
        PI * 0.25
    } else {
        -PI * 0.25
    }
}

#[inline]
fn lerp_angle_shortest(a: f32, b: f32, t: f32) -> f32 {
    let mut d = b - a;
    if d > PI {
        d -= 2.0 * PI;
    }
    if d < -PI {
        d += 2.0 * PI;
    }
    a + d * t
}

#[inline]
fn lerp_symmetric_axis(a: f32, b: f32, t: f32) -> f32 {
    let mut d = b - a;
    if d > PI * 0.5 {
        d -= PI;
    }
    if d < -PI * 0.5 {
        d += PI;
    }
    a + d * t
}

fn sd_grab_shape(rel: V2, l: f32, grip: f32) -> f32 {
    let p = rel.div(l.max(1.0));
    let palm = sd_rounded_box(p.sub(V2::new(0.025, 0.110)), V2::new(0.330, 0.260), 0.205);
    let index = sd_segment(
        p,
        V2::new(-0.222, 0.012),
        lerp_v2(V2::new(-0.337, -0.448), V2::new(-0.234, -0.224), grip),
    ) - 0.084;
    let middle = sd_segment(
        p,
        V2::new(-0.057, -0.030),
        lerp_v2(V2::new(-0.105, -0.556), V2::new(-0.063, -0.267), grip),
    ) - 0.086;
    let ring = sd_segment(
        p,
        V2::new(0.106, -0.025),
        lerp_v2(V2::new(0.132, -0.485), V2::new(0.106, -0.236), grip),
    ) - 0.081;
    let little = sd_segment(
        p,
        V2::new(0.252, 0.051),
        lerp_v2(V2::new(0.360, -0.321), V2::new(0.260, -0.187), grip),
    ) - 0.074;
    let fingers = index.min(middle).min(ring.min(little));
    let mut hand = smin(palm, fingers, 0.058);

    let tuck = smoothstep(0.08, 0.93, grip);
    let thumb_tip = lerp_v2(V2::new(-0.523, -0.123), V2::new(-0.102, 0.032), tuck);
    let thumb_base = V2::new(-0.175, 0.219);
    let thumb = sd_segment(p, thumb_base, thumb_tip) - 0.095;
    hand = smin(hand, thumb, 0.078);

    let curl = smoothstep(0.30, 1.0, grip);
    let groove1 = V2::new(p.x + 0.149, (p.y + 0.142).max(0.0)).len();
    let groove2 = V2::new(p.x - 0.023, (p.y + 0.161).max(0.0)).len();
    let groove3 = V2::new(p.x - 0.183, (p.y + 0.109).max(0.0)).len();
    let groove = groove1.min(groove2).min(groove3);
    hand = hand.max(0.008 - groove - 0.125 * (1.0 - curl));
    hand * l
}

/// 每帧预计算的飞镖 / 经典箭头 / 纸飞机 / 闪电几何。
#[derive(Debug, Clone, Copy, Default)]
pub struct PrecompDart {
    fwd: V2,
    side: V2,
    a: V2,
    b: V2,
    c: V2,
    pp_tip: V2,
    pp_keel: V2,
    pp_wl: V2,
    pp_il: V2,
    pp_ir: V2,
    pp_wr: V2,
    lb_tip: V2,
    lb_tail: V2,
    lb_p0: V2,
    lb_p1: V2,
    lb_p2: V2,
    lb_p3: V2,
    lb_p4: V2,
    lb_p5: V2,
    back_x: f32,
    r_corner: f32,
    half_w: f32,
    tri_blend: f32,
    has_tri: bool,
    is_classic: bool,
    is_paper_plane: bool,
    is_lightning: bool,
    notch_vis: f32,
    notch_center: V2,
    notch_r: f32,
    notch_k: f32,
    stem_vis: f32,
    stem_start: f32,
    stem_end: f32,
    stem_r: f32,
    stem_k: f32,
    rest_fwd_shift: f32,
    rest_side_shift: f32,
}

impl PrecompDart {
    pub fn build(
        l: f32,
        r_head: f32,
        ca: f32,
        sa: f32,
        morph: f32,
        curve_spin: f32,
        cursor_style: i32,
        grow_mode: bool,
    ) -> Self {
        let mut d = Self {
            fwd: V2::new(ca, sa),
            side: V2::new(-sa, ca),
            is_classic: cursor_style == 1,
            is_paper_plane: cursor_style == 4,
            is_lightning: cursor_style == 5,
            ..Self::default()
        };
        let mid_pulse = (saturate(morph) * PI).sin();
        let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

        if d.is_lightning {
            let base_tip_r = l * 0.016;
            let (len_scale, w_scale, pivot_x, asym) = if grow_mode {
                let grow = 1.0 - saturate(morph);
                let g_len = smoothstep(0.02, 0.88, grow).powf(0.82);
                let g_wing = smoothstep(0.06, 0.90, grow).powf(0.90);
                let g_corner = smoothstep(0.04, 0.68, grow);
                d.r_corner = lerp(target_head_r, base_tip_r, g_corner);
                (g_len, g_wing, 0.0, 0.0)
            } else {
                let m_wing = smoothstep(0.06, 0.80, morph);
                let m_len = smoothstep(0.08, 0.88, morph);
                let m_corner = smoothstep(0.18, 0.88, morph);
                let m_merge = smoothstep(0.32, 0.96, morph);
                d.r_corner = lerp(base_tip_r, target_head_r, m_corner);
                (
                    1.0 - m_len,
                    1.0 - m_wing.powf(0.85),
                    lerp(-l * 0.44, 0.0, m_merge),
                    curve_spin.clamp(-1.0, 1.0) * mid_pulse * 0.14,
                )
            };
            let tip_x = lerp(pivot_x, -base_tip_r, len_scale);
            let tail_x = lerp(pivot_x, -(l * 1.06 - base_tip_r), len_scale);
            d.lb_tip = V2::new(tip_x, 0.0);
            d.lb_tail = V2::new(tail_x, 0.0);
            let max_w = (l * 0.27) * w_scale;
            d.has_tri = max_w > 0.15 && (tip_x - tail_x).abs() > 0.15;
            d.tri_blend = smoothstep(0.15, 1.0, max_w);
            d.lb_p0 = V2::new(tip_x, 0.0);
            d.lb_p1 = V2::new(
                lerp(pivot_x, -(l * 0.56 - base_tip_r), len_scale),
                ((l * 0.27 - base_tip_r) * w_scale * (1.0 + asym)).max(0.0),
            );
            d.lb_p4 = V2::new(
                lerp(pivot_x, -(l * 0.58 - base_tip_r), len_scale),
                -((l * 0.04) * w_scale).max(0.0),
            );
            d.lb_p2 = V2::new(
                lerp(pivot_x, -(l * 0.46 - base_tip_r), len_scale),
                ((l * 0.04) * w_scale).max(0.0),
            );
            d.lb_p5 = V2::new(
                lerp(pivot_x, -(l * 0.50 - base_tip_r), len_scale),
                -((l * 0.27 - base_tip_r) * w_scale * (1.0 - asym)).max(0.0),
            );
            d.lb_p3 = V2::new(tail_x, (l * 0.02) * w_scale);
            return d;
        }

        if d.is_paper_plane {
            let base_tip_r = l * 0.018;
            let (tip_x, wing_x, inner_x, keel_x, wing_y_pos, wing_y_neg, inner_y_pos, inner_y_neg) =
                if grow_mode {
                    let grow = 1.0 - saturate(morph);
                    let g_tip = smoothstep(0.04, 0.72, grow);
                    let g_len = smoothstep(0.02, 0.88, grow).powf(0.82);
                    let g_wing = smoothstep(0.06, 0.90, grow).powf(0.92);
                    let g_corner = smoothstep(0.04, 0.68, grow);
                    d.r_corner = lerp(target_head_r, base_tip_r, g_corner);
                    let w_y = lerp(0.0, (l * 0.46 - base_tip_r).max(0.5), g_wing);
                    let i_y = lerp(0.0, (l * 0.10 - base_tip_r * 0.45).max(0.15), g_wing);
                    (
                        lerp(0.0, -base_tip_r, g_tip),
                        lerp(0.0, -(l * 1.04 - base_tip_r), g_len),
                        lerp(0.0, -(l * 0.80 - base_tip_r), g_len),
                        lerp(0.0, -(l * 0.96 - base_tip_r), g_len),
                        w_y,
                        w_y,
                        i_y,
                        i_y,
                    )
                } else {
                    let m_wing = smoothstep(0.06, 0.80, morph);
                    let m_len = smoothstep(0.08, 0.88, morph);
                    let m_corner = smoothstep(0.18, 0.88, morph);
                    let m_merge = smoothstep(0.32, 0.96, morph);
                    d.r_corner = lerp(base_tip_r, target_head_r, m_corner);
                    let pivot_x = lerp(-l * 0.42, 0.0, m_merge);
                    let w_scale = 1.0 - m_wing.powf(0.85);
                    let asym = curve_spin.clamp(-1.0, 1.0) * mid_pulse * 0.16;
                    let base_wy = (l * 0.46 - base_tip_r).max(0.5) * w_scale;
                    let base_iy = (l * 0.10 - base_tip_r * 0.45).max(0.15) * w_scale;
                    (
                        lerp(-base_tip_r, pivot_x, m_len),
                        lerp(-(l * 1.04 - base_tip_r), pivot_x, m_len),
                        lerp(-(l * 0.80 - base_tip_r), pivot_x, m_len),
                        lerp(-(l * 0.96 - base_tip_r), pivot_x, m_len),
                        (base_wy * (1.0 + asym)).max(0.0),
                        (base_wy * (1.0 - asym)).max(0.0),
                        (base_iy * (1.0 + asym)).max(0.0),
                        (base_iy * (1.0 - asym)).max(0.0),
                    )
                };
            d.pp_tip = V2::new(tip_x, 0.0);
            d.pp_keel = V2::new(keel_x, 0.0);
            d.pp_wl = V2::new(wing_x, wing_y_pos);
            d.pp_il = V2::new(inner_x, inner_y_pos);
            d.pp_ir = V2::new(inner_x, -inner_y_neg);
            d.pp_wr = V2::new(wing_x, -wing_y_neg);
            let max_wy = wing_y_pos.max(wing_y_neg);
            d.has_tri = max_wy > 0.15 && (tip_x - wing_x).abs() > 0.15;
            d.tri_blend = smoothstep(0.15, 1.0, max_wy);
            return d;
        }

        let base_tip_r = if d.is_classic { l * 0.055 } else { l * 0.100 };
        let body_len = if d.is_classic { l * 0.82 } else { l };
        let base_w = if d.is_classic { l * 0.385 } else { l * 0.435 };
        let rest_align = 1.0 - smoothstep(0.05, 0.50, morph);
        d.rest_side_shift = 0.48 * base_tip_r * rest_align;
        d.rest_fwd_shift = -0.05 * base_tip_r * rest_align;

        let (ax, asym) = if grow_mode {
            let grow = 1.0 - saturate(morph);
            let g_tip = smoothstep(0.04, 0.72, grow);
            let g_len = smoothstep(0.02, 0.88, grow).powf(0.82);
            let g_wing = smoothstep(0.06, 0.90, grow).powf(0.92);
            let g_corner = smoothstep(0.04, 0.68, grow);
            d.r_corner = lerp(target_head_r, base_tip_r, g_corner);
            let ax = lerp(0.0, -base_tip_r, g_tip);
            d.back_x = lerp(0.0, -(body_len - base_tip_r), g_len);
            d.half_w = lerp(0.0, (base_w - base_tip_r).max(0.5), g_wing);
            if d.is_classic {
                d.stem_vis = smoothstep(0.36, 0.94, grow);
            } else {
                d.notch_vis = smoothstep(0.32, 0.92, grow);
            }
            (ax, 0.0)
        } else {
            let m_wing = smoothstep(0.06, if d.is_classic { 0.78 } else { 0.80 }, morph);
            let m_len = smoothstep(0.08, 0.88, morph);
            let m_corner = smoothstep(0.18, 0.88, morph);
            let m_merge = smoothstep(0.32, 0.96, morph);
            d.r_corner = lerp(base_tip_r, target_head_r, m_corner);
            let pivot_x = lerp(
                if d.is_classic { -l * 0.38 } else { -l * 0.40 },
                0.0,
                m_merge,
            );
            let ax = lerp(-base_tip_r, pivot_x, m_len);
            d.back_x = lerp(-(body_len - base_tip_r), pivot_x, m_len);
            d.half_w = lerp((base_w - base_tip_r).max(0.5), 0.0, m_wing.powf(0.85));
            let asym =
                curve_spin.clamp(-1.0, 1.0) * mid_pulse * if d.is_classic { 0.15 } else { 0.18 };
            if d.is_classic {
                d.stem_vis = 1.0 - smoothstep(0.04, 0.54, morph);
            } else {
                d.notch_vis = 1.0 - smoothstep(0.05, 0.52, morph);
            }
            (ax, asym)
        };

        d.a = V2::new(ax, 0.0);
        d.has_tri = d.half_w > 0.15 && (ax - d.back_x).abs() > 0.15;
        if d.has_tri {
            let bx_off = if d.is_classic { 0.0 } else { asym * l * 0.08 };
            d.b = V2::new(d.back_x + bx_off, (d.half_w * (1.0 + asym)).max(0.0));
            d.c = V2::new(d.back_x - bx_off, -(d.half_w * (1.0 - asym)).max(0.0));
            d.tri_blend = smoothstep(0.15, 1.0, d.half_w);
        }

        if !d.is_classic && d.notch_vis > 0.001 {
            let notch_push = (1.0 - d.notch_vis) * l * 0.72;
            d.notch_center = V2::new(-(l * 1.18 + notch_push), 0.0);
            d.notch_r = l * 0.39;
            d.notch_k = l * 0.09;
        }
        if d.is_classic && d.stem_vis > 0.01 {
            d.stem_start = d.back_x * 0.78;
            d.stem_end = lerp(d.back_x, -(l * 1.12), d.stem_vis);
            d.stem_r = l * 0.088 * d.stem_vis;
            d.stem_k = 0.045 * l * d.stem_vis;
        }
        d
    }

    #[inline]
    pub fn eval(&self, rel: V2) -> f32 {
        let p_local = V2::new(rel.dot(self.fwd), rel.dot(self.side));
        if self.is_lightning {
            let d_seg = sd_segment(p_local, self.lb_tip, self.lb_tail) - self.r_corner;
            if !self.has_tri {
                return d_seg;
            }
            let d_top = sd_triangle(p_local, self.lb_p0, self.lb_p1, self.lb_p4);
            let d_bot = sd_triangle(p_local, self.lb_p3, self.lb_p5, self.lb_p2);
            let d_bolt = d_top.min(d_bot) - self.r_corner;
            if self.tri_blend >= 0.9999 {
                d_bolt
            } else {
                lerp(d_seg, d_bolt, self.tri_blend)
            }
        } else if self.is_paper_plane {
            let d_seg = sd_segment(p_local, self.pp_tip, self.pp_keel) - self.r_corner;
            if !self.has_tri {
                return d_seg;
            }
            let d1 = sd_triangle(p_local, self.pp_tip, self.pp_wl, self.pp_il);
            let d2 = sd_triangle(p_local, self.pp_tip, self.pp_il, self.pp_keel);
            let d3 = sd_triangle(p_local, self.pp_tip, self.pp_keel, self.pp_ir);
            let d4 = sd_triangle(p_local, self.pp_tip, self.pp_ir, self.pp_wr);
            let d_plane = d1.min(d2).min(d3.min(d4)) - self.r_corner;
            if self.tri_blend >= 0.9999 {
                d_plane
            } else {
                lerp(d_seg, d_plane, self.tri_blend)
            }
        } else {
            let p_arrow = V2::new(
                p_local.x - self.rest_fwd_shift,
                p_local.y + self.rest_side_shift,
            );
            let d_seg = sd_segment(p_arrow, self.a, V2::new(self.back_x, 0.0)) - self.r_corner;
            let mut d_tri = d_seg;
            if self.has_tri {
                let tri_raw = sd_triangle(p_arrow, self.a, self.b, self.c) - self.r_corner;
                d_tri = if self.tri_blend >= 0.9999 {
                    tri_raw
                } else {
                    lerp(d_seg, tri_raw, self.tri_blend)
                };
            }
            if !self.is_classic {
                if self.notch_vis > 0.001 {
                    let d_notch = p_arrow.sub(self.notch_center).len() - self.notch_r;
                    d_tri = smax(d_tri, -d_notch, self.notch_k);
                }
            } else if self.stem_vis > 0.01 {
                let d_stem = sd_segment(
                    p_arrow,
                    V2::new(self.stem_start, 0.0),
                    V2::new(self.stem_end, 0.0),
                ) - self.stem_r;
                d_tri = smin(d_tri, d_stem, self.stem_k);
            }
            d_tri
        }
    }
}

fn sd_osu_cursor(rel: V2, l: f32, r_head: f32, morph: f32, grow_mode: bool) -> f32 {
    let dist = rel.len();
    let ring_r = l * 0.40;
    let ring_t = l * 0.078;
    let d_ring = (dist - ring_r).abs() - ring_t;
    let d_dot = dist - (l * 0.105);
    let d_rest = d_ring.min(d_dot);
    if morph <= 0.001 {
        return d_rest;
    }
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);
    let d_ball = dist - target_head_r;
    if grow_mode {
        let grow = 1.0 - saturate(morph);
        let g_expand = smoothstep(0.06, 0.92, grow);
        let cur_r = lerp((target_head_r * 0.45).max(l * 0.08), ring_r, g_expand);
        let cur_t = lerp(target_head_r * 0.55, ring_t, smoothstep(0.08, 0.92, grow));
        let cur_dot_r = lerp(
            target_head_r * 0.72,
            l * 0.105,
            smoothstep(0.08, 0.90, grow),
        );
        let d_grown = ((dist - cur_r).abs() - cur_t).min(dist - cur_dot_r);
        lerp(d_grown, d_ball, smoothstep(0.68, 0.98, morph))
    } else {
        lerp(d_rest, d_ball, smoothstep(0.06, 0.82, morph))
    }
}

fn sd_dot_cursor(
    rel: V2,
    l: f32,
    r_head: f32,
    ca: f32,
    sa: f32,
    morph: f32,
    grow_mode: bool,
) -> f32 {
    let rest_r = l * 0.26;
    let mid_pulse = (saturate(morph) * PI).sin();
    let r_cur = lerp(
        rest_r,
        r_head * (1.0 - 0.10 * mid_pulse),
        smoothstep(0.05, 0.85, morph),
    );
    if grow_mode {
        return rel.len() - r_cur;
    }
    let fwd = V2::new(ca, sa);
    let side = V2::new(-sa, ca);
    let p_local = V2::new(rel.dot(fwd), rel.dot(side));
    let stretch = mid_pulse * l * 0.24;
    sd_segment(p_local, V2::new(0.0, 0.0), V2::new(-stretch, 0.0)) - r_cur
}

fn sd_arrow_shape(
    rel: V2,
    l: f32,
    r_head: f32,
    ca: f32,
    sa: f32,
    morph: f32,
    cursor_style: i32,
    grow_mode: bool,
    dart: &PrecompDart,
) -> f32 {
    match cursor_style {
        2 => sd_osu_cursor(rel, l, r_head, morph, grow_mode),
        3 => sd_dot_cursor(rel, l, r_head, ca, sa, morph, grow_mode),
        _ => dart.eval(rel),
    }
}

fn sd_hand_shape(rel: V2, l: f32) -> f32 {
    let d_index = sd_segment(rel, V2::new(0.0, 0.105 * l), V2::new(0.0, 0.58 * l)) - 0.100 * l;
    let d_middle = sd_segment(
        rel,
        V2::new(0.195 * l, 0.35 * l),
        V2::new(0.195 * l, 0.62 * l),
    ) - 0.095 * l;
    let d_ring = sd_segment(
        rel,
        V2::new(0.380 * l, 0.40 * l),
        V2::new(0.380 * l, 0.65 * l),
    ) - 0.090 * l;
    let d_pinky = sd_segment(
        rel,
        V2::new(0.545 * l, 0.48 * l),
        V2::new(0.545 * l, 0.70 * l),
    ) - 0.082 * l;
    let d_fingers = d_index.min(d_middle).min(d_ring.min(d_pinky));
    let d_palm = sd_rounded_box(
        rel.sub(V2::new(0.245 * l, 0.72 * l)),
        V2::new(0.355 * l, 0.235 * l),
        0.225 * l,
    );
    let d_thumb = sd_segment(
        rel,
        V2::new(-0.02 * l, 0.76 * l),
        V2::new(-0.23 * l, 0.54 * l),
    ) - 0.095 * l;
    let d_body = smin(d_fingers, d_palm, 0.055 * l);
    smin(d_body, d_thumb, 0.065 * l)
}

fn sd_ibeam_shape(rel: V2, l: f32, r_head: f32, morph: f32) -> f32 {
    let close = smoothstep(0.0, 0.96, morph);
    let half_h = 0.48 * l * (1.0 - close);
    let serif_w = 0.20 * l * (1.0 - smoothstep(0.0, 0.68, morph));
    let thick = lerp(0.056 * l, r_head, smoothstep(0.12, 0.96, morph));
    let d_stem = sd_segment(rel, V2::new(0.0, -half_h), V2::new(0.0, half_h)) - thick;
    let d_top =
        sd_segment(rel, V2::new(-serif_w, -half_h), V2::new(serif_w, -half_h)) - (thick * 0.92);
    let d_bot =
        sd_segment(rel, V2::new(-serif_w, half_h), V2::new(serif_w, half_h)) - (thick * 0.92);
    smin(d_stem, d_top.min(d_bot), 0.075 * l * (1.0 - close))
}

fn sd_resize_axis_shape(rel: V2, l: f32, axis_angle: f32) -> f32 {
    let ca = (-axis_angle).cos();
    let sa = (-axis_angle).sin();
    let p = V2::new(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
    let q = V2::new(p.x.abs(), p.y);
    let d_shaft = sd_segment(q, V2::new(0.0, 0.0), V2::new(0.36 * l, 0.0)) - 0.058 * l;
    let tip_r = 0.052 * l;
    let d_head = sd_triangle(
        q,
        V2::new(0.50 * l - tip_r, 0.0),
        V2::new(0.24 * l, 0.195 * l),
        V2::new(0.24 * l, -0.195 * l),
    ) - tip_r;
    smin(d_shaft, d_head, 0.038 * l)
}

fn sd_cross_shape(rel: V2, l: f32) -> f32 {
    let arm = 0.46 * l;
    let r = 0.056 * l;
    let d_h = sd_segment(rel, V2::new(-arm, 0.0), V2::new(arm, 0.0)) - r;
    let d_v = sd_segment(rel, V2::new(0.0, -arm), V2::new(0.0, arm)) - r;
    smin(d_h, d_v, 0.045 * l)
}

fn sd_move_all_shape(rel: V2, l: f32) -> f32 {
    let mut q = V2::new(rel.x.abs(), rel.y.abs());
    if q.y > q.x {
        std::mem::swap(&mut q.x, &mut q.y);
    }
    let d_shaft = sd_segment(q, V2::new(0.0, 0.0), V2::new(0.42 * l, 0.0)) - 0.052 * l;
    let tip_r = 0.042 * l;
    let d_head = sd_triangle(
        q,
        V2::new(0.56 * l - tip_r, 0.0),
        V2::new(0.35 * l, 0.145 * l),
        V2::new(0.35 * l, -0.145 * l),
    ) - tip_r;
    smin(d_shaft, d_head, 0.030 * l)
}

fn sd_wait_shape(rel: V2, l: f32, time_sec: f32) -> f32 {
    let spin_a = time_sec * 5.0;
    let half_span = 1.35 + 0.55 * (time_sec * 2.5).sin();
    let d_arc1 = sd_arc_ring(rel, spin_a, half_span, 0.36 * l, 0.068 * l);
    let d_dot = rel.len() - 0.075 * l;
    d_arc1.min(d_dot)
}

fn sd_resize_axis_shape_grow(rel: V2, l: f32, axis_angle: f32, r_head: f32, morph: f32) -> f32 {
    let grow = 1.0 - saturate(morph);
    let arm = smoothstep(0.05, 0.92, grow).powf(0.86);
    let head_w = smoothstep(0.12, 0.92, grow);
    let g_sharp = smoothstep(0.06, 0.80, grow);
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    let ca = (-axis_angle).cos();
    let sa = (-axis_angle).sin();
    let p = V2::new(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
    let q = V2::new(p.x.abs(), p.y);

    let r_shaft = lerp(target_head_r, 0.058 * l, g_sharp);
    let d_shaft = sd_segment(q, V2::new(0.0, 0.0), V2::new(0.36 * l * arm, 0.0)) - r_shaft;

    let tip_r = lerp(target_head_r, 0.052 * l, g_sharp);
    let tip_x = lerp(0.0, 0.50 * l - 0.052 * l, arm);
    let back_x = lerp(0.0, 0.24 * l, arm);
    let wing_h = 0.195 * l * head_w;
    let mut d_out = d_shaft;
    if wing_h > 0.15 && (tip_x - back_x) > 0.15 {
        let d_head = sd_triangle(
            q,
            V2::new(tip_x, 0.0),
            V2::new(back_x, wing_h),
            V2::new(back_x, -wing_h),
        ) - tip_r;
        d_out = smin(d_shaft, d_head, 0.038 * l * head_w);
    }
    lerp(
        d_out,
        rel.len() - target_head_r,
        smoothstep(0.72, 0.98, morph),
    )
}

fn sd_cross_shape_grow(rel: V2, l: f32, r_head: f32, morph: f32) -> f32 {
    let grow = 1.0 - saturate(morph);
    let arm = 0.46 * l * smoothstep(0.05, 0.92, grow).powf(0.86);
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);
    let r = lerp(target_head_r, 0.056 * l, smoothstep(0.06, 0.80, grow));
    let d_h = sd_segment(rel, V2::new(-arm, 0.0), V2::new(arm, 0.0)) - r;
    let d_v = sd_segment(rel, V2::new(0.0, -arm), V2::new(0.0, arm)) - r;
    let d_out = smin(d_h, d_v, 0.045 * l * smoothstep(0.10, 0.90, grow));
    lerp(
        d_out,
        rel.len() - target_head_r,
        smoothstep(0.74, 0.98, morph),
    )
}

fn sd_move_all_shape_grow(rel: V2, l: f32, r_head: f32, morph: f32) -> f32 {
    let grow = 1.0 - saturate(morph);
    let arm = smoothstep(0.05, 0.92, grow).powf(0.86);
    let head_w = smoothstep(0.12, 0.92, grow);
    let g_sharp = smoothstep(0.06, 0.80, grow);
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    let mut q = V2::new(rel.x.abs(), rel.y.abs());
    if q.y > q.x {
        std::mem::swap(&mut q.x, &mut q.y);
    }
    let d_shaft = sd_segment(q, V2::new(0.0, 0.0), V2::new(0.42 * l * arm, 0.0))
        - lerp(target_head_r, 0.052 * l, g_sharp);
    let tip_r = lerp(target_head_r, 0.042 * l, g_sharp);
    let tip_x = lerp(0.0, 0.56 * l - 0.042 * l, arm);
    let back_x = lerp(0.0, 0.35 * l, arm);
    let wing_h = 0.145 * l * head_w;
    let mut d_out = d_shaft;
    if wing_h > 0.15 && (tip_x - back_x) > 0.15 {
        let d_head = sd_triangle(
            q,
            V2::new(tip_x, 0.0),
            V2::new(back_x, wing_h),
            V2::new(back_x, -wing_h),
        ) - tip_r;
        d_out = smin(d_shaft, d_head, 0.030 * l * head_w);
    }
    lerp(
        d_out,
        rel.len() - target_head_r,
        smoothstep(0.72, 0.98, morph),
    )
}

fn sd_wait_shape_grow(rel: V2, l: f32, r_head: f32, morph: f32, time_sec: f32) -> f32 {
    let grow = 1.0 - saturate(morph);
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);
    let g_expand = smoothstep(0.06, 0.92, grow);
    let spin_a = time_sec * 5.0;
    let half_span = 1.35 + 0.55 * (time_sec * 2.5).sin();
    let rad = lerp((target_head_r * 0.42).max(l * 0.08), 0.36 * l, g_expand);
    let thick = lerp(
        target_head_r * 0.56,
        0.068 * l,
        smoothstep(0.08, 0.85, grow),
    );
    let d_arc = sd_arc_ring(rel, spin_a, half_span, rad, thick);
    let d_dot = rel.len()
        - lerp(
            target_head_r * 0.65,
            0.075 * l,
            smoothstep(0.08, 0.90, grow),
        );
    lerp(
        d_arc.min(d_dot),
        rel.len() - target_head_r,
        smoothstep(0.68, 0.98, morph),
    )
}

fn sd_no_shape(rel: V2, l: f32, r_head: f32, morph: f32, grow_mode: bool) -> f32 {
    let dist = rel.len();
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);
    let d_ball = dist - target_head_r;

    if grow_mode && morph > 0.001 {
        let grow = 1.0 - saturate(morph);
        let g_ring = smoothstep(0.05, 0.92, grow);
        let g_slash = smoothstep(0.14, 0.94, grow);
        let rad = lerp((target_head_r * 0.42).max(l * 0.08), 0.37 * l, g_ring);
        let thick = lerp(
            target_head_r * 0.56,
            0.076 * l,
            smoothstep(0.08, 0.85, grow),
        );
        let d_ring = (dist - rad).abs() - thick;
        let sl = 0.255 * l * g_slash;
        let d_slash = sd_segment(rel, V2::new(-sl, -sl), V2::new(sl, sl))
            - lerp(
                target_head_r * 0.50,
                0.068 * l,
                smoothstep(0.08, 0.85, grow),
            );
        let d_out = smin(d_ring, d_slash, 0.028 * l * g_slash);
        return lerp(d_out, d_ball, smoothstep(0.68, 0.98, morph));
    }

    let d_ring_rest = (dist - 0.37 * l).abs() - 0.076 * l;
    let d_slash_rest = sd_segment(
        rel,
        V2::new(-0.255 * l, -0.255 * l),
        V2::new(0.255 * l, 0.255 * l),
    ) - 0.068 * l;
    let d_rest = smin(d_ring_rest, d_slash_rest, 0.028 * l);
    if morph <= 0.001 {
        return d_rest;
    }
    lerp(d_rest, d_ball, smoothstep(0.04, 0.86, morph))
}

fn sd_up_arrow_shape(rel: V2, l: f32, r_head: f32, morph: f32, grow_mode: bool) -> f32 {
    let base_tip_r = 0.062 * l;
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    if grow_mode && morph > 0.001 {
        let grow = 1.0 - saturate(morph);
        let g_tip = smoothstep(0.04, 0.72, grow);
        let g_len = smoothstep(0.02, 0.88, grow).powf(0.82);
        let g_wing = smoothstep(0.06, 0.90, grow).powf(0.92);
        let g_sharp = smoothstep(0.04, 0.68, grow);

        let r_corner = lerp(target_head_r, base_tip_r, g_sharp);
        let tip_y = lerp(0.0, base_tip_r, g_tip);
        let base_y = lerp(0.0, 0.48 * l, g_len);
        let half_w = lerp(0.0, 0.27 * l, g_wing);

        let a = V2::new(0.0, tip_y);
        let d_seg = sd_segment(rel, a, V2::new(0.0, base_y)) - r_corner;
        let mut d_tri = d_seg;
        if half_w > 0.15 && (base_y - tip_y) > 0.15 {
            let tri_raw =
                sd_triangle(rel, a, V2::new(half_w, base_y), V2::new(-half_w, base_y)) - r_corner;
            d_tri = lerp(d_seg, tri_raw, smoothstep(0.15, 1.0, half_w));
        }
        let stem_vis = smoothstep(0.36, 0.94, grow);
        if stem_vis > 0.01 {
            let stem_end = lerp(base_y, 0.94 * l, stem_vis);
            let d_stem = sd_segment(rel, V2::new(0.0, base_y * 0.82), V2::new(0.0, stem_end))
                - (0.078 * l * stem_vis);
            d_tri = smin(d_tri, d_stem, 0.04 * l * stem_vis);
        }
        return d_tri;
    }

    let d_head = sd_triangle(
        rel,
        V2::new(0.0, base_tip_r),
        V2::new(0.27 * l, 0.48 * l),
        V2::new(-0.27 * l, 0.48 * l),
    ) - base_tip_r;
    let d_stem = sd_segment(rel, V2::new(0.0, 0.40 * l), V2::new(0.0, 0.94 * l)) - 0.078 * l;
    let d_rest = smin(d_head, d_stem, 0.04 * l);
    if morph <= 0.001 {
        return d_rest;
    }
    lerp(
        d_rest,
        rel.len() - target_head_r,
        smoothstep(0.04, 0.86, morph),
    )
}

fn eval_arrow_badge_sdf(
    shape_id: i32,
    rel: V2,
    l: f32,
    morph: f32,
    cursor_style: i32,
    time_sec: f32,
) -> f32 {
    if shape_id == SHAPE_APP_STARTING {
        let spin_vis = 1.0 - smoothstep(0.10, 0.65, morph);
        if spin_vis <= 0.01 {
            return 1e6;
        }
        let spin_center = if cursor_style == 2 || cursor_style == 3 {
            V2::new(0.62 * l, 0.52 * l)
        } else {
            V2::new(0.84 * l, 0.58 * l)
        };
        let spin_a = time_sec * 5.4;
        let half_span = 1.35 + 0.45 * (time_sec * 2.6).sin();
        return sd_arc_ring(
            rel.sub(spin_center),
            spin_a,
            half_span,
            0.21 * l * spin_vis,
            0.048 * l * spin_vis,
        );
    }

    let badge_vis = smoothstep(0.28, 0.92, 1.0 - saturate(morph));
    if badge_vis <= 0.02 {
        return 1e6;
    }
    let badge_center = if cursor_style == 2 || cursor_style == 3 {
        V2::new(0.66 * l, 0.54 * l)
    } else {
        V2::new(0.92 * l, 0.62 * l)
    };
    let q = rel.sub(badge_center).div(badge_vis);

    if shape_id == SHAPE_HELP {
        let d_hook = sd_arc_ring(
            q.sub(V2::new(0.0, -0.105 * l)),
            1.95,
            1.25,
            0.125 * l,
            0.045 * l,
        );
        let d_neck =
            sd_segment(q, V2::new(0.088 * l, -0.015 * l), V2::new(0.0, 0.085 * l)) - 0.045 * l;
        let d_stem = sd_segment(q, V2::new(0.0, 0.075 * l), V2::new(0.0, 0.125 * l)) - 0.045 * l;
        let d_dot = q.sub(V2::new(0.0, 0.245 * l)).len() - 0.052 * l;
        return smin(
            smin(smin(d_hook, d_neck, 0.022 * l), d_stem, 0.022 * l),
            d_dot,
            0.022 * l,
        ) * badge_vis;
    }
    if shape_id == SHAPE_PIN {
        let d_top = q.sub(V2::new(0.0, -0.075 * l)).len() - 0.165 * l;
        let d_tip = sd_triangle(
            q,
            V2::new(0.0, 0.245 * l),
            V2::new(-0.132 * l, -0.015 * l),
            V2::new(0.132 * l, -0.015 * l),
        ) - 0.022 * l;
        let d_pin = smin(d_top, d_tip, 0.036 * l);
        let d_hole = q.sub(V2::new(0.0, -0.075 * l)).len() - 0.064 * l;
        return smax(d_pin, -d_hole, 0.014 * l) * badge_vis;
    }
    if shape_id == SHAPE_COPY {
        let copy_center = if cursor_style == 2 || cursor_style == 3 {
            V2::new(0.68 * l, 0.68 * l)
        } else {
            V2::new(0.86 * l, 0.90 * l)
        };
        let cq = rel.sub(copy_center).div(badge_vis);
        let d_box_outer = sd_rounded_box(cq, V2::new(0.215 * l, 0.215 * l), 0.045 * l);
        let d_box_frame = d_box_outer.abs() - 0.036 * l;
        let d_h = sd_segment(cq, V2::new(-0.115 * l, 0.0), V2::new(0.115 * l, 0.0)) - 0.034 * l;
        let d_v = sd_segment(cq, V2::new(0.0, -0.115 * l), V2::new(0.0, 0.115 * l)) - 0.034 * l;
        let d_plus = smin(d_h, d_v, 0.016 * l);
        let d_badge = d_box_frame.min(d_plus);
        let dq = cq.sub(V2::new(-0.22 * l, -0.20 * l));
        let d_doc_frame =
            sd_rounded_box(dq, V2::new(0.22 * l, 0.20 * l), 0.04 * l).abs() - 0.030 * l;
        let d_doc_cut = d_doc_frame.max(-(d_box_outer - 0.06 * l));
        return d_badge.min(d_doc_cut) * badge_vis;
    }
    if shape_id == SHAPE_ALIAS {
        let d_arc = sd_arc_ring(
            q.sub(V2::new(0.04 * l, 0.10 * l)),
            0.78,
            1.80,
            0.155 * l,
            0.042 * l,
        );
        let d_head = sd_triangle(
            q,
            V2::new(0.18 * l, -0.14 * l),
            V2::new(0.01 * l, -0.15 * l),
            V2::new(0.13 * l, 0.02 * l),
        ) - 0.024 * l;
        return smin(d_arc, d_head, 0.022 * l) * badge_vis;
    }
    let d_head = q.sub(V2::new(0.0, -0.12 * l)).len() - 0.105 * l;
    let d_shoulders = sd_rounded_box(
        q.sub(V2::new(0.0, 0.13 * l)),
        V2::new(0.195 * l, 0.105 * l),
        0.095 * l,
    );
    d_head.min(d_shoulders) * badge_vis
}

fn sd_pan_center_shape(
    rel: V2,
    l: f32,
    r_head: f32,
    morph: f32,
    shape_id: i32,
    grow_mode: bool,
) -> f32 {
    let grow = if grow_mode && morph > 0.001 {
        1.0 - saturate(morph)
    } else {
        1.0
    };
    let spread = if grow_mode && morph > 0.001 {
        smoothstep(0.05, 0.90, grow).powf(0.86)
    } else {
        1.0
    };
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    let mut d_out = rel.len()
        - lerp(
            target_head_r * 0.72,
            0.115 * l,
            smoothstep(0.06, 0.85, grow),
        );
    let chev_scale = smoothstep(0.14, 0.92, grow);
    let tip_r = 0.036 * l * chev_scale;
    let inner_d = 0.255 * l * spread;
    let tip_d = 0.485 * l * spread;
    let wing_w = 0.155 * l * chev_scale;

    if chev_scale > 0.02 {
        let q = V2::new(rel.x.abs(), rel.y.abs());
        if shape_id == SHAPE_PAN_ALL || shape_id == SHAPE_PAN_V {
            let d_v = sd_triangle(
                q,
                V2::new(0.0, tip_d),
                V2::new(wing_w, inner_d),
                V2::new(-wing_w, inner_d),
            ) - tip_r;
            d_out = d_out.min(d_v);
        }
        if shape_id == SHAPE_PAN_ALL || shape_id == SHAPE_PAN_H {
            let d_h = sd_triangle(
                q,
                V2::new(tip_d, 0.0),
                V2::new(inner_d, wing_w),
                V2::new(inner_d, -wing_w),
            ) - tip_r;
            d_out = d_out.min(d_h);
        }
    }

    if morph <= 0.001 {
        return d_out;
    }
    let d_ball = rel.len() - target_head_r;
    let t = if grow_mode {
        smoothstep(0.70, 0.98, morph)
    } else {
        smoothstep(0.04, 0.86, morph)
    };
    lerp(d_out, d_ball, t)
}

fn sd_pan_dir_shape(
    rel: V2,
    l: f32,
    dir_angle: f32,
    r_head: f32,
    morph: f32,
    grow_mode: bool,
) -> f32 {
    let grow = if grow_mode && morph > 0.001 {
        1.0 - saturate(morph)
    } else {
        1.0
    };
    let spread = if grow_mode && morph > 0.001 {
        smoothstep(0.05, 0.90, grow).powf(0.86)
    } else {
        1.0
    };
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    let ca = (-dir_angle).cos();
    let sa = (-dir_angle).sin();
    let p = V2::new(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);

    let mut d_out = p.sub(V2::new(-0.14 * l * spread, 0.0)).len()
        - lerp(
            target_head_r * 0.72,
            0.108 * l,
            smoothstep(0.06, 0.85, grow),
        );
    let chev_scale = smoothstep(0.14, 0.92, grow);
    if chev_scale > 0.02 {
        let tip_r = 0.042 * l * chev_scale;
        let tip_x = 0.42 * l * spread;
        let back_x = 0.10 * l * spread;
        let wing_w = 0.22 * l * chev_scale;
        let d_arrow = sd_triangle(
            p,
            V2::new(tip_x, 0.0),
            V2::new(back_x, wing_w),
            V2::new(back_x, -wing_w),
        ) - tip_r;
        d_out = d_out.min(d_arrow);
    }
    if morph <= 0.001 {
        return d_out;
    }
    let d_ball = rel.len() - target_head_r;
    let t = if grow_mode {
        smoothstep(0.70, 0.98, morph)
    } else {
        smoothstep(0.04, 0.86, morph)
    };
    lerp(d_out, d_ball, t)
}

fn sd_zoom_shape(
    rel: V2,
    l: f32,
    r_head: f32,
    morph: f32,
    is_zoom_in: bool,
    grow_mode: bool,
) -> f32 {
    let grow = if grow_mode && morph > 0.001 {
        1.0 - saturate(morph)
    } else {
        1.0
    };
    let spread = if grow_mode && morph > 0.001 {
        smoothstep(0.05, 0.92, grow)
    } else {
        1.0
    };
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    let lens_r = lerp((target_head_r * 0.44).max(l * 0.08), 0.31 * l, spread);
    let ring_t = lerp(
        target_head_r * 0.52,
        0.064 * l,
        smoothstep(0.08, 0.85, grow),
    );
    let d_lens = (rel.len() - lens_r).abs() - ring_t;

    let sym_w = 0.145 * l * smoothstep(0.18, 0.92, grow);
    let mut d_sym = sd_segment(rel, V2::new(-sym_w, 0.0), V2::new(sym_w, 0.0)) - 0.046 * l;
    if is_zoom_in {
        let d_v = sd_segment(rel, V2::new(0.0, -sym_w), V2::new(0.0, sym_w)) - 0.046 * l;
        d_sym = smin(d_sym, d_v, 0.020 * l);
    }

    let handle_vis = smoothstep(0.32, 0.95, grow);
    let mut d_out = d_lens.min(d_sym);
    if handle_vis > 0.02 {
        let h0 = V2::new(0.225 * l, 0.225 * l);
        let h1 = lerp_v2(h0, V2::new(0.50 * l, 0.50 * l), handle_vis);
        let d_handle = sd_segment(rel, h0, h1) - (0.068 * l * handle_vis);
        d_out = smin(d_out, d_handle, 0.025 * l * handle_vis);
    }
    if morph <= 0.001 {
        return d_out;
    }
    let d_ball = rel.len() - target_head_r;
    let t = if grow_mode {
        smoothstep(0.70, 0.98, morph)
    } else {
        smoothstep(0.04, 0.86, morph)
    };
    lerp(d_out, d_ball, t)
}

fn sd_cell_shape(rel: V2, l: f32, r_head: f32, morph: f32, grow_mode: bool) -> f32 {
    let grow = if grow_mode && morph > 0.001 {
        1.0 - saturate(morph)
    } else {
        1.0
    };
    let arm = 0.39
        * l
        * if grow_mode && morph > 0.001 {
            smoothstep(0.05, 0.92, grow).powf(0.86)
        } else {
            1.0
        };
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);
    let thick = lerp(
        target_head_r * 0.72,
        0.125 * l,
        smoothstep(0.08, 0.85, grow),
    );
    let d_h = sd_rounded_box(rel, V2::new(arm, thick), 0.055 * l);
    let d_v = sd_rounded_box(rel, V2::new(thick, arm), 0.055 * l);
    let d_out = smin(d_h, d_v, 0.028 * l);
    if morph <= 0.001 {
        return d_out;
    }
    let t = if grow_mode {
        smoothstep(0.72, 0.98, morph)
    } else {
        smoothstep(0.04, 0.86, morph)
    };
    lerp(d_out, rel.len() - target_head_r, t)
}

fn sd_split_resize_shape(
    rel: V2,
    l: f32,
    r_head: f32,
    morph: f32,
    is_row: bool,
    grow_mode: bool,
) -> f32 {
    let p = if is_row { V2::new(rel.y, -rel.x) } else { rel };
    let grow = if grow_mode && morph > 0.001 {
        1.0 - saturate(morph)
    } else {
        1.0
    };
    let spread = if grow_mode && morph > 0.001 {
        smoothstep(0.05, 0.92, grow).powf(0.86)
    } else {
        1.0
    };
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.12 * mid_pulse);

    let bar_h = 0.42 * l * spread;
    let d_bar = sd_segment(p, V2::new(0.0, -bar_h), V2::new(0.0, bar_h))
        - lerp(
            target_head_r * 0.52,
            0.058 * l,
            smoothstep(0.08, 0.85, grow),
        );
    let q = V2::new(p.x.abs(), p.y);
    let mut d_out = d_bar;
    let head_scale = smoothstep(0.14, 0.92, grow);
    if head_scale > 0.02 {
        let d_shaft = sd_segment(
            q,
            V2::new(0.11 * l * spread, 0.0),
            V2::new(0.36 * l * spread, 0.0),
        ) - (0.048 * l * head_scale);
        let tip_r = 0.040 * l * head_scale;
        let d_tri = sd_triangle(
            q,
            V2::new(0.50 * l * spread - tip_r, 0.0),
            V2::new(0.25 * l * spread, 0.18 * l * head_scale),
            V2::new(0.25 * l * spread, -0.18 * l * head_scale),
        ) - tip_r;
        d_out = d_bar.min(smin(d_shaft, d_tri, 0.026 * l * head_scale));
    }
    if morph <= 0.001 {
        return d_out;
    }
    let t = if grow_mode {
        smoothstep(0.72, 0.98, morph)
    } else {
        smoothstep(0.04, 0.86, morph)
    };
    lerp(d_out, rel.len() - target_head_r, t)
}

fn eval_hand_like_rest(shape_id: i32, p: V2, l: f32, grip: f32) -> f32 {
    if shape_id == SHAPE_HAND {
        sd_hand_shape(p, l)
    } else {
        sd_grab_shape(p, l, grip)
    }
}

fn eval_single_shape(
    shape_id: i32,
    rel: V2,
    l: f32,
    r_head: f32,
    ca: f32,
    sa: f32,
    morph: f32,
    curve_spin: f32,
    cursor_style: i32,
    time_sec: f32,
    grip: f32,
    grow_mode: bool,
    dart: &PrecompDart,
    right_dart: &PrecompDart,
) -> f32 {
    let _ = curve_spin;
    if is_arrow_like_shape(shape_id) {
        let d_arrow = sd_arrow_shape(rel, l, r_head, ca, sa, morph, cursor_style, grow_mode, dart);
        if shape_id == SHAPE_ARROW {
            return d_arrow;
        }
        return d_arrow.min(eval_arrow_badge_sdf(
            shape_id,
            rel,
            l,
            morph,
            cursor_style,
            time_sec,
        ));
    }
    if shape_id == SHAPE_RIGHT_ARROW {
        return right_dart.eval(V2::new(-rel.x, rel.y));
    }
    if shape_id == SHAPE_IBEAM {
        return sd_ibeam_shape(rel, l, r_head, morph);
    }
    if shape_id == SHAPE_NO {
        return sd_no_shape(rel, l, r_head, morph, grow_mode);
    }
    if shape_id == SHAPE_UP_ARROW {
        return sd_up_arrow_shape(rel, l, r_head, morph, grow_mode);
    }
    if is_pan_center_shape(shape_id) {
        return sd_pan_center_shape(rel, l, r_head, morph, shape_id, grow_mode);
    }
    if is_pan_dir_shape(shape_id) {
        return sd_pan_dir_shape(rel, l, pan_dir_angle(shape_id), r_head, morph, grow_mode);
    }
    if shape_id == SHAPE_ZOOM_IN || shape_id == SHAPE_ZOOM_OUT {
        return sd_zoom_shape(rel, l, r_head, morph, shape_id == SHAPE_ZOOM_IN, grow_mode);
    }
    if shape_id == SHAPE_CELL {
        return sd_cell_shape(rel, l, r_head, morph, grow_mode);
    }
    if shape_id == SHAPE_COL_RESIZE || shape_id == SHAPE_ROW_RESIZE {
        return sd_split_resize_shape(
            rel,
            l,
            r_head,
            morph,
            shape_id == SHAPE_ROW_RESIZE,
            grow_mode,
        );
    }
    if shape_id == SHAPE_VERT_TEXT {
        return sd_ibeam_shape(V2::new(rel.y, -rel.x), l, r_head, morph);
    }

    if grow_mode && morph > 0.001 {
        if is_resize_shape(shape_id) {
            return sd_resize_axis_shape_grow(rel, l, resize_axis_angle(shape_id), r_head, morph);
        }
        if shape_id == SHAPE_CROSS {
            return sd_cross_shape_grow(rel, l, r_head, morph);
        }
        if shape_id == SHAPE_MOVE_ALL {
            return sd_move_all_shape_grow(rel, l, r_head, morph);
        }
        if shape_id == SHAPE_WAIT {
            return sd_wait_shape_grow(rel, l, r_head, morph, time_sec);
        }

        let grow = 1.0 - saturate(morph);
        let s = lerp(0.26, 1.0, smoothstep(0.04, 0.92, grow).powf(0.90));
        let d_grown = eval_hand_like_rest(shape_id, rel.div(s), l, grip) * s;
        let mid_pulse = (saturate(morph) * PI).sin();
        let target_head_r = r_head * (1.0 - 0.14 * mid_pulse);
        let d_ball = rel.len() - target_head_r;
        return lerp(d_grown, d_ball, smoothstep(0.52, 0.95, morph));
    }

    let d_rest = match shape_id {
        SHAPE_HAND => sd_hand_shape(rel, l),
        SHAPE_RESIZE_H | SHAPE_RESIZE_V | SHAPE_RESIZE_NWSE | SHAPE_RESIZE_NESW => {
            sd_resize_axis_shape(rel, l, resize_axis_angle(shape_id))
        }
        SHAPE_CROSS => sd_cross_shape(rel, l),
        SHAPE_MOVE_ALL => sd_move_all_shape(rel, l),
        SHAPE_GRAB | SHAPE_GRABBING => sd_grab_shape(rel, l, grip),
        _ => sd_wait_shape(rel, l, time_sec),
    };

    if morph <= 0.001 {
        return d_rest;
    }
    let mid_pulse = (saturate(morph) * PI).sin();
    let target_head_r = r_head * (1.0 - 0.14 * mid_pulse);
    let d_ball = rel.len() - target_head_r;
    lerp(d_rest, d_ball, smoothstep(0.04, 0.86, morph))
}

fn shape_visual_center(shape_id: i32, l: f32, arrow_center_off: f32) -> V2 {
    if is_arrow_like_shape(shape_id) {
        V2::new(0.18 * l, 0.36 * l).mul(arrow_center_off)
    } else if shape_id == SHAPE_RIGHT_ARROW {
        V2::new(-0.18 * l, 0.36 * l)
    } else if shape_id == SHAPE_HAND {
        V2::new(0.14 * l, 0.44 * l)
    } else if shape_id == SHAPE_UP_ARROW {
        V2::new(0.0, 0.44 * l)
    } else {
        V2::new(0.0, 0.0)
    }
}

/// 统一光标 SDF：单形状求值 + 跨形状 / 跨造型 145ms 液态混合。
pub fn eval_unified_cursor_sdf(
    rel: V2,
    l: f32,
    r_head: f32,
    ca: f32,
    sa: f32,
    morph: f32,
    prev_shape: i32,
    curr_shape: i32,
    shape_blend: f32,
    curve_spin: f32,
    prev_cursor_style: i32,
    cursor_style: i32,
    time_sec: f32,
    grow_mode: bool,
    prev_dart: &PrecompDart,
    prev_right_dart: &PrecompDart,
    dart: &PrecompDart,
    right_dart: &PrecompDart,
) -> f32 {
    let style_diff = prev_cursor_style != cursor_style;
    if !style_diff
        && prev_shape != curr_shape
        && shape_blend > 0.001
        && shape_blend < 0.999
        && is_resize_shape(prev_shape)
        && is_resize_shape(curr_shape)
    {
        let ang = lerp_symmetric_axis(
            resize_axis_angle(prev_shape),
            resize_axis_angle(curr_shape),
            shape_blend,
        );
        if grow_mode && morph > 0.001 {
            return sd_resize_axis_shape_grow(rel, l, ang, r_head, morph);
        }
        let d_rot = sd_resize_axis_shape(rel, l, ang);
        if morph <= 0.001 {
            return d_rot;
        }
        let mid_pulse = (saturate(morph) * PI).sin();
        let target_head_r = r_head * (1.0 - 0.14 * mid_pulse);
        return lerp(
            d_rot,
            rel.len() - target_head_r,
            smoothstep(0.04, 0.86, morph),
        );
    }

    if !style_diff
        && prev_shape != curr_shape
        && shape_blend > 0.001
        && shape_blend < 0.999
        && is_pan_dir_shape(prev_shape)
        && is_pan_dir_shape(curr_shape)
    {
        let ang = lerp_angle_shortest(
            pan_dir_angle(prev_shape),
            pan_dir_angle(curr_shape),
            shape_blend,
        );
        return sd_pan_dir_shape(rel, l, ang, r_head, morph, grow_mode);
    }

    let mut prev_shape = prev_shape;
    let mut grip = if prev_shape == SHAPE_GRABBING || curr_shape == SHAPE_GRABBING {
        1.0
    } else {
        0.0
    };
    if !style_diff
        && ((prev_shape == SHAPE_GRAB && curr_shape == SHAPE_GRABBING)
            || (prev_shape == SHAPE_GRABBING && curr_shape == SHAPE_GRAB))
    {
        grip = lerp(
            (prev_shape - SHAPE_GRAB) as f32,
            (curr_shape - SHAPE_GRAB) as f32,
            shape_blend,
        );
        prev_shape = curr_shape;
    }

    let do_blend =
        (prev_shape != curr_shape || style_diff) && shape_blend > 0.001 && shape_blend < 0.999;
    if !do_blend {
        let use_prev = shape_blend <= 0.001;
        let single_id = if use_prev { prev_shape } else { curr_shape };
        let single_style = if use_prev {
            prev_cursor_style
        } else {
            cursor_style
        };
        let s_dart: &PrecompDart = if use_prev { prev_dart } else { dart };
        let s_right: &PrecompDart = if use_prev {
            prev_right_dart
        } else {
            right_dart
        };
        return eval_single_shape(
            single_id,
            rel,
            l,
            r_head,
            ca,
            sa,
            morph,
            curve_spin,
            single_style,
            time_sec,
            grip,
            grow_mode,
            s_dart,
            s_right,
        );
    }

    let prev_arrow_center_off = if prev_cursor_style == 2 || prev_cursor_style == 3 {
        0.0
    } else {
        1.0
    };
    let curr_arrow_center_off = if cursor_style == 2 || cursor_style == 3 {
        0.0
    } else {
        1.0
    };
    let c_prev = shape_visual_center(prev_shape, l, prev_arrow_center_off);
    let c_curr = shape_visual_center(curr_shape, l, curr_arrow_center_off);
    let shape_presence = 1.0 - smoothstep(0.10, 0.86, morph);
    let center_shift = c_curr.sub(c_prev).mul(shape_presence);

    let d0 = eval_single_shape(
        prev_shape,
        rel.sub(center_shift.mul(shape_blend)),
        l,
        r_head,
        ca,
        sa,
        morph,
        curve_spin,
        prev_cursor_style,
        time_sec,
        grip,
        grow_mode,
        prev_dart,
        prev_right_dart,
    );
    let d1 = eval_single_shape(
        curr_shape,
        rel.add(center_shift.mul(1.0 - shape_blend)),
        l,
        r_head,
        ca,
        sa,
        morph,
        curve_spin,
        cursor_style,
        time_sec,
        grip,
        grow_mode,
        dart,
        right_dart,
    );
    let bridge_boost = 0.032 * l * (shape_blend * PI).sin() * shape_presence;
    lerp(d0, d1, shape_blend) - bridge_boost
}

/// 细长形状权重（影响描边宽度与光晕外扩）。
pub fn shape_slender_weight(s: i32, cursor_style: i32) -> f32 {
    if matches!(
        s,
        SHAPE_IBEAM
            | SHAPE_VERT_TEXT
            | SHAPE_CROSS
            | SHAPE_WAIT
            | SHAPE_NO
            | SHAPE_ZOOM_IN
            | SHAPE_ZOOM_OUT
    ) || (is_arrow_like_shape(s) && cursor_style == 2)
    {
        return 1.0;
    }
    if is_resize_shape(s)
        || is_pan_shape(s)
        || matches!(
            s,
            SHAPE_MOVE_ALL
                | SHAPE_UP_ARROW
                | SHAPE_COL_RESIZE
                | SHAPE_ROW_RESIZE
                | SHAPE_CELL
                | SHAPE_APP_STARTING
                | SHAPE_HELP
                | SHAPE_PIN
                | SHAPE_PERSON
                | SHAPE_COPY
                | SHAPE_ALIAS
        )
    {
        return 0.50;
    }
    0.0
}
