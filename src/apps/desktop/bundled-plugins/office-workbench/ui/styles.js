/**
 * 办公文档工作台样式（全部走宿主 design-system token，随皮肤换色）。
 * 结构契约不变：根 `.ai00-x-wb-layout` = 左栏 `.ai00-x-wb-layout__rail` +
 * 中央面板 `.ai00-x-wb-layout__main`，右侧对话区由宿主拼接。
 */
export const styles = `
.ai00x-office { height:100%; min-height:0; }
.ai00x-office .ai00-x-wb-layout__rail {
  flex: 0 0 clamp(232px, 22vw, 320px);
  min-height: 0;
  background-color: var(--color-bg-secondary);
  border-right: var(--style-stroke-width, 1px) solid var(--border-base);
}
.ai00x-office .ai00-x-wb-layout__main {
  padding: 0;
  overflow: hidden;
  background-color: var(--color-bg-base);
  color: var(--color-text-primary);
}
.office-main {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

/* ---------- 左栏：文档与对话 ---------- */
.office-rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.office-rail__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-2);
  flex-shrink: 0;
  padding: var(--spacing-3) var(--spacing-3) var(--spacing-2);
}
.office-rail__heading {
  display: flex;
  align-items: baseline;
  gap: var(--spacing-2);
  flex: 1;
  min-width: 0;
}
.office-rail__title {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}
.office-rail__count,
.office-conv__count {
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
.office-rail__more {
  position: relative;
  display: flex;
  align-items: center;
}
.office-rail__more .office-icon-btn {
  width: var(--spacing-6);
  height: var(--spacing-6);
}
.office-rail__more .office-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.office-menu {
  position: absolute;
  inset-block-start: calc(100% + var(--spacing-1));
  inset-inline-end: 0;
  z-index: var(--z-dropdown);
  display: flex;
  flex-direction: column;
  gap: var(--spacing-1);
  min-inline-size: calc(var(--spacing-16) * 2.5);
  padding: var(--spacing-1);
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-modal);
  box-shadow: var(--shadow-lg);
}
.office-menu[hidden] { display: none; }
.office-menu__item {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  width: 100%;
  padding: var(--spacing-2);
  border: 0;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-sm);
  text-align: left;
  cursor: pointer;
}
.office-menu__item svg {
  width: var(--font-size-base);
  height: var(--font-size-base);
  color: var(--color-text-muted);
}
.office-menu__item:hover {
  background-color: var(--element-bg-subtle);
}
.office-menu__item:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: -2px;
}
.office-menu__item:disabled {
  opacity: 0.45;
  background-color: transparent;
  cursor: default;
}
.office-rail__docs {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  gap: var(--spacing-1);
  max-height: 52%;
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--spacing-2) var(--spacing-2);
}
.office-rail__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing-2);
  padding: var(--spacing-5) var(--spacing-3);
  text-align: center;
}
.office-rail__empty-icon {
  display: inline-flex;
  color: var(--color-text-muted);
}
.office-rail__empty-icon svg {
  width: var(--font-size-2xl);
  height: var(--font-size-2xl);
}
.office-rail__empty-text {
  margin: 0;
  font-size: var(--font-size-xs);
  line-height: 1.7;
  color: var(--color-text-muted);
}
.office-doc {
  display: flex;
  align-items: center;
  gap: var(--spacing-1);
  width: 100%;
  padding: var(--spacing-1) var(--spacing-1) var(--spacing-1) var(--spacing-2);
  border: var(--style-stroke-width, 1px) solid transparent;
  border-radius: var(--radius-base);
  background-color: transparent;
  transition:
    background-color var(--motion-fast) var(--easing-standard),
    border-color var(--motion-fast) var(--easing-standard);
}
.office-doc:hover {
  background-color: var(--element-bg-subtle);
}
.office-doc.is-active {
  background-color: var(--element-bg-base);
  border-color: var(--color-accent);
}
.office-doc__open {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--spacing-2);
  min-width: 0;
  padding: var(--spacing-1) 0;
  border: 0;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  text-align: left;
  cursor: pointer;
}
.office-doc__open:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}
.office-doc__delete {
  flex: 0 0 auto;
  opacity: 0.55;
}
.office-doc:hover .office-doc__delete,
.office-doc.is-active .office-doc__delete {
  opacity: 0.9;
}
.ai00x-office .office-doc .office-doc__delete:hover {
  background-color: var(--color-error-bg);
  color: var(--color-error);
  opacity: 1;
}
.office-doc__icon {
  display: inline-flex;
  flex: 0 0 var(--spacing-8);
  align-items: center;
  justify-content: center;
  width: var(--spacing-8);
  height: var(--spacing-8);
  border-radius: var(--radius-base);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-secondary);
}
.office-doc.is-active .office-doc__icon {
  background-color: var(--color-accent-100);
  color: var(--color-accent);
}
.office-doc__icon svg {
  width: var(--font-size-base);
  height: var(--font-size-base);
}
.office-doc__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--spacing-1);
  min-width: 0;
}
.office-doc__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
}
.office-doc__meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
.office-conv {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  border-top: var(--style-stroke-width, 1px) solid var(--border-subtle);
}
.office-conv__head {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  flex-shrink: 0;
  padding: var(--spacing-2) var(--spacing-3) var(--spacing-1);
}
.office-conv__title {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  letter-spacing: 0.04em;
  color: var(--color-text-muted);
}
.office-conv__list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--spacing-1);
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--spacing-2) var(--spacing-2);
}
.office-conv__item {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  width: 100%;
  padding: var(--spacing-2);
  border: var(--style-stroke-width, 1px) solid transparent;
  border-radius: var(--radius-base);
  background-color: transparent;
  color: var(--color-text-secondary);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-sm);
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--easing-standard),
    color var(--motion-fast) var(--easing-standard);
}
.office-conv__item:hover {
  background-color: var(--element-bg-subtle);
  color: var(--color-text-primary);
}
.office-conv__item.is-active {
  background-color: var(--element-bg-base);
  border-color: var(--color-accent);
  color: var(--color-text-primary);
}
.office-conv__item:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}
.office-conv__empty {
  margin: 0;
  padding: var(--spacing-1) var(--spacing-2) var(--spacing-3);
  font-size: var(--font-size-xs);
  line-height: 1.6;
  color: var(--color-text-muted);
}

/* ---------- 通用按钮 ---------- */
.ai00x-office .office-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-1);
  min-height: var(--spacing-8);
  padding: 0 var(--spacing-3);
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-base);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-xs);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--easing-standard),
    border-color var(--motion-fast) var(--easing-standard),
    color var(--motion-fast) var(--easing-standard);
}
.ai00x-office .office-btn svg {
  flex-shrink: 0;
  width: var(--font-size-sm);
  height: var(--font-size-sm);
}
.ai00x-office .office-btn:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}
.ai00x-office .office-btn:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}
.ai00x-office .office-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.ai00x-office .office-btn--primary {
  border-color: var(--color-accent);
  background-color: var(--color-accent);
  color: var(--color-accent-foreground);
}
.ai00x-office .office-btn--primary:hover {
  border-color: var(--color-accent-600);
  background-color: var(--color-accent-600);
  color: var(--color-accent-foreground);
}
.ai00x-office .office-btn--ghost {
  border-color: transparent;
  background-color: transparent;
  color: var(--color-text-secondary);
}
.ai00x-office .office-btn--ghost:hover {
  border-color: var(--border-base);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-primary);
}
.ai00x-office .office-btn--danger {
  border-color: transparent;
  background-color: transparent;
  color: var(--color-error);
}
.ai00x-office .office-btn--danger:hover {
  border-color: var(--color-error-border);
  background-color: var(--color-error-bg);
  color: var(--color-error);
}
.ai00x-office .office-btn--sm {
  min-height: calc(var(--spacing-6) + var(--spacing-1));
  padding: 0 var(--spacing-2);
}
.ai00x-office .office-icon-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: calc(var(--spacing-6) + var(--spacing-1));
  height: calc(var(--spacing-6) + var(--spacing-1));
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--easing-standard),
    color var(--motion-fast) var(--easing-standard);
}
.ai00x-office .office-icon-btn svg {
  width: var(--font-size-base);
  height: var(--font-size-base);
}
.ai00x-office .office-icon-btn:hover {
  background-color: var(--element-bg-subtle);
  color: var(--color-accent);
}
.ai00x-office .office-icon-btn:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}

/* ---------- 主区：状态与文档头 ---------- */
.office-status {
  flex-shrink: 0;
  margin: var(--spacing-3) var(--spacing-6) 0;
  padding: var(--spacing-2) var(--spacing-3);
  border-radius: var(--radius-base);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  line-height: 1.6;
}
.office-status:empty { display: none; }
.office-status[data-tone='error'] {
  background-color: var(--color-error-bg);
  color: var(--color-error);
}
.office-status[data-tone='warning'] {
  background-color: var(--color-warning-bg);
  color: var(--color-warning);
}
.office-content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.office-doc-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing-1);
  min-height: calc(var(--spacing-4) + var(--spacing-1));
  padding: 0 var(--spacing-2);
  border-radius: var(--radius-full);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  white-space: nowrap;
}
.office-doc-badge svg {
  width: var(--font-size-xs);
  height: var(--font-size-xs);
}
.office-save-state {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing-1);
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.office-rail__save {
  margin-inline-start: auto;
}
.office-save-state:not([data-state]) { display: none; }
.office-save-state::before {
  content: '';
  width: var(--spacing-1);
  height: var(--spacing-1);
  border-radius: var(--radius-full);
  background-color: currentColor;
}
.office-save-state[data-state='saved'] { color: var(--color-success); }
.office-save-state[data-state='saving'] { color: var(--color-warning); }
.office-save-state[data-state='error'] { color: var(--color-error); }

/* ---------- 编辑器容器（占满中央区） ---------- */
.office-editor-frame {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background-color: var(--color-bg-card);
}
.office-editor {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: auto;
  background-color: var(--color-bg-card);
}
/* 移除本工作台不适用或点了无反馈的内置控件：
   智能体提议（无宿主提议通道）、文件/帮助菜单（打开外部文件、反馈问题与工作台流程冲突）。 */
.office-editor button[aria-label^='智能体提议'],
.office-editor button[aria-label^='Agent proposals'],
.office-editor [data-testid='pptx-proposals-button'],
.office-editor [data-testid='xlsx-proposals-button'],
.office-editor [data-testid='pptx-save'],
.office-editor [data-testid='xlsx-save'],
.office-editor [data-testid='pptx-export-png'],
.office-editor [data-testid='xlsx-export-png'],
.office-editor button[aria-label='保存'],
.office-editor button[aria-label='Save'],
.office-editor button[aria-label='导出 PNG'],
.office-editor button[aria-label='Export PNG'],
.office-editor button[aria-label='文件'],
.office-editor button[aria-label='File'],
.office-editor button[aria-label='帮助'],
.office-editor button[aria-label='Help'] {
  display: none !important;
}
.office-editor-loading {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-2);
  background-color: var(--color-bg-card);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}
.office-editor-loading__bar {
  width: calc(var(--spacing-16) + var(--spacing-8));
  height: var(--spacing-1);
  border-radius: var(--radius-full);
  background-color: var(--element-bg-medium);
  animation: office-skeleton 1.4s var(--easing-standard) infinite;
}
.office-editor-loading__name {
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
}
@keyframes office-skeleton {
  0%, 100% { opacity: 0.35; transform: scaleX(0.82); }
  50% { opacity: 1; transform: scaleX(1); }
}

/* ---------- 空工作区：从模板开始 ---------- */
.office-landing {
  display: flex;
  flex: 1;
  flex-direction: column;
  justify-content: safe center;
  gap: var(--spacing-8);
  min-height: 0;
  overflow-y: auto;
  padding: var(--spacing-8);
}
.office-landing__hero {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-2);
  max-width: 52ch;
}
.office-landing__kicker {
  margin: 0;
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-text-muted);
}
.office-landing__title {
  margin: 0;
  font-family: var(--font-family-display);
  font-size: var(--font-size-5xl);
  font-weight: var(--font-weight-semibold);
  line-height: 1.15;
  color: var(--color-text-primary);
}
.office-landing__lead {
  margin: 0;
  font-size: var(--font-size-base);
  line-height: 1.8;
  color: var(--color-text-secondary);
}
.office-landing__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--spacing-3);
  max-width: 920px;
}
.office-template {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--spacing-2);
  min-height: 100%;
  padding: var(--spacing-4);
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-lg);
  background-color: var(--color-bg-card);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  text-align: left;
  cursor: pointer;
  transition:
    transform var(--motion-fast) var(--easing-standard),
    border-color var(--motion-fast) var(--easing-standard),
    background-color var(--motion-fast) var(--easing-standard);
}
.office-template:hover {
  transform: translateY(calc(var(--spacing-1) / -2));
  border-color: var(--color-accent);
}
.office-template:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 2px;
}
.office-template__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--spacing-10);
  height: var(--spacing-10);
  border-radius: var(--radius-lg);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-secondary);
  transition: color var(--motion-fast) var(--easing-standard);
}
.office-template:hover .office-template__icon { color: var(--color-accent); }
.office-template__icon svg {
  width: var(--font-size-xl);
  height: var(--font-size-xl);
}
.office-template__name {
  font-size: var(--font-size-base);
  font-weight: var(--font-weight-medium);
}
.office-template__hint {
  font-size: var(--font-size-xs);
  line-height: 1.6;
  color: var(--color-text-muted);
}
.office-template__cta {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing-1);
  margin-top: var(--spacing-2);
  font-size: var(--font-size-xs);
  color: var(--color-accent);
}
.office-template__cta svg {
  width: var(--font-size-xs);
  height: var(--font-size-xs);
}

/* ---------- 旧版作品 ---------- */
.office-legacy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--spacing-5);
  min-height: 0;
  overflow-y: auto;
  padding: var(--spacing-8);
}
.office-legacy__head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--spacing-2);
  max-width: 64ch;
}
.office-legacy__title {
  margin: 0;
  font-family: var(--font-family-display);
  font-size: var(--font-size-4xl);
  font-weight: var(--font-weight-semibold);
  line-height: 1.2;
}
.office-legacy__lead {
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.8;
  color: var(--color-text-secondary);
}
.office-legacy__files {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-2);
  max-width: 920px;
}
.office-legacy__files-title {
  margin: 0;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
}
.office-legacy__files-empty {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}
.office-file {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  width: 100%;
  padding: var(--spacing-2) var(--spacing-3);
  border: var(--style-stroke-width, 1px) solid var(--border-subtle);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-card);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--motion-fast) var(--easing-standard),
    background-color var(--motion-fast) var(--easing-standard);
}
.office-file:hover {
  border-color: var(--color-accent);
  background-color: var(--element-bg-subtle);
}
.office-file:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}
.office-file__icon {
  display: inline-flex;
  color: var(--color-text-muted);
}
.office-file__icon svg {
  width: var(--font-size-base);
  height: var(--font-size-base);
}
.office-file__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-sm);
}
.office-file__meta {
  flex-shrink: 0;
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}
.office-file__action {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing-1);
  flex-shrink: 0;
  font-size: var(--font-size-xs);
  color: var(--color-accent);
}
.office-file__action svg {
  width: var(--font-size-xs);
  height: var(--font-size-xs);
}

/* ---------- 弹窗 ---------- */
.ai00x-office .office-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  inline-size: min(560px, calc(100% - var(--spacing-8)));
  max-block-size: calc(100% - var(--spacing-8));
  padding: 0;
  overflow: hidden;
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-xl);
  background-color: var(--color-bg-modal);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-2xl);
}
.ai00x-office .office-dialog[open] {
  display: flex;
  flex-direction: column;
}
.ai00x-office .office-dialog::backdrop {
  background-color: color-mix(in oklab, var(--color-bg-base) 62%, transparent);
}
.office-dialog__head {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  flex-shrink: 0;
  padding: var(--spacing-4) var(--spacing-5);
  border-bottom: var(--style-stroke-width, 1px) solid var(--border-subtle);
}
.office-dialog__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: var(--font-size-xl);
  font-weight: var(--font-weight-semibold);
}
.office-dialog__body {
  min-height: 0;
  padding: var(--spacing-4) var(--spacing-5);
  overflow-y: auto;
}
.office-dialog__foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing-2);
  flex-shrink: 0;
  padding: var(--spacing-3) var(--spacing-5);
  border-top: var(--style-stroke-width, 1px) solid var(--border-subtle);
}
.office-dialog__message {
  margin: 0 0 var(--spacing-2);
  font-size: var(--font-size-sm);
  line-height: 1.7;
  color: var(--color-text-primary);
}
.office-dialog__error {
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.6;
  color: var(--color-error);
}
.office-dialog__error:empty { display: none; }
.office-form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-4);
}
.office-field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-1);
}
.office-field__label {
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
}
.office-field__hint {
  font-size: var(--font-size-xs);
  line-height: 1.6;
  color: var(--color-text-muted);
}
.office-field :is(input, textarea) {
  width: 100%;
  padding: var(--spacing-2) var(--spacing-3);
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-base);
  background-color: var(--color-bg-base);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-sm);
  line-height: 1.6;
}
.office-field :is(input, textarea):focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
  border-color: var(--color-accent);
}
.office-field textarea {
  min-height: calc(var(--spacing-8) * 2);
  resize: vertical;
}
.office-types {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-2);
  margin: 0;
  padding: 0;
  border: 0;
}
.office-types__legend {
  margin: 0 0 var(--spacing-1);
  padding: 0;
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
}
.office-type {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  padding: var(--spacing-2) var(--spacing-3);
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-base);
  background-color: transparent;
  cursor: pointer;
  transition:
    border-color var(--motion-fast) var(--easing-standard),
    background-color var(--motion-fast) var(--easing-standard);
}
.office-type:hover { border-color: var(--color-accent); }
.office-type.is-selected {
  border-color: var(--color-accent);
  background-color: var(--color-accent-100);
}
.office-type:focus-within {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}
.office-type input {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.office-type__icon {
  display: inline-flex;
  flex: 0 0 var(--spacing-8);
  align-items: center;
  justify-content: center;
  width: var(--spacing-8);
  height: var(--spacing-8);
  border-radius: var(--radius-base);
  background-color: var(--element-bg-subtle);
  color: var(--color-text-secondary);
}
.office-type.is-selected .office-type__icon {
  background-color: var(--color-bg-base);
  color: var(--color-accent);
}
.office-type__icon svg {
  width: var(--font-size-base);
  height: var(--font-size-base);
}
.office-type__text {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-1);
  min-width: 0;
}
.office-type__name {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
}
.office-type__hint {
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

/* ---------- 宿主预览浮层（WorkbenchScene 渲染，样式随插件注入） ---------- */
.office-host-preview[open] {
  position: absolute;
  inset: var(--spacing-2);
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  width: auto;
  height: auto;
  overflow: hidden;
  border: var(--style-stroke-width, 1px) solid var(--border-base);
  border-radius: var(--radius-lg);
  background-color: var(--color-bg-modal);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-2xl);
  z-index: var(--z-modal);
}
.office-host-preview__head {
  display: flex;
  align-items: center;
  gap: var(--spacing-2);
  flex-shrink: 0;
  padding: var(--spacing-2) var(--spacing-2) var(--spacing-2) var(--spacing-4);
  border-bottom: var(--style-stroke-width, 1px) solid var(--border-subtle);
}
.office-host-preview__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
}
.office-host-preview__close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: calc(var(--spacing-6) + var(--spacing-1));
  height: calc(var(--spacing-6) + var(--spacing-1));
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--easing-standard),
    color var(--motion-fast) var(--easing-standard);
}
.office-host-preview__close:hover {
  background-color: var(--element-bg-subtle);
  color: var(--color-text-primary);
}
.office-host-preview__close:focus-visible {
  outline: 2px solid var(--style-focus-ring, var(--color-accent));
  outline-offset: 1px;
}
.office-host-preview__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.office-host-preview__loading {
  margin: 0;
  padding: var(--spacing-6);
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}
.office-host-preview .td-dlv-preview__office {
  height: 100%;
  min-height: 0;
}

/* ---------- 窄窗口 ---------- */
@media (max-width: 900px) {
  .office-landing { padding: var(--spacing-5); }
  .office-legacy { padding: var(--spacing-5); }
  .office-status { margin-inline: var(--spacing-4); }
}
@media (prefers-reduced-motion: reduce) {
  .office-editor-loading__bar { animation: none; }
  .office-template:hover { transform: none; }
}
`;
