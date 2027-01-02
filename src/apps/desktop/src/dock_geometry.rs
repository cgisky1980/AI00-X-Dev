//! 侧边任务栏与底岛的纯几何计算（无 Win32 / 无 serde 依赖，可独立单测）。
//!
//! 坐标约定：
//! - 物理像素：Windows 虚拟屏坐标（副屏可为负）。
//! - overlay 局部逻辑坐标（CSS px）：`(physical - bounds.origin) / scale_factor`。
//! - 系统栏占位 `reserved_edges` 为物理像素，相对显示器边界；接管主屏任务栏后不含已隐藏的主屏任务栏，
//!   但仍包含其他 AppBar 与副屏自身任务栏。

/// 侧栏默认逻辑宽度（CSS px），与 A 冻结的 v1 一致。
pub const DEFAULT_SIDE_WIDTH_LOGICAL: f64 = 56.0;
/// 触边唤出阈值（逻辑 px），物理阈值 = `round(EDGE_REVEAL_LOGICAL * scale_factor)`。
#[cfg(test)]
pub const EDGE_REVEAL_LOGICAL: f64 = 10.0;

/// 物理像素矩形（虚拟屏坐标）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectI {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl RectI {
    #[cfg(test)]
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.width)
    }

    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.height)
    }

    /// 半开区间命中：`x <= px < right && y <= py < bottom`（相邻屏边界不双触发）。
    #[cfg(test)]
    pub const fn contains_half_open(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// 物理像素四边占位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InsetsI {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl InsetsI {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }
}

/// overlay 局部逻辑坐标矩形（CSS px）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RectF {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// overlay 局部逻辑坐标四边占位（CSS px）。
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct InsetsF {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// 侧栏停靠边。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockEdge {
    Left,
    Right,
}

/// 侧栏显示模式：常驻 / 智能隐藏 / 贴边隐藏。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockMode {
    Always,
    Smart,
    #[cfg(test)]
    Edge,
}

/// 前台窗口占用状态（自动让位判定）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundKind {
    Normal,
    Maximized,
    Fullscreen,
}

/// 常驻预留（物理像素）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reservation {
    pub edge: DockEdge,
    pub width: i32,
}

/// 常驻预留（overlay 局部逻辑 px）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReservationF {
    pub edge: DockEdge,
    pub width: f64,
}

/// 计算显示区域的输入。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RegionInput {
    /// 目标显示器物理边界（= overlay 窗口覆盖范围）。
    pub bounds: RectI,
    /// 显示器 DPI 缩放（1.0 / 1.25 / 1.5 / 1.75 / 2.0）。
    pub scale_factor: f64,
    /// 系统栏（保留的任务栏 + 其他 AppBar + 副屏自身任务栏）占位，物理像素。
    pub reserved_edges: InsetsI,
    /// 本进程是否已成功接管隐藏主屏任务栏。
    pub takeover_active: bool,
    /// 目标显示器是否允许本应用预留（仅主屏：SPI_SETWORKAREA 只作用于主屏）。
    pub reserve_allowed: bool,
    /// 侧栏显示模式。
    pub mode: DockMode,
    /// 侧栏停靠边（常驻预留使用）。
    pub edge: DockEdge,
    /// 侧栏逻辑宽度（CSS px）。
    pub side_width_logical: f64,
    /// 前台窗口状态。
    pub foreground: ForegroundKind,
}

/// 计算显示区域的输出（同时含物理与 overlay 局部逻辑坐标）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RegionOutput {
    pub bounds: RectI,
    pub reserved_edges: InsetsI,
    /// bounds − 系统栏（不含本应用预留）。
    pub usable: RectI,
    /// 本应用常驻预留（物理）；仅接管成功 + 允许预留 + 常驻模式时非空。
    pub dock_reservation: Option<Reservation>,
    /// usable − 常驻预留条带（应用可用的内容区）。
    pub content: RectI,
    pub bounds_local: RectF,
    pub usable_local: RectF,
    pub reserved_edges_local: InsetsF,
    pub dock_reservation_local: Option<ReservationF>,
    pub content_local: RectF,
}

fn safe_scale(scale_factor: f64) -> f64 {
    if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    }
}

/// 由显示器边界与当前工作区反推系统栏占位（四边非负）。
pub fn insets_from_rects(bounds: RectI, work: RectI) -> InsetsI {
    InsetsI {
        left: (work.x - bounds.x).max(0),
        top: (work.y - bounds.y).max(0),
        right: (bounds.right() - work.right()).max(0),
        bottom: (bounds.bottom() - work.bottom()).max(0),
    }
}

/// 从显示器边界扣除四边占位；结果不会为负宽高。
pub fn subtract_insets(bounds: RectI, insets: InsetsI) -> RectI {
    let left = bounds.x.saturating_add(insets.left.max(0));
    let top = bounds.y.saturating_add(insets.top.max(0));
    let right = bounds.right().saturating_sub(insets.right.max(0)).max(left);
    let bottom = bounds
        .bottom()
        .saturating_sub(insets.bottom.max(0))
        .max(top);
    RectI {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    }
}

/// 物理矩形换算为 overlay 局部逻辑坐标（以 `bounds` 左上角为原点）。
pub fn to_local_logical(rect: RectI, bounds: RectI, scale_factor: f64) -> RectF {
    let scale = safe_scale(scale_factor);
    RectF {
        x: f64::from(rect.x - bounds.x) / scale,
        y: f64::from(rect.y - bounds.y) / scale,
        width: f64::from(rect.width) / scale,
        height: f64::from(rect.height) / scale,
    }
}

/// 物理四边占位换算为逻辑坐标。
pub fn insets_to_local_logical(insets: InsetsI, scale_factor: f64) -> InsetsF {
    let scale = safe_scale(scale_factor);
    InsetsF {
        left: f64::from(insets.left) / scale,
        top: f64::from(insets.top) / scale,
        right: f64::from(insets.right) / scale,
        bottom: f64::from(insets.bottom) / scale,
    }
}

/// 侧栏逻辑宽度换算为物理像素并夹在可用宽度内。
pub fn physical_side_width(side_width_logical: f64, scale_factor: f64, usable_width: i32) -> i32 {
    let scale = safe_scale(scale_factor);
    let logical = if side_width_logical.is_finite() {
        side_width_logical.max(0.0)
    } else {
        0.0
    };
    let max_width = i64::from(usable_width.max(0));
    let physical = (logical * scale).round();
    if !physical.is_finite() {
        return 0;
    }
    let clamped = if physical >= max_width as f64 {
        max_width
    } else {
        physical.max(0.0) as i64
    };
    clamped as i32
}

/// 是否启用常驻预留：接管成功 + 目标允许预留（主屏）+ 常驻模式。
pub fn reservation_active(input: &RegionInput) -> bool {
    input.takeover_active && input.reserve_allowed && input.mode == DockMode::Always
}

/// 侧栏是否应当可见（底岛让位由 D 侧按前台状态处理）。
#[cfg(test)]
pub fn side_bar_visible(input: &RegionInput) -> bool {
    match input.mode {
        DockMode::Always => input.foreground != ForegroundKind::Fullscreen,
        DockMode::Smart => input.foreground == ForegroundKind::Normal,
        DockMode::Edge => false,
    }
}

/// 计算显示区域（物理 + overlay 局部逻辑坐标）。
pub fn compute_display_region(input: &RegionInput) -> RegionOutput {
    let scale = safe_scale(input.scale_factor);
    let usable = subtract_insets(input.bounds, input.reserved_edges);
    let reserve = if reservation_active(input) {
        let width = physical_side_width(input.side_width_logical, scale, usable.width);
        if width > 0 {
            Some(Reservation {
                edge: input.edge,
                width,
            })
        } else {
            None
        }
    } else {
        None
    };
    let content = match reserve {
        Some(reservation) => match reservation.edge {
            DockEdge::Left => RectI {
                x: usable.x.saturating_add(reservation.width),
                y: usable.y,
                width: (usable.width - reservation.width).max(0),
                height: usable.height,
            },
            DockEdge::Right => RectI {
                x: usable.x,
                y: usable.y,
                width: (usable.width - reservation.width).max(0),
                height: usable.height,
            },
        },
        None => usable,
    };
    RegionOutput {
        bounds: input.bounds,
        reserved_edges: input.reserved_edges,
        usable,
        dock_reservation: reserve,
        content,
        bounds_local: to_local_logical(input.bounds, input.bounds, scale),
        usable_local: to_local_logical(usable, input.bounds, scale),
        reserved_edges_local: insets_to_local_logical(input.reserved_edges, scale),
        dock_reservation_local: reserve.map(|reservation| ReservationF {
            edge: reservation.edge,
            width: f64::from(reservation.width) / scale,
        }),
        content_local: to_local_logical(content, input.bounds, scale),
    }
}

/// 触边唤出判定：指针物理坐标 + overlay 所在显示器物理矩形（半开区间）。
#[cfg(test)]
pub fn edge_reveal_hit(
    bounds: RectI,
    scale_factor: f64,
    edge: DockEdge,
    pointer: (i32, i32),
) -> bool {
    let (px, py) = pointer;
    if !bounds.contains_half_open(px, py) {
        return false;
    }
    let scale = safe_scale(scale_factor);
    let threshold = (EDGE_REVEAL_LOGICAL * scale).round() as i32;
    match edge {
        DockEdge::Left => px <= bounds.x.saturating_add(threshold),
        DockEdge::Right => px >= bounds.right().saturating_sub(threshold),
    }
}

/// 恢复保存的工作区前的拓扑校验：显示器矩形一致且保存的工作区落在当前显示器内。
pub fn saved_work_area_applicable(
    saved_bounds: RectI,
    saved_work: RectI,
    current_bounds: RectI,
) -> bool {
    saved_bounds == current_bounds
        && saved_work.width > 0
        && saved_work.height > 0
        && saved_work.x >= current_bounds.x
        && saved_work.y >= current_bounds.y
        && saved_work.right() <= current_bounds.right()
        && saved_work.bottom() <= current_bounds.bottom()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DISPLAY2: RectI = RectI::new(-2880, 0, 2880, 1800);
    const DISPLAY1: RectI = RectI::new(0, 0, 2560, 1440);
    const NARROW: RectI = RectI::new(0, 0, 800, 600);

    fn assert_rect_f(actual: RectF, expected: (f64, f64, f64, f64)) {
        assert!(
            (actual.x - expected.0).abs() < 1e-9
                && (actual.y - expected.1).abs() < 1e-9
                && (actual.width - expected.2).abs() < 1e-9
                && (actual.height - expected.3).abs() < 1e-9,
            "rect mismatch: {actual:?} vs {expected:?}"
        );
    }

    fn input(bounds: RectI, scale: f64) -> RegionInput {
        RegionInput {
            bounds,
            scale_factor: scale,
            reserved_edges: InsetsI::default(),
            takeover_active: false,
            reserve_allowed: false,
            mode: DockMode::Smart,
            edge: DockEdge::Left,
            side_width_logical: DEFAULT_SIDE_WIDTH_LOGICAL,
            foreground: ForegroundKind::Normal,
        }
    }

    // ---- C1 左侧副屏负坐标 + 150% + 底部系统栏并存 ----

    #[test]
    fn c1_secondary_150_percent_with_bottom_taskbar() {
        let mut base = input(DISPLAY2, 1.5);
        base.reserved_edges = InsetsI::new(0, 0, 0, 72);

        // 1a 纯几何：允许预留时左停靠 56 逻辑 = 84 物理
        let mut reserve = base;
        reserve.takeover_active = true;
        reserve.reserve_allowed = true;
        reserve.mode = DockMode::Always;
        reserve.edge = DockEdge::Left;
        let out = compute_display_region(&reserve);
        assert_eq!(out.usable, RectI::new(-2880, 0, 2880, 1728));
        assert_rect_f(out.usable_local, (0.0, 0.0, 1920.0, 1152.0));
        assert_rect_f(out.reserved_edges_local.to_rect(), (0.0, 0.0, 0.0, 48.0));
        assert_eq!(
            out.dock_reservation,
            Some(Reservation {
                edge: DockEdge::Left,
                width: 84
            })
        );
        assert_eq!(out.content, RectI::new(-2796, 0, 2796, 1728));
        assert_rect_f(out.content_local, (56.0, 0.0, 1864.0, 1152.0));

        // 1b 智能/贴边：不预留，content = usable
        let mut smart = base;
        smart.takeover_active = true;
        smart.reserve_allowed = true;
        smart.mode = DockMode::Smart;
        let out = compute_display_region(&smart);
        assert_eq!(out.dock_reservation, None);
        assert_rect_f(out.content_local, (0.0, 0.0, 1920.0, 1152.0));

        // 运行期副屏不允许预留：即使常驻也不预留
        let mut secondary_always = base;
        secondary_always.takeover_active = true;
        secondary_always.reserve_allowed = false;
        secondary_always.mode = DockMode::Always;
        let out = compute_display_region(&secondary_always);
        assert_eq!(out.dock_reservation, None);
        assert_rect_f(out.content_local, (0.0, 0.0, 1920.0, 1152.0));
    }

    // ---- C2 主屏 2560×1440@100% 右停靠 ----

    #[test]
    fn c2_primary_right_dock_cases() {
        // 2a 接管 + 常驻右停靠 64
        let mut reserve = input(DISPLAY1, 1.0);
        reserve.takeover_active = true;
        reserve.reserve_allowed = true;
        reserve.mode = DockMode::Always;
        reserve.edge = DockEdge::Right;
        reserve.side_width_logical = 64.0;
        let out = compute_display_region(&reserve);
        assert_rect_f(out.usable_local, (0.0, 0.0, 2560.0, 1440.0));
        assert_eq!(
            out.dock_reservation_local,
            Some(ReservationF {
                edge: DockEdge::Right,
                width: 64.0
            })
        );
        assert_eq!(out.content, RectI::new(0, 0, 2496, 1440));
        assert_rect_f(out.content_local, (0.0, 0.0, 2496.0, 1440.0));

        // 2b 接管 + 智能（普通前台）
        let mut smart = input(DISPLAY1, 1.0);
        smart.takeover_active = true;
        smart.reserve_allowed = true;
        smart.mode = DockMode::Smart;
        let out = compute_display_region(&smart);
        assert_eq!(out.dock_reservation, None);
        assert_rect_f(out.content_local, (0.0, 0.0, 2560.0, 1440.0));

        // 2c 保留任务栏 T=0 + 常驻请求：不预留，工作区保持系统值
        let mut kept = input(DISPLAY1, 1.0);
        kept.reserved_edges = InsetsI::new(0, 0, 0, 48);
        kept.takeover_active = false;
        kept.reserve_allowed = true;
        kept.mode = DockMode::Always;
        kept.edge = DockEdge::Right;
        let out = compute_display_region(&kept);
        assert_eq!(out.dock_reservation, None);
        assert_rect_f(out.usable_local, (0.0, 0.0, 2560.0, 1392.0));
        assert_rect_f(out.content_local, (0.0, 0.0, 2560.0, 1392.0));
    }

    // ---- C3 窄屏 800×600 接管 + 常驻左 56 ----

    #[test]
    fn c3_narrow_screen_content_rect() {
        let mut narrow = input(NARROW, 1.0);
        narrow.takeover_active = true;
        narrow.reserve_allowed = true;
        narrow.mode = DockMode::Always;
        narrow.edge = DockEdge::Left;
        let out = compute_display_region(&narrow);
        assert_rect_f(out.content_local, (56.0, 0.0, 744.0, 600.0));
        // 岛 L3 居中于 content、底边留 14px 脚部留白：x=56+(744-332)/2=262, top=600-14-320=266
        assert_rect_f(out.content_local, (56.0, 0.0, 744.0, 600.0));

        let mut smart = input(NARROW, 1.0);
        smart.takeover_active = true;
        smart.reserve_allowed = true;
        smart.mode = DockMode::Smart;
        let out = compute_display_region(&smart);
        assert_rect_f(out.content_local, (0.0, 0.0, 800.0, 600.0));
    }

    // ---- C4 拔屏恢复 ----

    #[test]
    fn c4_unplug_recompute() {
        // 拔屏前：DISPLAY2 @150% 常驻左 56
        let mut before = input(DISPLAY2, 1.5);
        before.reserved_edges = InsetsI::new(0, 0, 0, 72);
        before.takeover_active = true;
        before.reserve_allowed = true;
        before.mode = DockMode::Always;
        let out_before = compute_display_region(&before);
        assert_rect_f(out_before.content_local, (56.0, 0.0, 1864.0, 1152.0));

        // 拔屏后：overlay 回 DISPLAY1 @100%
        let mut after = input(DISPLAY1, 1.0);
        after.takeover_active = true;
        after.reserve_allowed = true;
        after.mode = DockMode::Always;
        let out_after = compute_display_region(&after);
        assert_rect_f(out_after.content_local, (56.0, 0.0, 2504.0, 1440.0));
        // 岛 L1 居中 x=56+(2504-112)/2=1252, top=1440-14-48=1378
        let island_x = out_after.content_local.x + (out_after.content_local.width - 112.0) / 2.0;
        let island_top = out_after.content_local.y + out_after.content_local.height - 14.0 - 48.0;
        assert!((island_x - 1252.0).abs() < 1e-9);
        assert!((island_top - 1378.0).abs() < 1e-9);
    }

    // ---- S1–S4 触边判定 ----

    #[test]
    fn edge_reveal_hits() {
        // S1 DISPLAY2 @150% thr=15
        assert!(edge_reveal_hit(DISPLAY2, 1.5, DockEdge::Left, (-2870, 400)));
        assert!(!edge_reveal_hit(
            DISPLAY2,
            1.5,
            DockEdge::Left,
            (-2864, 400)
        ));
        assert!(edge_reveal_hit(
            DISPLAY2,
            1.5,
            DockEdge::Left,
            (-2880, 1799)
        ));
        assert!(!edge_reveal_hit(
            DISPLAY2,
            1.5,
            DockEdge::Left,
            (-2880, 1800)
        ));
        assert!(edge_reveal_hit(DISPLAY2, 1.5, DockEdge::Right, (-10, 400)));
        assert!(!edge_reveal_hit(DISPLAY2, 1.5, DockEdge::Right, (0, 400)));

        // S2 DISPLAY1 @100% thr=10
        assert!(edge_reveal_hit(DISPLAY1, 1.0, DockEdge::Right, (2555, 700)));
        assert!(!edge_reveal_hit(
            DISPLAY1,
            1.0,
            DockEdge::Right,
            (2549, 700)
        ));
        assert!(!edge_reveal_hit(
            DISPLAY1,
            1.0,
            DockEdge::Right,
            (2555, 1500)
        ));
        assert!(edge_reveal_hit(DISPLAY1, 1.0, DockEdge::Left, (0, 700)));
        assert!(edge_reveal_hit(DISPLAY1, 1.0, DockEdge::Left, (10, 700)));
        assert!(!edge_reveal_hit(DISPLAY1, 1.0, DockEdge::Left, (11, 700)));

        // S3 800×600 @100% thr=10
        assert!(edge_reveal_hit(NARROW, 1.0, DockEdge::Left, (5, 300)));
        assert!(!edge_reveal_hit(NARROW, 1.0, DockEdge::Left, (11, 300)));

        // S4 拔屏后旧屏坐标不命中任何显示器
        assert!(!edge_reveal_hit(
            DISPLAY1,
            1.0,
            DockEdge::Left,
            (-2870, 400)
        ));
    }

    // ---- 真值表 A1–A9 可见性/预留语义 ----

    #[test]
    fn truth_table_reservation_and_visibility() {
        let mut base = input(DISPLAY1, 1.0);
        base.takeover_active = true;
        base.reserve_allowed = true;

        // A2–A4 常驻：预留始终存在；全屏隐藏图标（可见性）
        base.mode = DockMode::Always;
        for (fg, visible) in [
            (ForegroundKind::Normal, true),
            (ForegroundKind::Maximized, true),
            (ForegroundKind::Fullscreen, false),
        ] {
            let mut case = base;
            case.foreground = fg;
            let out = compute_display_region(&case);
            assert!(out.dock_reservation.is_some());
            assert_eq!(side_bar_visible(&case), visible);
        }

        // A5–A7 智能：不预留；仅普通前台可见
        base.mode = DockMode::Smart;
        for (fg, visible) in [
            (ForegroundKind::Normal, true),
            (ForegroundKind::Maximized, false),
            (ForegroundKind::Fullscreen, false),
        ] {
            let mut case = base;
            case.foreground = fg;
            let out = compute_display_region(&case);
            assert!(out.dock_reservation.is_none());
            assert_eq!(side_bar_visible(&case), visible);
        }

        // A8 贴边：不预留，默认不可见（贴边唤出由前端处理）
        base.mode = DockMode::Edge;
        base.foreground = ForegroundKind::Normal;
        let out = compute_display_region(&base);
        assert!(out.dock_reservation.is_none());
        assert!(!side_bar_visible(&base));

        // A1 保留 T=0：无预留
        let mut kept = input(DISPLAY1, 1.0);
        kept.mode = DockMode::Always;
        kept.reserve_allowed = true;
        kept.reserved_edges = InsetsI::new(0, 0, 0, 48);
        let out = compute_display_region(&kept);
        assert!(out.dock_reservation.is_none());
        assert_rect_f(out.content_local, (0.0, 0.0, 2560.0, 1392.0));
    }

    #[test]
    fn insets_and_restore_topology() {
        let bounds = RectI::new(-2880, 0, 2880, 1800);
        let work = RectI::new(-2880, 0, 2880, 1728);
        assert_eq!(insets_from_rects(bounds, work), InsetsI::new(0, 0, 0, 72));

        // 拓扑一致且工作区有效 → 可写回
        let saved_work = RectI::new(0, 0, 2560, 1392);
        assert!(saved_work_area_applicable(DISPLAY1, saved_work, DISPLAY1));
        // 拓扑变化 → 不写回旧矩形
        assert!(!saved_work_area_applicable(
            DISPLAY1,
            saved_work,
            RectI::new(0, 0, 1920, 1080)
        ));
        // 保存工作区越界 → 不写回
        assert!(!saved_work_area_applicable(
            DISPLAY1,
            RectI::new(0, 0, 2560, 1600),
            DISPLAY1
        ));
    }

    #[test]
    fn physical_width_scaling_and_clamp() {
        assert_eq!(physical_side_width(56.0, 1.0, 2560), 56);
        assert_eq!(physical_side_width(56.0, 1.5, 2880), 84);
        assert_eq!(physical_side_width(56.0, 2.0, 2560), 112);
        assert_eq!(physical_side_width(56.0, 1.0, 40), 40);
        assert_eq!(physical_side_width(-5.0, 1.0, 100), 0);
        assert_eq!(physical_side_width(f64::NAN, 1.0, 100), 0);
    }
}

impl InsetsF {
    #[cfg(test)]
    fn to_rect(self) -> RectF {
        RectF {
            x: self.left,
            y: self.top,
            width: self.right,
            height: self.bottom,
        }
    }
}
