/**
 * 动态背景工作台 — `scene:page` 入口。
 *
 * 契约与 overlay 插件完全一致：导出 `activate(ctx)`，通过 `ctx.mount` 挂载
 * DOM，通过 `ctx.invoke` 调用宿主命令。不引入任何插件私有协议。
 *
 * 能力边界（见 client/参考/2026-11-07-工作台插件规范.md）：
 * - 只调宿主公开命令；不碰 `pref_*` 等内部命令。
 * - 只读 `document.documentElement.lang` 选文案表，不直连宿主 i18n 实例。
 * - 全部状态释放走 activate 返回的 cleanup，并额外导出幂等 `deactivate()`。
 */

const STYLE_ID = "ai00x-wbw-style";
const POLL_INTERVAL_MS = 5000;
const APPLIED_KEY = "appliedProjectId";
/** 上次选中的工程（重启后按「上次选中 → 已应用 → 第一项」恢复）。 */
const SELECTED_KEY = "selectedProjectId";
/** 内置示例动态背景（可编辑样品）：与系统两套风格包一一对应，首次使用工作台时自动生成。 */
const DEFAULT_PROJECTS = [
  { name: "Ai00-X · 灵", template: "ink", style: "xindongfang" },
  { name: "Ai00-X · 漫", template: "comic", style: "comic" },
];
const DEFAULT_SEEDED_KEY = "seededDefaultProjects";
/** 内置背景受保护：名字以此前缀开头即视为内置（列表里不提供删除）。 */
const BUILTIN_PREFIX = "Ai00-X · ";
const isBuiltinName = (name) => name.startsWith(BUILTIN_PREFIX);

const CSS = `
.ai00x-wbw {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  font-family: var(--font-family-sans);
  color: var(--color-text-primary);
  /* 与宿主中央画布同层（L1 纸面），层级由宿主的项目栏/对话栏（L2）承担 */
  background-color: var(--color-bg-base);
}
.ai00x-wbw__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--spacing-4);
  margin-bottom: var(--spacing-6);
}
.ai00x-wbw__title {
  margin: 0;
  font-family: var(--font-family-serif);
  font-size: var(--font-size-4xl);
  font-weight: 500;
  letter-spacing: 0.02em;
}
.ai00x-wbw__sub {
  margin: var(--spacing-2) 0 0;
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
}
.ai00x-wbw__current {
  margin: var(--spacing-1) 0 0;
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}
.ai00x-wbw__hint {
  margin: var(--spacing-1) 0 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
.ai00x-wbw__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-2);
}
.ai00x-wbw__btn {
  padding: var(--spacing-2) var(--spacing-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-card);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-base);
  cursor: pointer;
  transition: border-color var(--motion-fast) var(--easing-standard),
    color var(--motion-fast) var(--easing-standard);
}
.ai00x-wbw__btn:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}
.ai00x-wbw__btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.ai00x-wbw__btn:disabled {
  cursor: default;
  opacity: 0.5;
}
.ai00x-wbw__btn--danger:hover {
  border-color: var(--color-error-solid);
  color: var(--color-error-solid);
}
.ai00x-wbw__list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: var(--spacing-4);
}
.ai00x-wbw__card {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-6);
  padding: var(--spacing-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background-color: var(--color-bg-card);
}
.ai00x-wbw__name {
  margin: 0;
  font-size: var(--font-size-xl);
  font-weight: 500;
}
.ai00x-wbw__desc {
  margin: 0;
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
}
.ai00x-wbw__meta {
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
.ai00x-wbw__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-1);
}
.ai00x-wbw__tag {
  padding: 0 var(--spacing-2);
  border-radius: var(--radius-full);
  background-color: var(--color-bg-sunken);
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
}
.ai00x-wbw__card-actions {
  margin-top: auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--spacing-2);
}
.ai00x-wbw__confirm {
  margin: 0;
  padding: var(--spacing-2) var(--spacing-3);
  border-radius: var(--radius-base);
  background-color: var(--color-error-bg);
  font-size: var(--font-size-sm);
  color: var(--color-error-solid);
}
.ai00x-wbw__empty,
.ai00x-wbw__error {
  padding: var(--spacing-8);
  border: 1px dashed var(--border-subtle);
  border-radius: var(--radius-lg);
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
}
.ai00x-wbw__error {
  border-style: solid;
  border-color: var(--color-error-border);
  color: var(--color-text-primary);
}
.ai00x-wbw__panel-title {
  margin: 0 0 var(--spacing-2);
  font-size: var(--font-size-xl);
  font-weight: 500;
  color: var(--color-error-solid);
}
.ai00x-wbw__empty-title {
  margin: 0 0 var(--spacing-2);
  font-size: var(--font-size-xl);
  font-weight: 500;
  color: var(--color-text-primary);
}
.ai00x-wbw__empty p,
.ai00x-wbw__error p {
  margin: 0 0 var(--spacing-2);
}
.ai00x-wbw__details {
  margin: var(--spacing-3) 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}
.ai00x-wbw__details pre {
  margin: var(--spacing-2) 0 0;
  padding: var(--spacing-3);
  max-height: 180px;
  overflow: auto;
  border-radius: var(--radius-base);
  background-color: var(--color-bg-sunken);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xs);
  white-space: pre-wrap;
  word-break: break-word;
}
.ai00x-wbw__status {
  min-height: var(--spacing-4);
  margin-bottom: var(--spacing-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}
.ai00x-wbw__status--error {
  color: var(--color-error-solid);
}
.ai00x-wbw__new-form {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-2);
  margin-bottom: var(--spacing-3);
}
.ai00x-wbw__input {
  flex: 1;
  min-width: 0;
  padding: var(--spacing-2) var(--spacing-3);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-secondary);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-base);
}
.ai00x-wbw__input:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.ai00x-wbw__preview {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-secondary);
  cursor: pointer;
}
.ai00x-wbw__preview iframe {
  position: absolute;
  top: 0;
  left: 0;
  width: 200%;
  height: 200%;
  border: 0;
  transform: scale(0.5);
  transform-origin: top left;
  pointer-events: none;
}
.ai00x-wbw__card.is-applied {
  border-color: var(--color-accent);
}
.ai00x-wbw__badge {
  display: inline-block;
  margin-left: var(--spacing-2);
  padding: 0 var(--spacing-2);
  border-radius: var(--radius-full);
  background-color: var(--color-accent);
  color: var(--color-accent-foreground);
  font-size: var(--font-size-xs);
}
/* 内置徽章：中性底 + 弱化文字，与「已应用」的强调徽章区分开 */
.ai00x-wbw__builtin {
  display: inline-block;
  margin-left: var(--spacing-2);
  padding: 0 var(--spacing-2);
  border-radius: var(--radius-full);
  background-color: var(--color-bg-sunken);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  white-space: nowrap;
}
.ai00x-wbw__sk-card {
  padding: var(--spacing-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background-color: var(--color-bg-card);
}
.ai00x-wbw__sk-media {
  width: 100%;
  aspect-ratio: 16 / 9;
  margin-bottom: var(--spacing-6);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-sunken);
  animation: ai00x-wbw-pulse 1.6s var(--easing-standard) infinite;
}
.ai00x-wbw__sk-line {
  height: var(--spacing-4);
  margin-bottom: var(--spacing-2);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-sunken);
  animation: ai00x-wbw-pulse 1.6s var(--easing-standard) infinite;
}
.ai00x-wbw__sk-line.is-short {
  width: 60%;
}
.ai00x-wbw__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@keyframes ai00x-wbw-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
@media (prefers-reduced-motion: reduce) {
  .ai00x-wbw__sk-media,
  .ai00x-wbw__sk-line {
    animation: none;
  }
}
/* 项目栏头部：搜索占一行、新建另起一行；不再放刷新（列表靠 5s 轮询与 AI 写后刷新自更新） */
.ai00x-wbw .ai00-x-wb-layout__rail-head {
  flex-direction: column;
  align-items: stretch;
  gap: var(--spacing-2);
}
/* 项目栏搜索 */
.ai00x-wbw__rail-search {
  width: 100%;
  min-width: 0;
  padding: var(--spacing-1) var(--spacing-3);
  border: var(--style-stroke-width, 1px) solid var(--border-subtle);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-secondary);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-sm);
}
/* 新建工程：独占一行、整宽、左对齐（与下方项目条目同一视觉基线），避免和搜索抢同一行 */
.ai00x-wbw .ai00-x-wb-layout__rail-btn.ai00x-wbw__rail-new {
  width: 100%;
  justify-content: flex-start;
  gap: var(--spacing-2);
  padding: var(--spacing-1) var(--spacing-3);
  border: var(--style-stroke-width, 1px) solid var(--border-subtle);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-card);
  font-size: var(--font-size-sm);
}
.ai00x-wbw .ai00-x-wb-layout__rail-btn.ai00x-wbw__rail-new::before {
  content: '+';
  font-size: var(--font-size-lg);
  line-height: 1;
  color: var(--color-text-muted);
}
.ai00x-wbw .ai00-x-wb-layout__rail-btn.ai00x-wbw__rail-new:hover {
  border-color: var(--color-accent);
}
.ai00x-wbw .ai00-x-wb-layout__rail-btn.ai00x-wbw__rail-new:hover::before {
  color: var(--color-accent);
}
.ai00x-wbw__rail-search:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.ai00x-wbw__rail-empty {
  margin: 0;
  padding: var(--spacing-2) var(--spacing-3);
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}
/* 左栏范式：上面工程列表（最多 46%），下面当前工程的对话列表 */
.ai00x-wbw .ai00-x-wb-layout__rail-list {
  flex: 0 1 auto;
  max-height: 46%;
}
.ai00x-wbw__conv {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  border-top: var(--style-stroke-width, 1px) solid var(--color-border);
}
.ai00x-wbw__conv-head {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  flex-shrink: 0;
  padding: var(--spacing-2) var(--spacing-3) var(--spacing-1);
}
.ai00x-wbw__conv-title {
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-muted);
}
.ai00x-wbw__conv-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--spacing-1);
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--spacing-2) var(--spacing-2);
}
.ai00x-wbw__conv-item {
  padding: var(--spacing-2);
  font-size: var(--font-size-sm);
}
.ai00x-wbw__conv-empty {
  margin: 0;
  padding: var(--spacing-2) var(--spacing-3);
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
.ai00x-wbw__rail-add,
.ai00x-wbw__rail-remove {
  flex-shrink: 0;
  width: var(--spacing-5);
  height: var(--spacing-5);
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--font-size-base);
  line-height: 1;
  cursor: pointer;
}
.ai00x-wbw__rail-add:hover {
  background-color: var(--element-bg-subtle);
  color: var(--color-accent);
}
.ai00x-wbw__rail-remove:hover,
.ai00x-wbw__rail-remove[data-confirm="1"] {
  background-color: var(--color-error-bg);
  color: var(--color-error-solid);
}
/* 中央面板：已选项目详情（大预览 + 信息 + 操作） */
.ai00x-wbw__detail {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-3);
  max-width: 860px;
}
.ai00x-wbw__detail-preview {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: var(--style-stroke-width, 1px) solid var(--color-border);
  border-radius: var(--radius-md);
  background-color: var(--color-bg-secondary);
}
.ai00x-wbw__detail-preview iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  pointer-events: none;
}
.ai00x-wbw__preview-state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-2);
  padding: var(--spacing-4);
  background-color: var(--color-bg-secondary);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  text-align: center;
}
.ai00x-wbw__preview-state[hidden] {
  display: none;
}
.ai00x-wbw__preview-state p {
  margin: 0;
}
.ai00x-wbw__preview-state.is-failed {
  color: var(--color-text-primary);
}
`;

/**
 * 用户可见文案的唯一来源。
 *
 * 语言判定：`document.documentElement.lang` 以 `zh` 开头 → 中文，其余 → 英文；
 * 取不到或缺失条目时显式回落中文表（规范 1.6：不允许空串）。
 */
const STRINGS = {
  zh: {
    "app.title": "动态背景",
    "app.subtitle": "本机的动态背景工程，应用到桌面后即时生效。",
    "app.current.applied": "已应用（本工作台）：{name}",
    "app.current.none": "尚未通过本工作台应用任何背景",
    "app.current.hint": "该记录由本工作台保存；从其它入口更换桌面背景时不会同步。",
    "app.current.loading": "读取中…",
    "actions.new": "新建工程",
    "actions.retry": "重试",
    "actions.create": "创建",
    "actions.cancel": "取消",
    "actions.apply": "应用到桌面",
    "actions.reapply": "重新应用",
    "actions.applying": "应用中…",
    "actions.delete": "删除",
    "actions.confirmDelete": "确认删除",
    "actions.deleting": "删除中…",
    "conversation.title": "对话",
    "conversation.new": "新建对话",
    "conversation.empty": "这个工程还没有对话",
    "conversation.preparing": "正在准备对话…",
    "conversation.creating": "正在新建对话…",
    "conversation.noProject": "选择一个工程后查看对话",
    "conversation.untitled": "对话",
    "state.loading": "正在读取动态背景工程…",
    "status.nameRequired": "请先填写工程名称。",
    "status.nameDuplicated": "已存在同名工程「{name}」，换个名字再试。",
    "status.creating": "正在创建「{name}」…",
    "status.created": "已创建「{name}」。",
    "status.createFailed": "创建失败：{reason}",
    "status.applying": "正在应用「{name}」…",
    "status.applied": "已应用到桌面：{name}",
    "status.applyFailed": "应用失败：{reason}",
    "status.noProjectPath": "该工程没有可用的磁盘路径，无法应用。",
    "status.deleting": "正在删除「{name}」…",
    "status.deleted": "已删除「{name}」。",
    "status.deleteFailed": "删除失败：{reason}",
    "status.deleteArmed": "再点一次 × 删除「{name}」",
    "status.builtinLocked": "内置示例壁纸不能删除；可以在左侧对话中让 AI 修改，或新建一个工程。",
    "status.clearDesktopFailed": "恢复桌面默认背景失败，已保留该工程：{reason}",
    "status.refreshFailed": "刷新失败：{reason}",
    "status.settingsSaveFailed": "保存设置失败：{reason}",
    "empty.title": "还没有动态背景工程",
    "empty.hint": "新建一个带模板的工程，再点「应用到桌面」即可生效。",
    "empty.cta": "新建工程",
    "error.title": "读取动态背景工程失败",
    "error.hint": "请确认客户端内嵌服务已启动，然后重试。",
    "error.details": "查看错误详情",
    "card.noDescription": "无描述",
    "card.badge": "已应用",
    "card.builtin": "示例",
    "card.builtinHint": "内置示例壁纸，不可删除；可以在左侧对话中让 AI 修改。",
    "card.deleteConfirm": "删除「{name}」？磁盘上的工程目录会一并删除，此操作不可撤销。",
    "card.deleteAppliedConfirm": "「{name}」当前已应用到桌面。删除后桌面可能仍显示旧画面，且无法再从本工作台恢复；工程目录会一并删除，此操作不可撤销。",
    "a11y.preview": "「{name}」的预览",
    "a11y.select": "选中「{name}」作为对话目标",
    "form.placeholder": "工程名称，例如：夜雨青岚",
    "preview.loading": "预览加载中…",
    "preview.failed": "预览加载失败，请确认客户端内嵌服务已启动。",
    "search.placeholder": "搜索工程名称或描述",
    "search.noMatchShort": "没有匹配的工程",
    "search.emptyTitle": "没有匹配的工程",
    "search.emptyHint": "「{query}」没有匹配到任何工程，换个关键词或清除搜索。",
    "search.clear": "清除搜索",
    "status.previewUpdated": "预览已更新：{name}",
    "status.defaultSeeded": "已为你准备好示例壁纸「{name}」，点「应用到桌面」即可生效",
  },
  en: {
    "app.title": "Dynamic Backgrounds",
    "app.subtitle": "Wallpaper projects on this device; applying one takes effect on the desktop immediately.",
    "app.current.applied": "Applied (this workbench): {name}",
    "app.current.none": "No background has been applied from this workbench yet",
    "app.current.hint": "Recorded by this workbench; changes made from other entry points are not mirrored here.",
    "app.current.loading": "Loading…",
    "actions.new": "New project",
    "actions.retry": "Retry",
    "actions.create": "Create",
    "actions.cancel": "Cancel",
    "actions.apply": "Apply to desktop",
    "actions.reapply": "Apply again",
    "actions.applying": "Applying…",
    "actions.delete": "Delete",
    "actions.confirmDelete": "Confirm delete",
    "actions.deleting": "Deleting…",
    "conversation.title": "Chats",
    "conversation.new": "New chat",
    "conversation.empty": "No chats in this project yet",
    "conversation.preparing": "Preparing chats…",
    "conversation.creating": "Starting a new chat…",
    "conversation.noProject": "Pick a project to see its chats",
    "conversation.untitled": "Chat",
    "state.loading": "Loading wallpaper projects…",
    "status.nameRequired": "Please enter a project name.",
    "status.nameDuplicated": "A project named “{name}” already exists. Try another name.",
    "status.creating": "Creating “{name}”…",
    "status.created": "Created “{name}”.",
    "status.createFailed": "Failed to create: {reason}",
    "status.applying": "Applying “{name}”…",
    "status.applied": "Applied to desktop: {name}",
    "status.applyFailed": "Failed to apply: {reason}",
    "status.noProjectPath": "This project has no usable disk path, so it cannot be applied.",
    "status.deleting": "Deleting “{name}”…",
    "status.deleted": "Deleted “{name}”.",
    "status.deleteFailed": "Failed to delete: {reason}",
    "status.deleteArmed": "Click × again to delete “{name}”",
    "status.builtinLocked": "Built-in sample wallpapers cannot be deleted. Ask AI to edit one in the chat, or create a new project.",
    "status.clearDesktopFailed": "Failed to restore the default desktop background; the project was kept: {reason}",
    "status.refreshFailed": "Failed to refresh: {reason}",
    "status.settingsSaveFailed": "Failed to save settings: {reason}",
    "empty.title": "No wallpaper projects yet",
    "empty.hint": "Create a project from the template, then choose “Apply to desktop”.",
    "empty.cta": "New project",
    "error.title": "Failed to load wallpaper projects",
    "error.hint": "Make sure the built-in server is running, then retry.",
    "error.details": "Show error details",
    "card.noDescription": "No description",
    "card.badge": "Applied",
    "card.builtin": "Sample",
    "card.builtinHint": "Built-in sample wallpaper; cannot be deleted. Ask AI to edit it in the chat.",
    "card.deleteConfirm": "Delete “{name}”? The project folder on disk is removed too; this cannot be undone.",
    "card.deleteAppliedConfirm": "“{name}” is currently applied to the desktop. After deleting, the desktop may keep showing the old frame and it cannot be restored from this workbench; the project folder is removed too and this cannot be undone.",
    "a11y.preview": "Preview of “{name}”",
    "a11y.select": "Select “{name}” as the chat target",
    "form.placeholder": "Project name, e.g. Misty Dusk",
    "preview.loading": "Loading preview…",
    "preview.failed": "Preview failed to load. Make sure the built-in server is running.",
    "search.placeholder": "Search projects by name or description",
    "search.noMatchShort": "No matching projects",
    "search.emptyTitle": "No matching projects",
    "search.emptyHint": "“{query}” matched no project. Try another keyword or clear the search.",
    "search.clear": "Clear search",
    "status.previewUpdated": "Preview updated: {name}",
    "status.defaultSeeded": "Sample wallpapers ready: {name} — choose \"Apply to desktop\" to activate one",
  },
};

function readLang() {
  const raw = (document.documentElement.getAttribute("lang") || "").trim().toLowerCase();
  if (!raw) return "zh";
  return raw.startsWith("zh") ? "zh" : "en";
}

function translate(key, params) {
  const lang = readLang();
  const text = STRINGS[lang]?.[key] ?? STRINGS.zh[key] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) =>
    params[name] === undefined ? match : String(params[name]),
  );
}

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return false;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
  return true;
}

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch],
  );

const formatTime = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const describeError = (error) => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};

/** 工程静态预览地址（宿主内嵌静态服务，与 apply 命令写入的 URL 同源）。 */
const previewUrl = (dir) =>
  `http://127.0.0.1:2100/wallpaper/projects/${encodeURIComponent(dir)}/index.html`;

/** 预览 iframe 超过该时长仍未触发 load 就按失败处理（内嵌服务未启动/工程无入口）。 */
const PREVIEW_TIMEOUT_MS = 12000;

/** 预览容器 → 重新加载函数（供「重试」按钮与宿主回写通知复用）。 */
const previewReloads = new WeakMap();

/**
 * 预览占位：进入即显示「加载中」，load 成功后隐藏；超时或 error 显示失败与重试。
 * 重试只换 src（带 cache-bust）并重新计时，不复用旧计时器。
 */
const armPreview = (box, dir, signal) => {
  const frame = box.querySelector("iframe");
  const placeholder = box.querySelector("[data-preview-state]");
  if (!frame || !placeholder) return;
  let timer = null;
  const stopTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const showLoading = () => {
    stopTimer();
    placeholder.hidden = false;
    placeholder.className = "ai00x-wbw__preview-state";
    placeholder.textContent = translate("preview.loading");
    timer = setTimeout(showFailed, PREVIEW_TIMEOUT_MS);
  };
  const showFailed = () => {
    stopTimer();
    placeholder.hidden = false;
    placeholder.className = "ai00x-wbw__preview-state is-failed";
    placeholder.innerHTML = `
      <p>${escapeHtml(translate("preview.failed"))}</p>
      <button type="button" class="ai00x-wbw__btn" data-action="reload-preview" data-id="${escapeHtml(dir)}">
        ${escapeHtml(translate("actions.retry"))}
      </button>
    `;
  };
  const reload = () => {
    showLoading();
    frame.src = `${previewUrl(dir)}?v=${Date.now()}`;
  };
  previewReloads.set(box, reload);
  frame.addEventListener(
    "load",
    () => {
      stopTimer();
      placeholder.hidden = true;
    },
    { signal },
  );
  frame.addEventListener("error", showFailed, { signal });
  signal.addEventListener("abort", stopTimer, { once: true });
  showLoading();
};

const projectLabel = (project) => project?.name || project?.id || "";

/** 列表指纹：只在内容真的变化时重建 DOM，避免 5s 轮询反复重载预览 iframe。 */
const signatureOf = (list) =>
  JSON.stringify(list.map((p) => [p.id, p.name, p.description, p.updatedAt, p.projectPath]));

function createInstance(ctx) {
  const ownsStyle = injectStyles();
  const abort = new AbortController();
  const { signal } = abort;

  const root = document.createElement("div");
  root.className = "ai00x-wbw";
  root.innerHTML = `
    <div class="ai00-x-wb-layout">
      <aside class="ai00-x-wb-layout__rail">
        <div class="ai00-x-wb-layout__rail-head">
          <input class="ai00x-wbw__rail-search" type="search" data-search hidden />
          <button type="button" class="ai00-x-wb-layout__rail-btn ai00x-wbw__rail-new" data-action="new"></button>
        </div>
        <div class="ai00-x-wb-layout__rail-list" data-rail-list></div>
        <div class="ai00x-wbw__conv">
          <div class="ai00x-wbw__conv-head">
            <span class="ai00x-wbw__conv-title" data-conv-title></span>
          </div>
          <div class="ai00x-wbw__conv-list" data-conv-list></div>
        </div>
      </aside>
      <section class="ai00-x-wb-layout__main">
        <div class="ai00x-wbw__status" data-status role="status" aria-live="polite"></div>
        <div class="ai00x-wbw__body" data-body></div>
      </section>
    </div>
  `;
  ctx.mount(root);

  const bodyEl = root.querySelector("[data-body]");
  const statusEl = root.querySelector("[data-status]");
  const railListEl = root.querySelector("[data-rail-list]");
  const convTitleEl = root.querySelector("[data-conv-title]");
  const convListEl = root.querySelector("[data-conv-list]");
  const newBtn = root.querySelector('[data-action="new"]');
  const searchEl = root.querySelector("[data-search]");

  let disposed = false;
  let pollTimer = null;
  let loadToken = 0;
  let lastSignature = null;
  /** 本次挂载是否已检查过内置默认工程（避免每轮 load 重复建）。 */
  let seedingChecked = false;
  /** 上一次已上报给宿主的选中项：选中值可能先被赋值再 load，不能只比 prevSelected。 */
  let emittedSelection = null;
  /** 成功/进行中状态提示的自动消退计时器（错误提示保留，直到用户下一步操作）。 */
  let statusTimer = null;

  const state = {
    view: "loading",
    projects: [],
    error: "",
    appliedId: null,
    selectedId: null,
    autoRefresh: true,
    newFormOpen: false,
    draftName: "",
    focusNewForm: false,
    confirmDeleteId: null,
    creating: false,
    applyingId: null,
    deletingId: null,
    /** 项目栏搜索词（仅过滤已加载工程，不发请求）。 */
    query: "",
    status: null,
    /** 当前工程的对话列表（宿主广播；插件不持久化 sessionId）。 */
    conversations: [],
    conversationsProjectId: null,
    activeSessionId: null,
    conversationsPreparing: true,
    conversationCreating: false,
  };

  /** §6.2：向宿主上报当前工程（宿主据此绑定对话区会话；宿主缺席不影响主流程）。 */
  const emitActive = (projectId, title) => {
    try {
      ctx.bus.emit("workbench:active-project", { projectId, title: title || projectId });
    } catch {
      // 旧版宿主没有对话区——静默降级
    }
  };

  /** §6.2：宿主回写通知 → 强制重载对应工程的预览 iframe（绕过 signatureOf 防重建）。 */
  const offProjectWritten = ctx.bus.on("workbench:project-written", (data) => {
    const projectId = data && typeof data === "object" ? data.projectId : null;
    if (!projectId || disposed) return;
    const iframe = root.querySelector(
      `iframe[src*="/wallpaper/projects/${encodeURIComponent(projectId)}/"]`,
    );
    if (!iframe) return;
    const box = iframe.closest("[data-preview]");
    const reload = box ? previewReloads.get(box) : null;
    if (reload) reload();
    else iframe.src = `${previewUrl(projectId)}?v=${Date.now()}`;
    const project = state.projects.find((p) => p.id === projectId);
    setStatus("status.previewUpdated", { name: project ? projectLabel(project) : projectId }, "info");
  });

  /** 左栏对话列表：宿主广播当前工程的会话（插件只渲染，不持有 sessionId）。 */
  const offConversations = ctx.bus.on("workbench:conversations", (data) => {
    const payload = data && typeof data === "object" ? data : {};
    if (!payload.projectId) {
      resetConversationsFor(null);
      renderConversations();
      return;
    }
    if (payload.projectId !== state.selectedId) return;
    state.conversationsPreparing = false;
    state.conversationsProjectId = payload.projectId;
    state.conversationCreating = payload.creating === true;
    state.activeSessionId =
      typeof payload.activeSessionId === "string" ? payload.activeSessionId : null;
    state.conversations = Array.isArray(payload.items)
      ? payload.items.filter((item) => item && typeof item.sessionId === "string")
      : [];
    renderConversations();
  });

  /** 宿主对话区刚挂载：重播当前工程，避免 init 早于订阅导致绑定丢失。 */
  const offHostReady = ctx.bus.on("workbench:host-ready", () => {
    const project = state.projects.find((p) => p.id === state.selectedId);
    if (!project) return;
    emittedSelection = state.selectedId;
    emitActive(project.id, projectLabel(project));
  });

  const setStatus = (key, params, tone) => {
    state.status = key ? { key, params: params ?? null, tone: tone ?? "info" } : null;
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    // 成功/进行中提示 4s 后自动消退；错误保留到下一次操作（用户必须看见）
    if (key && (tone ?? "info") !== "error") {
      statusTimer = setTimeout(() => {
        statusTimer = null;
        if (disposed) return;
        state.status = null;
        renderStatus();
      }, 4000);
    }
  };

  const renderStatus = () => {
    const entry = state.status;
    statusEl.textContent = entry ? translate(entry.key, entry.params) : "";
    statusEl.className = `ai00x-wbw__status${entry?.tone === "error" ? " ai00x-wbw__status--error" : ""}`;
  };

  const renderHead = () => {
    newBtn.textContent = translate("actions.new");
    convTitleEl.textContent = translate("conversation.title");
    searchEl.hidden = state.view !== "ready" || state.projects.length === 0;
    searchEl.placeholder = translate("search.placeholder");
    searchEl.setAttribute("aria-label", translate("search.placeholder"));
    if (searchEl.value !== state.query) searchEl.value = state.query;
  };

  /** 项目栏搜索：只匹配已加载工程的名称/描述（大小写不敏感）。 */
  const visibleProjects = () => {
    const q = state.query.trim().toLowerCase();
    if (!q) return state.projects;
    return state.projects.filter((p) =>
      `${projectLabel(p)} ${p.description ?? ""}`.toLowerCase().includes(q),
    );
  };

  const renderSkeleton = () => {
    const grid = document.createElement("div");
    grid.className = "ai00x-wbw__list";
    grid.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i += 1) {
      const card = document.createElement("div");
      card.className = "ai00x-wbw__sk-card";
      card.innerHTML = `
        <div class="ai00x-wbw__sk-media"></div>
        <div class="ai00x-wbw__sk-line"></div>
        <div class="ai00x-wbw__sk-line is-short"></div>
      `;
      grid.appendChild(card);
    }
    bodyEl.appendChild(grid);
    const sr = document.createElement("p");
    sr.className = "ai00x-wbw__sr";
    sr.textContent = translate("state.loading");
    bodyEl.appendChild(sr);
  };

  const renderError = () => {
    const panel = document.createElement("div");
    panel.className = "ai00x-wbw__error";
    panel.setAttribute("role", "alert");
    panel.innerHTML = `
      <p class="ai00x-wbw__panel-title">${escapeHtml(translate("error.title"))}</p>
      <p>${escapeHtml(translate("error.hint"))}</p>
      <details class="ai00x-wbw__details">
        <summary>${escapeHtml(translate("error.details"))}</summary>
        <pre>${escapeHtml(state.error)}</pre>
      </details>
      <button type="button" class="ai00x-wbw__btn" data-action="retry">${escapeHtml(translate("actions.retry"))}</button>
    `;
    bodyEl.appendChild(panel);
  };

  const renderEmpty = () => {
    const box = document.createElement("div");
    box.className = "ai00x-wbw__empty";
    box.innerHTML = `
      <p class="ai00x-wbw__empty-title">${escapeHtml(translate("empty.title"))}</p>
      <p>${escapeHtml(translate("empty.hint"))}</p>
      <button type="button" class="ai00x-wbw__btn" data-action="new">${escapeHtml(translate("empty.cta"))}</button>
    `;
    bodyEl.appendChild(box);
  };

  /** 搜索无结果（与「完全没有工程」是两种空态）。 */
  const renderSearchEmpty = () => {
    const box = document.createElement("div");
    box.className = "ai00x-wbw__empty";
    box.setAttribute("data-search-empty", "");
    box.innerHTML = `
      <p class="ai00x-wbw__empty-title">${escapeHtml(translate("search.emptyTitle"))}</p>
      <p>${escapeHtml(translate("search.emptyHint", { query: state.query.trim() }))}</p>
      <button type="button" class="ai00x-wbw__btn" data-action="clear-search">${escapeHtml(translate("search.clear"))}</button>
    `;
    bodyEl.appendChild(box);
  };

  const renderNewForm = () => {
    const form = document.createElement("div");
    form.className = "ai00x-wbw__new-form";
    const creating = state.creating;
    form.innerHTML = `
      <input class="ai00x-wbw__input" type="text" data-name
        placeholder="${escapeHtml(translate("form.placeholder"))}"
        aria-label="${escapeHtml(translate("form.placeholder"))}" />
      <button type="button" class="ai00x-wbw__btn" data-action="create"${creating ? " disabled" : ""}>
        ${escapeHtml(translate("actions.create"))}
      </button>
      <button type="button" class="ai00x-wbw__btn" data-action="cancel-create"${creating ? " disabled" : ""}>
        ${escapeHtml(translate("actions.cancel"))}
      </button>
    `;
    const input = form.querySelector("[data-name]");
    input.value = state.draftName;
    bodyEl.appendChild(form);
    if (state.focusNewForm) {
      state.focusNewForm = false;
      input.focus();
    }
  };

  /** 项目栏条目（选中态 = selectedId；已应用徽标 = appliedId）。 */
  const renderRailList = () => {
    railListEl.innerHTML = "";
    const items = visibleProjects();
    if (state.projects.length > 0 && items.length === 0) {
      const note = document.createElement("p");
      note.className = "ai00x-wbw__rail-empty";
      note.textContent = translate("search.noMatchShort");
      railListEl.appendChild(note);
      return;
    }
    for (const project of items) {
      const dir = project.id;
      const name = projectLabel(project);
      const isActive = dir === state.selectedId;
      const isApplied = dir === state.appliedId;
      // 行内要放 +/× 两个按钮，不能用 <button> 包裹（非法嵌套）。
      const item = document.createElement("div");
      item.className = `ai00-x-wb-layout__rail-item${isActive ? " is-active" : ""}`;
      item.dataset.action = "select";
      item.dataset.id = dir;
      item.title = name;
      item.tabIndex = 0;
      item.setAttribute("role", "button");
      if (isActive) item.setAttribute("aria-current", "page");
      item.innerHTML = `
        <span class="ai00-x-wb-layout__rail-item-label">${escapeHtml(name)}</span>
        ${isBuiltinName(name) ? `<span class="ai00x-wbw__builtin">${escapeHtml(translate("card.builtin"))}</span>` : ""}
        ${isApplied ? `<span class="ai00-x-wb-layout__rail-item-badge">${escapeHtml(translate("card.badge"))}</span>` : ""}
      `;
      const add = document.createElement("button");
      add.type = "button";
      add.className = "ai00x-wbw__rail-add";
      add.dataset.action = "new-chat";
      add.dataset.id = dir;
      add.title = translate("conversation.new");
      add.setAttribute("aria-label", translate("conversation.new"));
      add.textContent = "+";
      item.appendChild(add);
      if (!isBuiltinName(name)) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "ai00x-wbw__rail-remove";
        remove.dataset.action = "rail-delete";
        remove.dataset.id = dir;
        remove.title = translate("actions.delete");
        remove.setAttribute("aria-label", translate("actions.delete"));
        remove.textContent = "×";
        if (state.confirmDeleteId === dir) remove.dataset.confirm = "1";
        item.appendChild(remove);
      }
      railListEl.appendChild(item);
    }
  };

  /** 换工程时清空对话列表，等宿主重新广播（准备期先显示占位）。 */
  const resetConversationsFor = (projectId) => {
    state.conversations = [];
    state.conversationsProjectId = null;
    state.activeSessionId = null;
    state.conversationsPreparing = Boolean(projectId);
    state.conversationCreating = false;
  };

  /** 渲染当前工程的对话列表（数据来自宿主广播；插件只发切换意图）。 */
  const renderConversations = () => {
    convListEl.innerHTML = "";
    if (!state.selectedId) {
      const hint = document.createElement("p");
      hint.className = "ai00x-wbw__conv-empty";
      hint.textContent = translate("conversation.noProject");
      convListEl.appendChild(hint);
      return;
    }
    if (state.conversationCreating) {
      const creating = document.createElement("p");
      creating.className = "ai00x-wbw__conv-empty";
      creating.textContent = translate("conversation.creating");
      convListEl.appendChild(creating);
    }
    if (!state.conversations.length) {
      if (!state.conversationCreating) {
        const hint = document.createElement("p");
        hint.className = "ai00x-wbw__conv-empty";
        hint.textContent = state.conversationsPreparing
          ? translate("conversation.preparing")
          : translate("conversation.empty");
        convListEl.appendChild(hint);
      }
      return;
    }
    for (const conversation of state.conversations) {
      const label =
        (typeof conversation.label === "string" && conversation.label.trim()) ||
        translate("conversation.untitled");
      const row = document.createElement("button");
      row.type = "button";
      row.className = `ai00-x-wb-layout__rail-item ai00x-wbw__conv-item${
        conversation.sessionId === state.activeSessionId ? " is-active" : ""
      }`;
      row.dataset.action = "switch-chat";
      row.dataset.sessionId = conversation.sessionId;
      row.title = label;
      row.textContent = label;
      convListEl.appendChild(row);
    }
  };

  /** 中央面板：已选项目展示（大预览 + 信息 + 应用/删除操作）。 */
  const renderDetail = (project) => {
    const dir = project.id;
    const name = projectLabel(project);
    const builtin = isBuiltinName(name);
    const isApplied = dir === state.appliedId;
    const confirming = state.confirmDeleteId === dir;
    const applying = state.applyingId === dir;
    const deleting = state.deletingId === dir;
    const busy = applying || deleting;
    const tags = (project.tags ?? [])
      .map((tag) => `<span class="ai00x-wbw__tag">${escapeHtml(tag)}</span>`)
      .join("");

    const detail = document.createElement("div");
    detail.className = "ai00x-wbw__detail";
    detail.innerHTML = `
      <div class="ai00x-wbw__detail-preview" data-preview>
        <iframe src="${previewUrl(dir)}" title="${escapeHtml(translate("a11y.preview", { name }))}"></iframe>
        <div class="ai00x-wbw__preview-state" data-preview-state></div>
      </div>
      <h2 class="ai00x-wbw__name">${escapeHtml(name)}${
        builtin ? `<span class="ai00x-wbw__builtin">${escapeHtml(translate("card.builtin"))}</span>` : ""
      }${
        isApplied ? `<span class="ai00x-wbw__badge">${escapeHtml(translate("card.badge"))}</span>` : ""
      }</h2>
      ${builtin ? `<p class="ai00x-wbw__hint">${escapeHtml(translate("card.builtinHint"))}</p>` : ""}
      <p class="ai00x-wbw__desc">${escapeHtml(project.description || translate("card.noDescription"))}</p>
      ${tags ? `<div class="ai00x-wbw__tags">${tags}</div>` : ""}
      <div class="ai00x-wbw__meta">${escapeHtml(formatTime(project.updatedAt))}</div>
      ${
        confirming
          ? `<p class="ai00x-wbw__confirm">${escapeHtml(
              translate(isApplied ? "card.deleteAppliedConfirm" : "card.deleteConfirm", { name }),
            )}</p>`
          : ""
      }
      <div class="ai00x-wbw__card-actions">
        ${
          builtin
            ? ""
            : confirming
            ? `<button type="button" class="ai00x-wbw__btn" data-action="cancel-delete" data-id="${escapeHtml(dir)}">
                 ${escapeHtml(translate("actions.cancel"))}
               </button>
               <button type="button" class="ai00x-wbw__btn ai00x-wbw__btn--danger" data-action="delete" data-id="${escapeHtml(dir)}">
                 ${escapeHtml(deleting ? translate("actions.deleting") : translate("actions.confirmDelete"))}
               </button>`
            : `<button type="button" class="ai00x-wbw__btn ai00x-wbw__btn--danger" data-action="ask-delete" data-id="${escapeHtml(dir)}"${busy ? " disabled" : ""}>
                 ${escapeHtml(translate("actions.delete"))}
               </button>`
        }
        <button type="button" class="ai00x-wbw__btn" data-action="apply" data-id="${escapeHtml(dir)}"${busy ? " disabled" : ""}>
          ${escapeHtml(
            applying
              ? translate("actions.applying")
              : isApplied
                ? translate("actions.reapply")
                : translate("actions.apply"),
          )}
        </button>
      </div>
    `;
    bodyEl.appendChild(detail);
    armPreview(detail.querySelector("[data-preview]"), dir, abort.signal);
  };

  const render = () => {
    if (disposed) return;
    renderHead();
    renderStatus();
    renderRailList();
    renderConversations();
    bodyEl.innerHTML = "";

    if (state.view === "loading") {
      renderSkeleton();
      return;
    }
    if (state.view === "error") {
      renderError();
      return;
    }
    if (state.newFormOpen) {
      renderNewForm();
      return;
    }
    if (!state.projects.length) {
      renderEmpty();
      return;
    }
    if (state.query.trim() && visibleProjects().length === 0) {
      renderSearchEmpty();
      return;
    }
    const selected = state.projects.find((p) => p.id === state.selectedId);
    if (selected) renderDetail(selected);
  };

  /**
   * 搜索输入专用重渲染：只更新项目栏与「无匹配」空态。
   * 不动已选项目详情，避免每个按键都重建 iframe 预览。
   */
  const renderForSearch = () => {
    if (disposed) return;
    renderHead();
    renderRailList();
    const noMatch = Boolean(state.query.trim()) && visibleProjects().length === 0;
    const showingEmpty = Boolean(bodyEl.querySelector("[data-search-empty]"));
    if (noMatch && !showingEmpty) {
      bodyEl.innerHTML = "";
      renderSearchEmpty();
    } else if (!noMatch && showingEmpty) {
      render();
    }
  };

  const load = async (options = {}) => {
    const token = ++loadToken;
    const initial = options.initial === true;
    if (initial) {
      state.view = "loading";
      render();
    }
    try {
      const list = await ctx.invoke("list_workspace_wallpaper_projects");
      if (disposed || token !== loadToken) return;
      const next = Array.isArray(list) ? list : [];
      const signature = signatureOf(next);
      const changed = signature !== lastSignature;
      state.projects = next;
      state.error = "";
      state.view = "ready";
      lastSignature = signature;
      // 选中项跟随列表：失效则回落到已应用项或第一项；
      // 只要与「已上报的选中项」不同就上报宿主绑定会话（覆盖恢复/新建/列表回落）
      if (!next.some((p) => p.id === state.selectedId)) {
        state.selectedId =
          state.appliedId && next.some((p) => p.id === state.appliedId)
            ? state.appliedId
            : (next[0]?.id ?? null);
      }
      if (state.conversationsProjectId && state.conversationsProjectId !== state.selectedId) {
        resetConversationsFor(state.selectedId);
      }
      if (state.selectedId && emittedSelection !== state.selectedId) {
        const sp = next.find((p) => p.id === state.selectedId);
        if (sp) {
          emittedSelection = state.selectedId;
          emitActive(sp.id, projectLabel(sp));
          void persistSelected(sp.id);
        }
      }
      if (changed || initial) render();
      if (initial) void ensureDefaultProjects(next);
    } catch (error) {
      if (disposed || token !== loadToken) return;
      const reason = describeError(error);
      state.error = reason;
      if (initial || !state.projects.length) {
        state.view = "error";
        setStatus(null);
      } else {
        setStatus("status.refreshFailed", { reason }, "error");
      }
      render();
    }
  };

  const persistApplied = async (dir) => {
    try {
      if (dir) await ctx.storage.set(APPLIED_KEY, dir);
      else await ctx.storage.remove(APPLIED_KEY);
      return true;
    } catch (error) {
      if (!disposed) {
        setStatus("status.settingsSaveFailed", { reason: describeError(error) }, "error");
      }
      return false;
    }
  };

  /** 记忆当前选中项（重启恢复；失败不阻断，下次选择会再写）。 */
  const persistSelected = async (id) => {
    try {
      if (id) await ctx.storage.set(SELECTED_KEY, id);
      else await ctx.storage.remove(SELECTED_KEY);
    } catch {
      // 选中项记忆失败不影响使用
    }
  };

  /** 选中工程（列表点击 / 新建对话都走这里）：换书即换对话集合。 */
  const selectProject = (id) => {
    const project = state.projects.find((p) => p.id === id);
    if (!project) return;
    state.selectedId = id;
    state.newFormOpen = false;
    state.confirmDeleteId = null;
    setStatus(null);
    if (state.conversationsProjectId !== id) resetConversationsFor(id);
    render();
    void persistSelected(id);
    emittedSelection = id;
    emitActive(id, projectLabel(project));
  };

  /** 内置默认动态背景：首次使用工作台时各建一份（已存在则跳过），并选中与当前风格包对应的那份。 */
  const ensureDefaultProjects = async (projects) => {
    if (seedingChecked) return;
    seedingChecked = true;
    try {
      if (await ctx.storage.get(DEFAULT_SEEDED_KEY)) return;
      const missing = DEFAULT_PROJECTS.filter(
        (d) => !projects.some((p) => projectLabel(p).trim() === d.name),
      );
      const created = {};
      for (const def of missing) {
        const result = await ctx.invoke("create_workspace_wallpaper_project", {
          request: { name: def.name, dirName: "", template: def.template },
        });
        if (result?.project?.id) created[def.name] = result.project.id;
      }
      await ctx.storage.set(DEFAULT_SEEDED_KEY, true);
      if (!missing.length) return;
      if (disposed) return;
      // 当前风格包决定默认选中哪一份（漫画风 → 漫，其余 → 灵）
      const style = document.documentElement.getAttribute("data-style") || "xindongfang";
      const preferred = DEFAULT_PROJECTS.find((d) => d.style === style) ?? DEFAULT_PROJECTS[0];
      const preferredId =
        created[preferred.name] ??
        projects.find((p) => projectLabel(p).trim() === preferred.name)?.id;
      setStatus(
        "status.defaultSeeded",
        { name: missing.map((d) => d.name).join("、") },
        "info",
      );
      lastSignature = null;
      if (preferredId) state.selectedId = preferredId;
      await load();
    } catch {
      // 内置默认工程创建失败不影响工作台正常使用
    }
  };

  const createProject = async () => {
    if (state.creating) return;
    const name = state.draftName.trim();
    if (!name) {
      setStatus("status.nameRequired", null, "error");
      renderStatus();
      root.querySelector("[data-name]")?.focus();
      return;
    }
    // 同名工程直接拦下（大小写不敏感），避免出现两个无法区分的条目
    const clash = state.projects.some(
      (p) => projectLabel(p).trim().toLowerCase() === name.toLowerCase(),
    );
    if (clash) {
      setStatus("status.nameDuplicated", { name }, "error");
      renderStatus();
      root.querySelector("[data-name]")?.focus();
      return;
    }
    state.creating = true;
    setStatus("status.creating", { name }, "info");
    render();
    try {
      const created = await ctx.invoke("create_workspace_wallpaper_project", {
        request: { name, dirName: "" },
      });
      if (disposed) return;
      state.creating = false;
      state.newFormOpen = false;
      state.draftName = "";
      setStatus("status.created", { name }, "info");
      lastSignature = null;
      // 新工程直接成为选中项（load 里选中变化会统一 emitActive）
      state.selectedId = created?.project?.id ?? state.selectedId;
      await load();
    } catch (error) {
      if (disposed) return;
      state.creating = false;
      setStatus("status.createFailed", { reason: describeError(error) }, "error");
      render();
    }
  };

  const applyProject = async (id) => {
    const project = state.projects.find((p) => p.id === id);
    if (!project) return;
    if (!project.projectPath) {
      setStatus("status.noProjectPath", null, "error");
      renderStatus();
      return;
    }
    const name = projectLabel(project);
    state.applyingId = id;
    setStatus("status.applying", { name }, "info");
    render();
    try {
      await ctx.invoke("apply_wallpaper_to_desktop", {
        request: { projectPath: project.projectPath },
      });
      if (disposed) return;
      state.applyingId = null;
      state.appliedId = id;
      state.selectedId = id;
      setStatus("status.applied", { name }, "info");
      render();
      await persistApplied(id);
      void persistSelected(id);
      emittedSelection = id;
      emitActive(id, name);
      if (!disposed) renderStatus();
    } catch (error) {
      if (disposed) return;
      state.applyingId = null;
      setStatus("status.applyFailed", { reason: describeError(error) }, "error");
      render();
    }
  };

  const deleteProject = async (id) => {
    const project = state.projects.find((p) => p.id === id);
    if (!project || state.deletingId) return;
    const name = projectLabel(project);
    const wasApplied = state.appliedId === id;
    state.deletingId = id;
    state.confirmDeleteId = null;
    setStatus("status.deleting", { name }, "info");
    render();
    try {
      // 删除「已应用」工程前先恢复桌面默认背景：恢复失败就不删目录，
      // 避免桌面继续加载一个已被删除的页面（宿主命令与 apply 对称）。
      if (state.appliedId === id) {
        try {
          await ctx.invoke("clear_workspace_wallpaper_from_desktop");
        } catch (error) {
          if (disposed) return;
          state.deletingId = null;
          setStatus("status.clearDesktopFailed", { reason: describeError(error) }, "error");
          render();
          return;
        }
        state.appliedId = null;
      }
      await ctx.invoke("delete_workspace_wallpaper_project", {
        request: { dirName: id },
      });
      if (disposed) return;
      state.deletingId = null;
      let recordCleared = true;
      if (wasApplied) {
        recordCleared = await persistApplied(null);
      }
      if (disposed) return;
      if (recordCleared) setStatus("status.deleted", { name }, "info");
      // 通知宿主移除绑定并清理面板（宿主不删引擎历史）
      try {
        ctx.bus.emit("workbench:project-removed", { projectId: id });
      } catch {
        // 旧版宿主没有该事件——忽略
      }
      lastSignature = null;
      await load();
    } catch (error) {
      if (disposed) return;
      state.deletingId = null;
      setStatus("status.deleteFailed", { reason: describeError(error) }, "error");
      render();
    }
  };

  const schedulePoll = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (!state.autoRefresh || disposed) return;
    pollTimer = setInterval(() => {
      if (disposed || state.newFormOpen || document.hidden) return;
      if (state.creating || state.applyingId || state.deletingId) return;
      void load();
    }, POLL_INTERVAL_MS);
  };

  root.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target.closest("[data-action]") : null;
      if (!target) return;
      const action = target.dataset.action;
      const id = target.dataset.id ?? null;
      switch (action) {
        case "new":
          if (state.newFormOpen) return;
          state.newFormOpen = true;
          state.focusNewForm = true;
          state.confirmDeleteId = null;
          setStatus(null);
          render();
          break;
        case "cancel-create":
          state.newFormOpen = false;
          state.confirmDeleteId = null;
          render();
          break;
        case "create":
          void createProject();
          break;
        case "retry":
          setStatus(null);
          void load({ initial: true });
          break;
        case "apply":
          if (id) void applyProject(id);
          break;
        case "select":
          if (id) selectProject(id);
          break;
        case "new-chat":
          if (id) {
            if (state.selectedId !== id) selectProject(id);
            ctx.bus.emit("workbench:conversation-create", { projectId: id });
          }
          break;
        case "rail-delete":
          if (id) {
            const target = state.projects.find((p) => p.id === id);
            if (!target) break;
            if (isBuiltinName(projectLabel(target))) {
              setStatus("status.builtinLocked", null, "error");
              renderStatus();
              break;
            }
            if (state.confirmDeleteId !== id) {
              // 第一次点 ×：进入确认态（详情区同步显示确认文案），再点一次才删。
              state.confirmDeleteId = id;
              setStatus("status.deleteArmed", { name: projectLabel(target) }, "info");
              render();
              break;
            }
            void deleteProject(id);
          }
          break;
        case "switch-chat": {
          const sessionId = target.dataset.sessionId ?? null;
          if (sessionId && state.selectedId && sessionId !== state.activeSessionId) {
            state.activeSessionId = sessionId;
            renderConversations();
            ctx.bus.emit("workbench:conversation-switch", {
              projectId: state.selectedId,
              sessionId,
            });
          }
          break;
        }
        case "ask-delete":
          if (id) {
            const target = state.projects.find((p) => p.id === id);
            if (target && isBuiltinName(projectLabel(target))) {
              setStatus("status.builtinLocked", null, "error");
              renderStatus();
              break;
            }
            state.confirmDeleteId = id;
            render();
          }
          break;
        case "cancel-delete":
          state.confirmDeleteId = null;
          render();
          break;
        case "delete":
          if (id) {
            const target = state.projects.find((p) => p.id === id);
            if (target && isBuiltinName(projectLabel(target))) {
              state.confirmDeleteId = null;
              setStatus("status.builtinLocked", null, "error");
              render();
              break;
            }
            void deleteProject(id);
          }
          break;
        case "reload-preview":
          if (id) {
            const box = root.querySelector("[data-preview]");
            const reload = box ? previewReloads.get(box) : null;
            if (reload) reload();
          }
          break;
        case "clear-search":
          state.query = "";
          render();
          searchEl.focus();
          break;
        default:
          break;
      }
    },
    { signal },
  );

  root.addEventListener(
    "input",
    (event) => {
      if (!(event.target instanceof HTMLInputElement)) return;
      if (event.target.matches("[data-name]")) {
        state.draftName = event.target.value;
      } else if (event.target.matches("[data-search]")) {
        state.query = event.target.value;
        renderForSearch();
      }
    },
    { signal },
  );

  root.addEventListener(
    "keydown",
    (event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.matches('[data-action="select"]')
      ) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.target.click();
        }
        return;
      }
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-name]")) return;
      if (event.key === "Enter") {
        event.preventDefault();
        void createProject();
      } else if (event.key === "Escape") {
        state.newFormOpen = false;
        render();
      }
    },
    { signal },
  );

  // 宿主 i18n 异步初始化（I18nProvider 在首次渲染后的 effect 里才写入 lang），
  // 因此语言变化要跟着重渲染，不能只在 activate 时读一次。
  const langObserver = new MutationObserver(() => render());
  langObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    loadToken += 1;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    langObserver.disconnect();
    abort.abort();
    offProjectWritten();
    offConversations();
    offHostReady();
    root.remove();
    if (ownsStyle) document.getElementById(STYLE_ID)?.remove();
  };

  const start = async () => {
    try {
      const [savedApplied, savedSelected] = await Promise.all([
        ctx.storage.get(APPLIED_KEY),
        ctx.storage.get(SELECTED_KEY),
      ]);
      if (typeof savedApplied === "string") state.appliedId = savedApplied;
      // 上次选中优先；不存在时 load() 会回落到已应用项或第一项
      if (typeof savedSelected === "string") state.selectedId = savedSelected;
    } catch (error) {
      if (disposed) return;
      // 存储不可用不阻断主流程，但必须让用户看到（规范 1.5 禁止静默失败）
      setStatus("status.settingsSaveFailed", { reason: describeError(error) }, "error");
    }
    if (disposed) return;
    render();
    await load({ initial: true });
    if (disposed) return;
    schedulePoll();
  };

  render();
  void start();

  return dispose;
}

let activeDispose = null;

/**
 * @param {import("@ai00-x/shared").PluginContext} ctx
 */
export function activate(ctx) {
  const dispose = createInstance(ctx);
  activeDispose = dispose;
  return () => {
    if (activeDispose === dispose) activeDispose = null;
    dispose();
  };
}

/**
 * 宿主优先使用 activate 的返回值；此导出是备用清理入口（幂等）。
 */
export function deactivate() {
  const dispose = activeDispose;
  activeDispose = null;
  dispose?.();
}
