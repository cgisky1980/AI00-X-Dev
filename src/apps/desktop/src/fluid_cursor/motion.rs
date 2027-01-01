//! 流体光标运动引擎（Rust 移植自 lyfiiu/FluidCursor `motion_engine.cpp`，MIT）。
//!
//! 负责：指针采样平滑、速度驱动的形态融合（morph）、向心 Catmull-Rom 样条拖尾、
//! 物理快门运动模糊、点击弹簧与涟漪、抖动定位（shake-to-locate）、跨形状混合、
//! 呼吸 / 自动隐藏淡出与火花粒子。

use std::collections::VecDeque;

use crate::fluid_cursor::config::{FluidCursorConfig, MorphAnimation, TrailStyle};
use crate::fluid_cursor::shapes::{smoothstep, PI, REST_ANGLE_RAD, TWO_PI};

pub const MAX_SHADER_TRAIL_POINTS: usize = 128;
pub const MAX_SPARKS: usize = 32;
pub const ANIMATION_CLOCK_PERIOD_SEC: f64 = 40.0 * std::f64::consts::PI;
const SHAPE_TRANSITION_SEC: f32 = 0.145;

#[derive(Debug, Clone, Copy, Default)]
pub struct TrailNode {
    pub x: f32,
    pub y: f32,
    pub radius: f32,
    pub alpha: f32,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SparkStreak {
    pub x: f32,
    pub y: f32,
    pub dx: f32,
    pub dy: f32,
    pub radius: f32,
    pub alpha: f32,
}

#[derive(Debug, Clone, Default)]
pub struct MotionSnapshot {
    pub head_x: f32,
    pub head_y: f32,
    pub dpi_scale: f32,
    pub time_sec: f32,
    pub morph: f32,
    pub arrow_angle: f32,
    pub speed_dip: f32,
    pub slash: f32,
    pub click_scale: f32,
    pub click_pulse: f32,
    pub click_x: f32,
    pub click_y: f32,
    pub prev_shape: i32,
    pub curr_shape: i32,
    pub prev_cursor_style: i32,
    pub shape_blend: f32,
    pub curve_spin: f32,
    pub master_opacity: f32,
    pub trail: Vec<TrailNode>,
    pub sparks: Vec<SparkStreak>,
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
    pub next_auto_hide_wake_sec: f64,
    pub is_idle: bool,
}

#[derive(Debug, Clone, Copy)]
struct RawSample {
    x: f32,
    y: f32,
    t: f64,
}

#[derive(Debug, Clone, Copy)]
struct ControlPoint {
    x: f32,
    y: f32,
    t: f64,
}

#[derive(Debug, Clone, Copy)]
struct ActivePt {
    x: f32,
    y: f32,
    u: f32,
}

#[derive(Debug, Clone, Copy)]
struct Spark {
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    dx: f32,
    dy: f32,
    birth: f64,
    lifetime: f32,
    radius: f32,
    brightness: f32,
}

struct MinStdRand {
    state: u64,
}

impl MinStdRand {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 1 } else { seed % 2_147_483_647 },
        }
    }

    fn next_f32(&mut self) -> f32 {
        // minstd_rand: x = 16807 * x mod (2^31 - 1)
        let v = (self.state * 48_271) % 2_147_483_647;
        self.state = v.max(1);
        (self.state as f64 / 2_147_483_647.0) as f32
    }
}

#[inline]
fn fast_len(dx: f32, dy: f32) -> f32 {
    (dx * dx + dy * dy).sqrt()
}

#[inline]
fn wrap_angle_delta(target: f32, current: f32) -> f32 {
    let mut d = (target - current + PI) % TWO_PI;
    if d < 0.0 {
        d += TWO_PI;
    }
    d - PI
}

#[inline]
fn lerp_angle(a: f32, b: f32, t: f32) -> f32 {
    a + wrap_angle_delta(b, a) * t.clamp(0.0, 1.0)
}

/// 向心 Catmull-Rom（alpha = 0.5）求值。
fn eval_centripetal_cr(
    p0: (f32, f32),
    p1: (f32, f32),
    p2: (f32, f32),
    p3: (f32, f32),
    u_norm: f32,
) -> (f32, f32) {
    let seg_param = |a: (f32, f32), b: (f32, f32)| -> f32 {
        let dx = b.0 - a.0;
        let dy = b.1 - a.1;
        let d2 = dx * dx + dy * dy;
        (d2.max(1e-8).sqrt().sqrt()).max(0.05)
    };
    let t0 = 0.0f32;
    let t1 = t0 + seg_param(p0, p1);
    let t2 = t1 + seg_param(p1, p2);
    let t3 = t2 + seg_param(p2, p3);
    let t = t1 + (t2 - t1) * u_norm.clamp(0.0, 1.0);

    let lerp_pt = |a: (f32, f32), b: (f32, f32), ta: f32, tb: f32, tv: f32| -> (f32, f32) {
        let denom = tb - ta;
        let w = if denom.abs() > 1e-5 {
            (tv - ta) / denom
        } else {
            0.0
        };
        (a.0 + (b.0 - a.0) * w, a.1 + (b.1 - a.1) * w)
    };

    let a1 = lerp_pt(p0, p1, t0, t1, t);
    let a2 = lerp_pt(p1, p2, t1, t2, t);
    let a3 = lerp_pt(p2, p3, t2, t3, t);
    let b1 = lerp_pt(a1, a2, t0, t2, t);
    let b2 = lerp_pt(a2, a3, t1, t3, t);
    lerp_pt(b1, b2, t1, t2, t)
}

/// 单轴抖动反转检测：返回刚完成的一笔位移（DIP），未达到最小笔划长度时返回 None。
fn update_shake_axis(
    delta_dip: f32,
    dir: &mut i32,
    run_dip: &mut f32,
    min_stroke: f32,
) -> Option<f32> {
    if delta_dip.abs() < 1.5 {
        return None;
    }
    let s = if delta_dip > 0.0 { 1 } else { -1 };
    if *dir == 0 {
        *dir = s;
        *run_dip = delta_dip.abs();
        None
    } else if s == *dir {
        *run_dip += delta_dip.abs();
        None
    } else {
        let event = if *run_dip >= min_stroke {
            Some(*run_dip)
        } else {
            None
        };
        *dir = s;
        *run_dip = delta_dip.abs();
        event
    }
}

#[inline]
fn is_animated_shape(s: i32) -> bool {
    s == crate::fluid_cursor::shapes::SHAPE_APP_STARTING
        || s == crate::fluid_cursor::shapes::SHAPE_WAIT
}

pub struct MotionEngine {
    speed_window: VecDeque<RawSample>,
    path_points: VecDeque<ControlPoint>,
    trail_pts_buf: Vec<ActivePt>,
    trail_dense_buf: Vec<ActivePt>,
    trail_cum_len_buf: Vec<f32>,
    sparks: Vec<Spark>,
    spark_rng: MinStdRand,
    emission_carry: f32,
    next_emission: f32,

    initialized: bool,
    last_step_sec: f64,
    last_move_sec: f64,
    last_activity_sec: f64,
    last_step_idle: bool,

    head_x: f32,
    head_y: f32,
    prev_frame_x: f32,
    prev_frame_y: f32,

    smooth_speed_dip: f32,
    smooth_frame_disp_dip: f32,
    morph: f32,
    trail_vis: f32,
    trail_release_start_sec: f64,
    trail_release_from: f32,

    move_dir_x: f32,
    move_dir_y: f32,
    move_angle: f32,
    render_angle: f32,

    curve_spin_smooth: f32,
    latched_spin: f32,
    recovery_spin_pulse: f32,
    was_morphed_high: bool,

    idle_fade: f32,

    shake_reversals: VecDeque<(f64, f32)>,
    shake_dir_x: i32,
    shake_dir_y: i32,
    shake_run_dip_x: f32,
    shake_run_dip_y: f32,
    shake_boost_until_sec: f64,
    last_shake_pulse_sec: f64,
    shake_scale: f32,
    shake_scale_vel: f32,

    prev_shape: i32,
    curr_shape: i32,
    prev_style: i32,
    curr_style: i32,
    has_curr_style: bool,
    shape_blend_raw: f32,

    button_down: bool,
    click_scale: f32,
    click_scale_vel: f32,
    click_pulse_start_sec: f64,
    click_pulse_x: f32,
    click_pulse_y: f32,
}

impl Default for MotionEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl MotionEngine {
    pub fn new() -> Self {
        Self {
            speed_window: VecDeque::new(),
            path_points: VecDeque::new(),
            trail_pts_buf: Vec::new(),
            trail_dense_buf: Vec::new(),
            trail_cum_len_buf: Vec::new(),
            sparks: Vec::new(),
            spark_rng: MinStdRand::new(2026),
            emission_carry: 0.0,
            next_emission: 1.0,
            initialized: false,
            last_step_sec: 0.0,
            last_move_sec: 0.0,
            last_activity_sec: 0.0,
            last_step_idle: false,
            head_x: 0.0,
            head_y: 0.0,
            prev_frame_x: 0.0,
            prev_frame_y: 0.0,
            smooth_speed_dip: 0.0,
            smooth_frame_disp_dip: 0.0,
            morph: 0.0,
            trail_vis: 0.0,
            trail_release_start_sec: -1.0,
            trail_release_from: 0.0,
            move_dir_x: -0.438_37,
            move_dir_y: -0.898_79,
            move_angle: REST_ANGLE_RAD,
            render_angle: REST_ANGLE_RAD,
            curve_spin_smooth: 0.0,
            latched_spin: 0.0,
            recovery_spin_pulse: 0.0,
            was_morphed_high: false,
            idle_fade: 1.0,
            shake_reversals: VecDeque::new(),
            shake_dir_x: 0,
            shake_dir_y: 0,
            shake_run_dip_x: 0.0,
            shake_run_dip_y: 0.0,
            shake_boost_until_sec: -10.0,
            last_shake_pulse_sec: -10.0,
            shake_scale: 1.0,
            shake_scale_vel: 0.0,
            prev_shape: 0,
            curr_shape: 0,
            prev_style: 0,
            curr_style: 0,
            has_curr_style: false,
            shape_blend_raw: 1.0,
            button_down: false,
            click_scale: 1.0,
            click_scale_vel: 0.0,
            click_pulse_start_sec: -10.0,
            click_pulse_x: 0.0,
            click_pulse_y: 0.0,
        }
    }

    pub fn reset(&mut self, x: f32, y: f32, now_sec: f64, shape: i32) {
        self.speed_window.clear();
        self.path_points.clear();
        self.sparks.clear();
        self.emission_carry = 0.0;
        self.next_emission = 1.0;
        self.head_x = x;
        self.head_y = y;
        self.prev_frame_x = x;
        self.prev_frame_y = y;
        self.last_step_sec = now_sec;
        self.last_move_sec = now_sec - 1.0;
        self.last_activity_sec = now_sec;
        self.last_step_idle = false;
        self.smooth_speed_dip = 0.0;
        self.smooth_frame_disp_dip = 0.0;
        self.morph = 0.0;
        self.trail_vis = 0.0;
        self.trail_release_start_sec = -1.0;
        self.trail_release_from = 0.0;
        self.render_angle = REST_ANGLE_RAD;
        self.move_angle = REST_ANGLE_RAD;
        self.curve_spin_smooth = 0.0;
        self.latched_spin = 0.0;
        self.recovery_spin_pulse = 0.0;
        self.was_morphed_high = false;
        self.idle_fade = 1.0;
        self.shake_reversals.clear();
        self.shake_dir_x = 0;
        self.shake_dir_y = 0;
        self.shake_run_dip_x = 0.0;
        self.shake_run_dip_y = 0.0;
        self.shake_boost_until_sec = -10.0;
        self.last_shake_pulse_sec = -10.0;
        self.shake_scale = 1.0;
        self.shake_scale_vel = 0.0;
        self.prev_shape = shape;
        self.curr_shape = shape;
        self.has_curr_style = false;
        self.shape_blend_raw = 1.0;
        self.click_scale = 1.0;
        self.click_scale_vel = 0.0;
        self.path_points
            .push_back(ControlPoint { x, y, t: now_sec });
        self.speed_window.push_back(RawSample { x, y, t: now_sec });
        self.initialized = true;
    }

    pub fn push_sample(&mut self, x: f32, y: f32, now_sec: f64) {
        if !self.initialized {
            self.reset(x, y, now_sec, 0);
            return;
        }
        let dx = x - self.head_x;
        let dy = y - self.head_y;
        if dx * dx + dy * dy > 0.25 {
            self.head_x = x;
            self.head_y = y;
            self.last_move_sec = now_sec;
            self.last_activity_sec = now_sec;
            self.speed_window.push_back(RawSample { x, y, t: now_sec });
            if let Some(back) = self.path_points.back_mut() {
                let pdx = x - back.x;
                let pdy = y - back.y;
                if fast_len(pdx, pdy) >= 1.6 {
                    self.path_points
                        .push_back(ControlPoint { x, y, t: now_sec });
                } else {
                    back.x = x;
                    back.y = y;
                    back.t = now_sec;
                }
            } else {
                self.path_points
                    .push_back(ControlPoint { x, y, t: now_sec });
            }
        }
        while self.speed_window.len() > 128 {
            self.speed_window.pop_front();
        }
        while self.path_points.len() > 260 {
            self.path_points.pop_front();
        }
    }

    pub fn on_mouse_button(&mut self, down: bool, x: f32, y: f32, now_sec: f64) {
        self.button_down = down;
        self.last_activity_sec = now_sec;
        if down {
            self.click_pulse_start_sec = now_sec;
            self.click_pulse_x = x;
            self.click_pulse_y = y;
            self.shake_reversals.clear();
            self.shake_dir_x = 0;
            self.shake_dir_y = 0;
            self.shake_run_dip_x = 0.0;
            self.shake_run_dip_y = 0.0;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn build_smooth_trail(
        &mut self,
        now_sec: f64,
        dpi_scale: f32,
        cfg: &FluidCursorConfig,
        trail_visibility: f32,
        max_trail_len_px: f32,
        frame_disp_px: f32,
        out_trail: &mut Vec<TrailNode>,
    ) {
        out_trail.clear();
        if trail_visibility <= 0.004 || self.path_points.is_empty() {
            return;
        }
        let duration_sec = f64::from(cfg.trail_duration_ms) * 0.001;

        let width_mult = match cfg.trail_style {
            TrailStyle::Minimal => 0.62,
            TrailStyle::Neon => 1.08,
            TrailStyle::Beads => 0.92,
            TrailStyle::Fluid => 1.12,
            TrailStyle::Comet => 1.0,
        };
        let head_radius = (cfg.trail_width * 0.5 * width_mult) * dpi_scale;

        let mut pts: Vec<ActivePt> = std::mem::take(&mut self.trail_pts_buf);
        pts.clear();
        if pts.capacity() < self.path_points.len() + 2 {
            pts.reserve((self.path_points.len() + 2).max(64));
        }
        pts.push(ActivePt {
            x: self.head_x,
            y: self.head_y,
            u: 1.0,
        });

        let min_pt_dist_sq = 1.25 * dpi_scale * dpi_scale;
        for pt in self.path_points.iter().rev() {
            let age = now_sec - pt.t;
            if age > duration_sec {
                continue;
            }
            let Some(last) = pts.last() else { break };
            let dx = pt.x - last.x;
            let dy = pt.y - last.y;
            if dx * dx + dy * dy < min_pt_dist_sq {
                continue;
            }
            let u = (1.0 - (age / duration_sec) as f32).clamp(0.0, 1.0);
            pts.push(ActivePt {
                x: pt.x,
                y: pt.y,
                u,
            });
        }

        if cfg.physics_motion_blur && pts.len() < 2 && frame_disp_px >= 2.5 * dpi_scale {
            pts.push(ActivePt {
                x: self.prev_frame_x,
                y: self.prev_frame_y,
                u: 0.0,
            });
        }

        if pts.len() < 2 {
            self.trail_pts_buf = pts;
            return;
        }

        let mut total_len = 0.0f32;
        for i in 1..pts.len() {
            total_len += fast_len(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        }
        if total_len < 2.5 * dpi_scale {
            self.trail_pts_buf = pts;
            return;
        }

        if pts.len() >= 4 {
            let mut smoothed = std::mem::take(&mut self.trail_dense_buf);
            smoothed.resize(
                pts.len(),
                ActivePt {
                    x: 0.0,
                    y: 0.0,
                    u: 0.0,
                },
            );
            smoothed[0] = pts[0];
            let last_idx = pts.len() - 1;
            smoothed[last_idx] = pts[last_idx];
            for i in 1..last_idx {
                let ax = pts[i].x - pts[i - 1].x;
                let ay = pts[i].y - pts[i - 1].y;
                let bx = pts[i + 1].x - pts[i].x;
                let by = pts[i + 1].y - pts[i].y;
                let la = fast_len(ax, ay);
                let lb = fast_len(bx, by);
                let mut w = 0.22f32;
                if la > 1e-3 && lb > 1e-3 {
                    let cos_turn = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0);
                    w = 0.06 + 0.18 * smoothstep(-0.35, 0.75, cos_turn);
                }
                smoothed[i].x = pts[i].x * (1.0 - 2.0 * w) + (pts[i - 1].x + pts[i + 1].x) * w;
                smoothed[i].y = pts[i].y * (1.0 - 2.0 * w) + (pts[i - 1].y + pts[i + 1].y) * w;
                smoothed[i].u = pts[i].u;
            }
            pts = smoothed;
            self.trail_dense_buf = Vec::new();
        }
        self.trail_pts_buf = pts.clone();

        let mut dense = std::mem::take(&mut self.trail_dense_buf);
        dense.clear();
        if dense.capacity() < 512 {
            dense.reserve(512);
        }
        dense.push(pts[0]);

        let n = pts.len();
        for i in 0..n.saturating_sub(1) {
            let p1 = (pts[i].x, pts[i].y);
            let p2 = (pts[i + 1].x, pts[i + 1].y);
            let p0 = if i == 0 {
                (2.0 * p1.0 - p2.0, 2.0 * p1.1 - p2.1)
            } else {
                (pts[i - 1].x, pts[i - 1].y)
            };
            let p3 = if i + 2 < n {
                (pts[i + 2].x, pts[i + 2].y)
            } else {
                (2.0 * p2.0 - p1.0, 2.0 * p2.1 - p1.1)
            };
            let seg_len = fast_len(p2.0 - p1.0, p2.1 - p1.1);
            let subs = ((seg_len / (2.6 * dpi_scale)).ceil() as i32).clamp(1, 20);
            for s in 1..=subs {
                let t = s as f32 / subs as f32;
                let c = eval_centripetal_cr(p0, p1, p2, p3, t);
                let u = pts[i].u + (pts[i + 1].u - pts[i].u) * t;
                dense.push(ActivePt { x: c.0, y: c.1, u });
            }
        }

        let mut cum_len = std::mem::take(&mut self.trail_cum_len_buf);
        cum_len.resize(dense.len(), 0.0);
        if !cum_len.is_empty() {
            cum_len[0] = 0.0;
            for i in 1..dense.len() {
                cum_len[i] = cum_len[i - 1]
                    + fast_len(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y);
            }
        }
        let mut spline_len = cum_len.last().copied().unwrap_or(0.0);
        if max_trail_len_px > 0.0 && spline_len > max_trail_len_px {
            spline_len = max_trail_len_px;
        }
        if spline_len < 2.5 * dpi_scale || dense.is_empty() {
            self.trail_dense_buf = dense;
            self.trail_cum_len_buf = cum_len;
            return;
        }

        let mut vis = trail_visibility;
        if !cfg.physics_motion_blur {
            let remaining_life = smoothstep(0.0, 0.5, pts[1].u);
            let remaining_length = smoothstep(2.5, 7.5, spline_len / dpi_scale);
            vis *= remaining_life * remaining_length;
        }

        let node_budget = cfg
            .max_trail_nodes
            .clamp(12, MAX_SHADER_TRAIL_POINTS as i32) as usize;
        let mut base_spacing = 6.5f32;
        if cfg.trail_style == TrailStyle::Beads {
            base_spacing = 14.0;
        } else if node_budget > 36 {
            base_spacing = (6.5 * (36.0 / node_budget as f32)).clamp(2.6, 6.5);
        }
        let spacing = base_spacing * dpi_scale;

        let target_count = (((spline_len / spacing).ceil() as usize) + 2).clamp(6, node_budget);
        out_trail.reserve(target_count);
        let mut cursor = 0usize;
        for k in 0..target_count {
            let frac = k as f32 / (target_count - 1) as f32;
            let target_dist = frac * spline_len;
            while cursor + 1 < dense.len() && cum_len[cursor + 1] < target_dist {
                cursor += 1;
            }
            let seg_start = cum_len[cursor];
            let seg_end = if cursor + 1 < dense.len() {
                cum_len[cursor + 1]
            } else {
                seg_start
            };
            let local_t = if seg_end > seg_start + 1e-4 {
                (target_dist - seg_start) / (seg_end - seg_start)
            } else {
                0.0
            };
            let a = dense[cursor];
            let b = if cursor + 1 < dense.len() {
                dense[cursor + 1]
            } else {
                a
            };
            let px = a.x + (b.x - a.x) * local_t;
            let py = a.y + (b.y - a.y) * local_t;
            let time_u = a.u + (b.u - a.u) * local_t;
            let spatial_u = 1.0 - frac;
            let combined_u = if cfg.physics_motion_blur {
                spatial_u
            } else {
                time_u.min(spatial_u)
            };
            let mut radius = head_radius * combined_u.powf(1.18);
            let mut alpha = vis * combined_u.powf(1.22);
            if k == 0 {
                radius = head_radius;
                alpha = vis;
            }
            out_trail.push(TrailNode {
                x: px,
                y: py,
                radius,
                alpha,
            });
        }
        self.trail_dense_buf = dense;
        self.trail_cum_len_buf = cum_len;
    }

    fn update_sparks(
        &mut self,
        now_sec: f64,
        dt: f32,
        cfg: &FluidCursorConfig,
        snap: &mut MotionSnapshot,
    ) {
        if !cfg.spark_particles {
            self.sparks.clear();
            self.emission_carry = 0.0;
            self.next_emission = 1.0;
            return;
        }
        self.sparks
            .retain(|p| (now_sec - p.birth) < f64::from(p.lifetime));

        let dx = self.head_x - self.prev_frame_x;
        let dy = self.head_y - self.prev_frame_y;
        let dist = fast_len(dx, dy);
        let heat = smoothstep(
            cfg.morph_full_speed,
            1.90 * cfg.morph_full_speed,
            self.smooth_speed_dip,
        );
        const DRAG: f32 = 14.0;
        if heat > 0.0 && dist > 0.5 && snap.trail.len() >= 2 {
            let band = (cfg.trail_width * 1.05).clamp(4.5, 14.0) * snap.dpi_scale;
            let duration = if cfg.physics_motion_blur {
                (0.048 * (cfg.trail_duration_ms / 175.0).clamp(0.35, 3.5)).clamp(0.024, 0.16)
            } else {
                cfg.trail_duration_ms * 0.001
            };
            let budget = heat * 208.0 * dt;
            self.emission_carry += budget;
            while self.emission_carry >= self.next_emission {
                self.emission_carry -= self.next_emission;
                self.next_emission = 0.36 + 1.28 * self.spark_rng.next_f32();
                if self.sparks.len() >= MAX_SPARKS {
                    continue;
                }
                let lag = if budget > 0.0 {
                    (self.emission_carry / budget).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let mut remaining = dist * lag;
                let mut x = self.head_x;
                let mut y = self.head_y;
                let mut ux = dx / dist;
                let mut uy = dy / dist;
                for i in 1..snap.trail.len() {
                    let a = snap.trail[i - 1];
                    let b = snap.trail[i];
                    let len = fast_len(a.x - b.x, a.y - b.y);
                    if len < 0.001 {
                        continue;
                    }
                    ux = (a.x - b.x) / len;
                    uy = (a.y - b.y) / len;
                    let step = remaining.min(len);
                    x = a.x - ux * step;
                    y = a.y - uy * step;
                    if remaining <= len {
                        break;
                    }
                    remaining -= len;
                }
                let mut lane = band * (0.28 + 0.72 * self.spark_rng.next_f32());
                if self.spark_rng.next_f32() < 0.5 {
                    lane = -lane;
                }
                let side = lane * 0.78 * DRAG;
                let back = (28.0 + 52.0 * self.spark_rng.next_f32()) * snap.dpi_scale;
                let half_len = (0.95 + 1.9 * self.spark_rng.next_f32()) * snap.dpi_scale;
                let lifetime = (duration * (0.58 + 0.37 * self.spark_rng.next_f32())).min(0.20);
                let radius = (0.76 + 0.64 * self.spark_rng.next_f32()) * snap.dpi_scale;
                let brightness = (0.72 + 0.28 * self.spark_rng.next_f32()) * heat.sqrt();
                self.sparks.push(Spark {
                    x: x - uy * lane * 0.22,
                    y: y + ux * lane * 0.22,
                    vx: -ux * back - uy * side,
                    vy: -uy * back + ux * side,
                    dx: -ux * half_len,
                    dy: -uy * half_len,
                    birth: now_sec - f64::from(dt) * f64::from(lag),
                    lifetime,
                    radius,
                    brightness,
                });
            }
        } else {
            self.emission_carry = 0.0;
        }

        snap.sparks.reserve(self.sparks.len());
        for p in &self.sparks {
            let age = (now_sec - p.birth) as f32;
            let damp = (-DRAG * age).exp();
            let travel = (1.0 - damp) / DRAG;
            let decay = smoothstep(0.0, p.lifetime, age);
            let fade = (1.0 - decay) * (1.0 + 0.5 * decay);
            let stretch = 0.44 + 0.56 * damp;
            snap.sparks.push(SparkStreak {
                x: p.x + p.vx * travel,
                y: p.y + p.vy * travel,
                dx: p.dx * stretch,
                dy: p.dy * stretch,
                radius: p.radius * (0.5 + 0.5 * fade),
                alpha: p.brightness * fade,
            });
        }
    }

    /// 推进物理与形态状态，输出本帧快照。
    pub fn step(
        &mut self,
        now_sec: f64,
        dpi_scale: f32,
        cfg: &FluidCursorConfig,
        show_cursor_shape: bool,
        target_shape: i32,
        snap: &mut MotionSnapshot,
    ) {
        snap.trail.clear();
        snap.sparks.clear();
        snap.slash = 0.0;
        snap.dpi_scale = dpi_scale;
        snap.time_sec = (now_sec % ANIMATION_CLOCK_PERIOD_SEC) as f32;

        if !self.initialized {
            snap.head_x = 0.0;
            snap.head_y = 0.0;
            snap.morph = 0.0;
            snap.arrow_angle = REST_ANGLE_RAD;
            snap.speed_dip = 0.0;
            snap.click_scale = 1.0;
            snap.click_pulse = 0.0;
            snap.click_x = 0.0;
            snap.click_y = 0.0;
            snap.prev_shape = 0;
            snap.curr_shape = 0;
            snap.prev_cursor_style = -1;
            snap.shape_blend = 1.0;
            snap.curve_spin = 0.0;
            snap.master_opacity = 1.0;
            snap.min_x = 0.0;
            snap.min_y = 0.0;
            snap.max_x = 0.0;
            snap.max_y = 0.0;
            snap.next_auto_hide_wake_sec = -1.0;
            snap.is_idle = true;
            self.last_step_idle = true;
            return;
        }

        let starting = self.last_step_idle && self.last_move_sec > self.last_step_sec;
        let raw_dt =
            (now_sec - self.last_step_sec).clamp(0.0005, if starting { 1.0 / 60.0 } else { 0.05 });
        let dt = raw_dt as f32;
        self.last_step_sec = now_sec;

        let frame_dx = self.head_x - self.prev_frame_x;
        let frame_dy = self.head_y - self.prev_frame_y;
        let frame_disp_px = fast_len(frame_dx, frame_dy);
        let dpi_safe = dpi_scale.max(0.5);
        let frame_disp_dip = frame_disp_px / dpi_safe;

        // ---- Shake-to-locate ----
        if cfg.shake_to_locate {
            let recent_click = self.button_down || (now_sec - self.click_pulse_start_sec) < 0.26;
            let dx_dip = frame_dx / dpi_safe;
            let dy_dip = frame_dy / dpi_safe;
            const STROKE_MIN_DIP: f32 = 36.0;
            const SHAKE_WINDOW_SEC: f64 = 0.42;

            let mut added_reversal = false;
            if !recent_click {
                if let Some(dist) = update_shake_axis(
                    dx_dip,
                    &mut self.shake_dir_x,
                    &mut self.shake_run_dip_x,
                    STROKE_MIN_DIP,
                ) {
                    self.shake_reversals.push_back((now_sec, dist));
                    added_reversal = true;
                }
                if let Some(dist) = update_shake_axis(
                    dy_dip,
                    &mut self.shake_dir_y,
                    &mut self.shake_run_dip_y,
                    STROKE_MIN_DIP,
                ) {
                    self.shake_reversals.push_back((now_sec, dist));
                    added_reversal = true;
                }
            }
            while let Some(front) = self.shake_reversals.front() {
                if now_sec - front.0 > SHAKE_WINDOW_SEC {
                    self.shake_reversals.pop_front();
                } else {
                    break;
                }
            }
            let max_scale = cfg.shake_max_scale.clamp(1.5, 4.5);
            if added_reversal && self.shake_reversals.len() >= 4 {
                let total_dip: f32 = self.shake_reversals.iter().map(|e| e.1).sum();
                if total_dip >= 360.0 {
                    let already_active = now_sec < self.shake_boost_until_sec;
                    self.shake_boost_until_sec = now_sec + 0.72;
                    if already_active && (now_sec - self.last_shake_pulse_sec) >= 0.085 {
                        self.shake_scale_vel += (max_scale - 1.0) * 3.8;
                        self.last_shake_pulse_sec = now_sec;
                    } else if !already_active {
                        self.last_shake_pulse_sec = now_sec;
                    }
                }
            }
            let shake_active = now_sec < self.shake_boost_until_sec;
            let mut heartbeat = 0.0f32;
            if shake_active && (now_sec - self.last_shake_pulse_sec) < 0.24 {
                let pulse_age = (now_sec - self.last_shake_pulse_sec) as f32;
                heartbeat = (pulse_age * TWO_PI * 5.5).sin()
                    * (-pulse_age * 9.5).exp()
                    * (max_scale - 1.0)
                    * 0.14;
            }
            let target_shake_scale = if shake_active {
                max_scale + heartbeat
            } else {
                1.0
            };
            let k_spring = if shake_active { 540.0 } else { 360.0 };
            let k_damp = if shake_active { 29.0 } else { 32.0 };
            let mut rem_shake_dt = dt;
            while rem_shake_dt > 0.0 {
                let step_dt = rem_shake_dt.min(0.008);
                let force = (target_shake_scale - self.shake_scale) * k_spring
                    - self.shake_scale_vel * k_damp;
                self.shake_scale_vel += force * step_dt;
                self.shake_scale += self.shake_scale_vel * step_dt;
                rem_shake_dt -= step_dt;
            }
            self.shake_scale = self.shake_scale.clamp(0.85, max_scale * 1.28);
            if !shake_active
                && (self.shake_scale - 1.0).abs() < 0.004
                && self.shake_scale_vel.abs() < 0.01
            {
                self.shake_scale = 1.0;
                self.shake_scale_vel = 0.0;
            }
        } else {
            self.shake_reversals.clear();
            self.shake_dir_x = 0;
            self.shake_dir_y = 0;
            self.shake_run_dip_x = 0.0;
            self.shake_run_dip_y = 0.0;
            self.shake_boost_until_sec = -10.0;
            self.last_shake_pulse_sec = -10.0;
            self.shake_scale = 1.0;
            self.shake_scale_vel = 0.0;
        }

        let disp_tau = if frame_disp_dip > self.smooth_frame_disp_dip {
            0.012
        } else {
            0.032
        };
        self.smooth_frame_disp_dip +=
            (frame_disp_dip - self.smooth_frame_disp_dip) * (1.0 - (-dt / disp_tau).exp());
        if self.smooth_frame_disp_dip < 0.25 {
            self.smooth_frame_disp_dip = 0.0;
        }

        // 1. 清理过期窗口
        const SPEED_WINDOW_SEC: f64 = 0.036;
        while self.speed_window.len() > 2
            && (now_sec - self.speed_window.front().map(|s| s.t).unwrap_or(now_sec))
                > SPEED_WINDOW_SEC
        {
            self.speed_window.pop_front();
        }
        let keep_trail_sec = f64::from(cfg.trail_duration_ms) * 0.001 + 0.06;
        while self.path_points.len() > 2
            && (now_sec - self.path_points.front().map(|p| p.t).unwrap_or(now_sec)) > keep_trail_sec
        {
            self.path_points.pop_front();
        }

        // 2. 计算去抖速度（逻辑 DIPs/s）
        let mut arc_len_px = 0.0f32;
        let mut net_dx = 0.0f32;
        let mut net_dy = 0.0f32;
        if self.speed_window.len() >= 2 {
            for i in 1..self.speed_window.len() {
                let a = self.speed_window[i - 1];
                let b = self.speed_window[i];
                arc_len_px += fast_len(b.x - a.x, b.y - a.y);
            }
            if let (Some(front), Some(back)) = (self.speed_window.front(), self.speed_window.back())
            {
                net_dx = back.x - front.x;
                net_dy = back.y - front.y;
            }
        }
        let idle_sec = (now_sec - self.last_move_sec).max(0.0);
        let mut window_span = 0.024f32;
        if self.speed_window.len() >= 2 {
            if let Some(front) = self.speed_window.front() {
                window_span = ((now_sec - front.t) as f32).clamp(0.016, SPEED_WINDOW_SEC as f32);
            }
        }
        let mut inst_speed_dip = (arc_len_px / dpi_safe) / window_span;
        if idle_sec > 0.012 {
            let decay = (-((idle_sec - 0.012) as f32) / 0.018).exp();
            inst_speed_dip *= decay;
        }
        let speed_tau = if inst_speed_dip > self.smooth_speed_dip {
            0.018
        } else {
            0.044
        };
        let speed_alpha = 1.0 - (-dt / speed_tau).exp();
        self.smooth_speed_dip += (inst_speed_dip - self.smooth_speed_dip) * speed_alpha;
        if self.smooth_speed_dip < 1.0 {
            self.smooth_speed_dip = 0.0;
        }

        // 3. 方向与曲率跟踪
        let net_dist = fast_len(net_dx, net_dy);
        let min_track_dist = 4.0 * dpi_scale;
        let min_track_speed = if cfg.physics_motion_blur {
            120.0
        } else {
            cfg.morph_start_speed * 0.55
        };
        if net_dist > min_track_dist && self.smooth_speed_dip > min_track_speed {
            let prev_move_ang = self.move_angle;
            let dir_x = net_dx / net_dist;
            let dir_y = net_dy / net_dist;
            let dir_blend = 1.0 - (-dt / 0.020).exp();
            self.move_dir_x += (dir_x - self.move_dir_x) * dir_blend;
            self.move_dir_y += (dir_y - self.move_dir_y) * dir_blend;
            let len = fast_len(self.move_dir_x, self.move_dir_y);
            if len > 1e-4 {
                self.move_dir_x /= len;
                self.move_dir_y /= len;
                self.move_angle = self.move_dir_y.atan2(self.move_dir_x);
                let d_ang = wrap_angle_delta(self.move_angle, prev_move_ang);
                let ang_vel = (d_ang / dt.max(0.005)).clamp(-16.0, 16.0);
                let norm_spin = (ang_vel / 6.5).clamp(-1.0, 1.0);
                let spin_alpha = 1.0 - (-dt / 0.045).exp();
                self.curve_spin_smooth += (norm_spin - self.curve_spin_smooth) * spin_alpha;
            }
        } else {
            self.curve_spin_smooth *= (-dt / 0.08).exp();
        }

        // 4. 速度 / 帧位移驱动的 morph 状态
        let prev_morph = self.morph;
        let mut target_morph;
        let mut max_phys_trail_len_px = -1.0f32;
        if cfg.physics_motion_blur {
            let shutter_mult = (cfg.trail_duration_ms / 175.0).clamp(0.35, 3.5);
            let trail_len_sec = (cfg.trail_duration_ms * 0.001).clamp(0.060, 0.600);
            let start_spd = (80.0f32).max(cfg.morph_start_speed * 0.72);
            let full_spd = (start_spd + 320.0).max(cfg.morph_full_speed * 0.85);
            target_morph = smoothstep(start_spd, full_spd, self.smooth_speed_dip);
            let phys_len_dip = (self.smooth_speed_dip * trail_len_sec)
                .max(frame_disp_dip.max(self.smooth_frame_disp_dip) * (2.6 * shutter_mult));
            max_phys_trail_len_px = phys_len_dip * dpi_scale;
        } else {
            target_morph = smoothstep(
                cfg.morph_start_speed,
                cfg.morph_full_speed,
                self.smooth_speed_dip,
            );
        }
        if !cfg.enable_trail && !cfg.enable_morph {
            target_morph = 0.0;
        }
        if self.shake_scale > 1.05 {
            target_morph *= 1.0 - smoothstep(1.05, 1.55, self.shake_scale);
        }
        let mut morph_tau = if target_morph > self.morph {
            cfg.morph_in_ms * 0.001
        } else {
            cfg.morph_out_ms * 0.001
        };
        if cfg.physics_motion_blur {
            morph_tau = if target_morph > self.morph {
                morph_tau.min(0.022)
            } else {
                morph_tau.min(0.055)
            };
        }
        let morph_alpha = 1.0 - (-dt / morph_tau.max(0.005)).exp();
        self.morph += (target_morph - self.morph) * morph_alpha;
        if self.morph < 0.0015 && target_morph == 0.0 {
            self.morph = 0.0;
        }
        if self.morph > 0.9985 && target_morph == 1.0 {
            self.morph = 1.0;
        }

        let use_spin_anim = cfg.morph_animation == MorphAnimation::Spin;
        if use_spin_anim {
            if self.morph >= 0.35 {
                self.was_morphed_high = true;
                if self.curve_spin_smooth.abs() > 0.12 {
                    self.latched_spin =
                        (self.latched_spin * 0.55 + self.curve_spin_smooth * 0.85).clamp(-1.0, 1.0);
                }
            }
            if self.was_morphed_high
                && self.morph < prev_morph
                && self.morph < 0.72
                && self.latched_spin.abs() > 0.16
            {
                self.recovery_spin_pulse = self.latched_spin;
                self.was_morphed_high = false;
            }
            if self.morph <= 0.01 && target_morph == 0.0 {
                self.latched_spin *= (-dt / 0.10).exp();
                if self.latched_spin.abs() < 0.01 {
                    self.latched_spin = 0.0;
                }
                self.was_morphed_high = false;
            }
            self.recovery_spin_pulse *= (-dt / 0.13).exp();
            if self.recovery_spin_pulse.abs() < 0.008 {
                self.recovery_spin_pulse = 0.0;
            }
        } else {
            self.latched_spin = 0.0;
            self.recovery_spin_pulse = 0.0;
            self.was_morphed_high = false;
        }

        let trail_target = if cfg.enable_trail {
            if cfg.physics_motion_blur {
                smoothstep(0.03, 0.32, self.morph)
            } else {
                smoothstep(0.06, 0.42, target_morph)
            }
        } else {
            0.0
        };
        if !cfg.enable_trail {
            self.trail_release_start_sec = -1.0;
            let trail_tau = if trail_target > self.trail_vis {
                0.018
            } else {
                (cfg.morph_out_ms * 0.000_50).min(0.050)
            };
            self.trail_vis +=
                (trail_target - self.trail_vis) * (1.0 - (-dt / trail_tau.max(0.008)).exp());
            if self.morph <= 0.02 && target_morph == 0.0 {
                self.trail_vis *= (-dt / 0.014).exp();
            }
        } else if trail_target >= self.trail_vis {
            self.trail_release_start_sec = -1.0;
            self.trail_vis += (trail_target - self.trail_vis) * (1.0 - (-dt / 0.018).exp());
        } else {
            if self.trail_release_start_sec < 0.0 {
                self.trail_release_start_sec = now_sec;
                self.trail_release_from = self.trail_vis;
            }
            let duration_sec = (cfg.trail_duration_ms * 0.001).max(0.001);
            let progress =
                ((now_sec - self.trail_release_start_sec) / f64::from(duration_sec)) as f32;
            let released = self.trail_release_from * (1.0 - smoothstep(0.0, 1.0, progress));
            self.trail_vis = trail_target.max(self.trail_vis.min(released));
            if trail_target >= released {
                self.trail_release_start_sec = -1.0;
            }
        }
        if self.trail_vis < 0.003 && trail_target == 0.0 {
            self.trail_vis = 0.0;
            if self.path_points.len() > 1 {
                if let Some(latest) = self.path_points.back().copied() {
                    self.path_points.clear();
                    self.path_points.push_back(latest);
                }
            }
        }

        // 5. 跨形状 / 跨造型 145ms 液态混合状态机
        if !self.has_curr_style {
            self.prev_style = cfg.cursor_style.as_id();
            self.curr_style = cfg.cursor_style.as_id();
            self.has_curr_style = true;
        }
        let style_id = cfg.cursor_style.as_id();
        let shape_changed = target_shape != self.curr_shape;
        let style_can_morph = cfg.cursor_style != crate::fluid_cursor::config::CursorStyle::Native
            && self.curr_style != 6;
        let style_changed = style_id != self.curr_style && style_can_morph;
        if style_id != self.curr_style && !style_can_morph {
            self.prev_style = style_id;
            self.curr_style = style_id;
        }
        if shape_changed || style_changed {
            if target_shape == self.prev_shape
                && style_id == self.prev_style
                && self.shape_blend_raw < 1.0
            {
                std::mem::swap(&mut self.prev_shape, &mut self.curr_shape);
                std::mem::swap(&mut self.prev_style, &mut self.curr_style);
                self.shape_blend_raw = 1.0 - self.shape_blend_raw;
            } else {
                self.prev_shape = self.curr_shape;
                self.curr_shape = target_shape;
                self.prev_style = self.curr_style;
                self.curr_style = style_id;
                self.shape_blend_raw = 0.0;
            }
        }
        if self.shape_blend_raw < 1.0 {
            self.shape_blend_raw =
                (self.shape_blend_raw + dt.min(1.0 / 30.0) / SHAPE_TRANSITION_SEC).min(1.0);
            if self.shape_blend_raw >= 0.999 {
                self.shape_blend_raw = 1.0;
                self.prev_shape = self.curr_shape;
                self.prev_style = self.curr_style;
            }
        }
        let shape_eased = smoothstep(0.0, 1.0, self.shape_blend_raw);
        let shape_breath_scale = 1.0 + 0.055 * (shape_eased * PI).sin() * (1.0 - self.morph);

        // 6. 朝向
        if cfg.morph_animation == MorphAnimation::Grow {
            let angle_delta = wrap_angle_delta(REST_ANGLE_RAD, self.render_angle);
            if angle_delta.abs() < 0.002 {
                self.render_angle = REST_ANGLE_RAD;
            } else {
                let angle_alpha = 1.0 - (-dt / 0.035).exp();
                self.render_angle =
                    wrap_angle_delta(self.render_angle + angle_delta * angle_alpha, 0.0);
            }
        } else {
            let orient_blend = smoothstep(0.14, 0.56, self.morph);
            let spin_overshoot = if use_spin_anim && self.morph < 0.45 {
                self.recovery_spin_pulse * 0.22 * (1.0 - smoothstep(0.0, 0.45, self.morph))
            } else {
                0.0
            };
            let target_rest_angle = REST_ANGLE_RAD + spin_overshoot;
            let desired_angle = lerp_angle(target_rest_angle, self.move_angle, orient_blend);
            let mut angle_delta = wrap_angle_delta(desired_angle, self.render_angle);
            if use_spin_anim
                && target_morph < self.morph
                && self.morph > 0.14
                && self.morph < 0.85
                && self.latched_spin.abs() > 0.22
                && angle_delta.abs() > 1.75
            {
                if self.latched_spin > 0.0 && angle_delta < 0.0 {
                    angle_delta += TWO_PI;
                } else if self.latched_spin < 0.0 && angle_delta > 0.0 {
                    angle_delta -= TWO_PI;
                }
            }
            let angle_tau = if self.morph > 0.14 { 0.019 } else { 0.056 };
            let angle_alpha = 1.0 - (-dt / angle_tau).exp();
            self.render_angle =
                wrap_angle_delta(self.render_angle + angle_delta * angle_alpha, 0.0);
        }

        // 7. 自动隐藏淡出
        let mut next_auto_hide_wake_sec = -1.0f64;
        let fade_settled;
        if cfg.auto_hide_delay_sec >= 0.5
            && show_cursor_shape
            && !is_animated_shape(self.curr_shape)
        {
            let quiet_sec = (now_sec - self.last_activity_sec).max(0.0);
            let want_hide = quiet_sec >= f64::from(cfg.auto_hide_delay_sec) && !self.button_down;
            if want_hide {
                self.idle_fade = (self.idle_fade - dt / 0.35).max(0.0);
                fade_settled = self.idle_fade <= 0.001;
                if fade_settled {
                    self.idle_fade = 0.0;
                }
            } else {
                self.idle_fade = (self.idle_fade + dt / 0.10).min(1.0);
                fade_settled = self.idle_fade >= 0.999;
                if fade_settled {
                    self.idle_fade = 1.0;
                    next_auto_hide_wake_sec =
                        (f64::from(cfg.auto_hide_delay_sec) - quiet_sec).max(0.02);
                }
            }
        } else {
            self.idle_fade = 1.0;
            fade_settled = true;
        }

        // 8. 点击弹簧与涟漪
        let target_click_scale = if cfg.click_pulse && self.button_down {
            0.87
        } else {
            1.0
        };
        const CLICK_SPRING: f32 = 420.0;
        const CLICK_DAMP: f32 = 32.0;
        let mut rem_dt = dt;
        while rem_dt > 0.0 {
            let step_dt = rem_dt.min(0.008);
            let force = (target_click_scale - self.click_scale) * CLICK_SPRING
                - self.click_scale_vel * CLICK_DAMP;
            self.click_scale_vel += force * step_dt;
            self.click_scale += self.click_scale_vel * step_dt;
            rem_dt -= step_dt;
        }
        self.click_scale = self.click_scale.clamp(0.5, 1.5);
        if (self.click_scale - 1.0).abs() < 0.001
            && self.click_scale_vel.abs() < 0.005
            && !self.button_down
        {
            self.click_scale = 1.0;
            self.click_scale_vel = 0.0;
        }

        let mut click_pulse = 0.0f32;
        if cfg.click_pulse {
            let pulse_age = now_sec - self.click_pulse_start_sec;
            if (0.0..0.24).contains(&pulse_age) {
                click_pulse = (pulse_age / 0.24) as f32;
            }
        }

        // 9. 拖尾与火花
        if cfg.enable_trail {
            let mut trail = std::mem::take(&mut snap.trail);
            self.build_smooth_trail(
                now_sec,
                dpi_scale,
                cfg,
                self.trail_vis,
                max_phys_trail_len_px,
                frame_disp_px,
                &mut trail,
            );
            snap.trail = trail;
            self.update_sparks(now_sec, dt, cfg, snap);
        }
        self.prev_frame_x = self.head_x;
        self.prev_frame_y = self.head_y;

        // 10. AABB 计算
        let glow_w = cfg.glow_width.clamp(0.30, 3.00);
        let shadow_blur_w = cfg.shadow_blur.clamp(0.40, 2.50);
        let breath_extra_dip = if cfg.breathing_effect { 12.0 } else { 0.0 };
        let glow_cursor_extra_dip =
            (glow_w - 1.0).max(0.0) * 8.0 + (shadow_blur_w - 1.0).max(0.0) * 6.0;
        let cursor_pad = (cfg.arrow_size * 1.75 * self.shake_scale.max(1.0)
            + cfg.trail_width
            + 20.0
            + breath_extra_dip
            + glow_cursor_extra_dip)
            * dpi_scale;
        let mut min_x = self.head_x - cursor_pad;
        let mut min_y = self.head_y - cursor_pad;
        let mut max_x = self.head_x + cursor_pad;
        let mut max_y = self.head_y + cursor_pad;

        let glow_extra =
            (16.0 * dpi_scale).max(cfg.trail_width * 1.35 * dpi_scale) * glow_w.max(1.0);
        for node in &snap.trail {
            let r_pad = node.radius + glow_extra;
            min_x = min_x.min(node.x - r_pad);
            min_y = min_y.min(node.y - r_pad);
            max_x = max_x.max(node.x + r_pad);
            max_y = max_y.max(node.y + r_pad);
        }
        let ring_pad = (cfg.arrow_size * 1.55 + 12.0) * dpi_scale;
        if click_pulse > 0.0 {
            min_x = min_x.min(self.click_pulse_x - ring_pad);
            min_y = min_y.min(self.click_pulse_y - ring_pad);
            max_x = max_x.max(self.click_pulse_x + ring_pad);
            max_y = max_y.max(self.click_pulse_y + ring_pad);
        }
        for s in &snap.sparks {
            let pad = fast_len(s.dx, s.dy) + 4.0 * s.radius + 2.0;
            min_x = min_x.min(s.x - pad);
            min_y = min_y.min(s.y - pad);
            max_x = max_x.max(s.x + pad);
            max_y = max_y.max(s.y + pad);
        }

        snap.head_x = self.head_x;
        snap.head_y = self.head_y;
        snap.morph = if cfg.enable_morph { self.morph } else { 0.0 };
        snap.arrow_angle = if cfg.enable_morph {
            self.render_angle
        } else {
            REST_ANGLE_RAD
        };
        snap.speed_dip = self.smooth_speed_dip;
        if cfg.enable_trail && cfg.slash_effect && snap.trail.len() >= 2 {
            snap.slash = smoothstep(
                cfg.morph_full_speed * 0.75,
                cfg.morph_full_speed * 2.75,
                self.smooth_speed_dip,
            ) * smoothstep(0.12, 0.70, self.morph);
        }

        let rest_breath_wave = if cfg.breathing_effect && show_cursor_shape && self.morph < 0.08 {
            (0.5 + 0.5 * (snap.time_sec * 2.4).sin()) * (1.0 - smoothstep(0.0, 0.08, self.morph))
        } else {
            0.0
        };
        let rest_breath_scale = 1.0 + 0.036 * rest_breath_wave;
        let normal_scale = self.click_scale * shape_breath_scale * rest_breath_scale;
        let scale_for = |s: i32| {
            if s == crate::fluid_cursor::shapes::SHAPE_GRAB
                || s == crate::fluid_cursor::shapes::SHAPE_GRABBING
            {
                1.0
            } else {
                normal_scale
            }
        };
        snap.click_scale = (scale_for(self.prev_shape)
            + (scale_for(self.curr_shape) - scale_for(self.prev_shape)) * shape_eased)
            * self.shake_scale;
        snap.click_pulse = click_pulse;
        snap.click_x = self.click_pulse_x;
        snap.click_y = self.click_pulse_y;
        snap.prev_shape = self.prev_shape;
        snap.curr_shape = self.curr_shape;
        snap.prev_cursor_style = if self.shape_blend_raw < 1.0 && self.prev_style != self.curr_style
        {
            self.prev_style
        } else {
            -1
        };
        snap.shape_blend = shape_eased;
        snap.curve_spin = if cfg.enable_morph && use_spin_anim {
            (self.latched_spin * (self.morph * PI).sin() + self.recovery_spin_pulse * 0.5)
                .clamp(-1.0, 1.0)
        } else {
            0.0
        };
        snap.master_opacity = smoothstep(0.0, 1.0, self.idle_fade);
        snap.min_x = min_x;
        snap.min_y = min_y;
        snap.max_x = max_x;
        snap.max_y = max_y;
        snap.next_auto_hide_wake_sec = next_auto_hide_wake_sec;

        let mut animated_shape = show_cursor_shape
            && (is_animated_shape(self.curr_shape) || is_animated_shape(self.prev_shape));
        if (cfg.breathing_effect
            || (cfg.rainbow_cursor
                && cfg.invert_mode == crate::fluid_cursor::config::InvertMode::Off
                && show_cursor_shape))
            && snap.master_opacity > 0.01
        {
            animated_shape = true;
        }
        let angle_settled = wrap_angle_delta(REST_ANGLE_RAD, self.render_angle).abs() < 0.004;
        let spin_settled = self.recovery_spin_pulse.abs() < 0.01 && self.latched_spin.abs() < 0.015;
        let shape_settled = self.shape_blend_raw >= 1.0;
        let trail_empty = snap.trail.is_empty();
        let click_done = click_pulse == 0.0 && self.click_scale == 1.0 && !self.button_down;
        let shake_settled = (self.shake_scale - 1.0).abs() < 0.004
            && self.shake_scale_vel.abs() < 0.01
            && now_sec >= self.shake_boost_until_sec;
        snap.is_idle = !animated_shape
            && idle_sec > 0.08
            && self.morph == 0.0
            && self.trail_vis == 0.0
            && trail_empty
            && snap.sparks.is_empty()
            && shape_settled
            && spin_settled
            && fade_settled
            && shake_settled
            && (!show_cursor_shape || angle_settled)
            && click_done;
        self.last_step_idle = snap.is_idle;
    }
}
