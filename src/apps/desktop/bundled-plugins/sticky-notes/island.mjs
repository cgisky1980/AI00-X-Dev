/**
 * Sticky Notes — DynamicIsland entry (overlay:island hook).
 *
 * A single compact sticky-note button — click creates a new note (bus event
 * handled by overlay.mjs). The focus countdown lives exclusively on the
 * focus pill + the todo-row chip; the island stays minimal (user decision
 * 2026-08-24: 灵动岛只要能新建便签).
 *
 * Visual spec (新东方极简): tokens only — the island slot pins its own dark
 * ink text/bg tokens locally; hover uses the in-island idiom
 * color-mix(text-primary 10%).
 */

const PLUGIN_PREFIX = 'com.ai00x.sticky-notes';
const CREATE_EVENT = `${PLUGIN_PREFIX}:create`;

const ICONS = {
  note: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 2.5A1.5 1.5 0 0 1 4.5 1h7A1.5 1.5 0 0 1 13 2.5v8.2c0 .4-.16.78-.44 1.06l-2.8 2.8a1.5 1.5 0 0 1-1.06.44H4.5A1.5 1.5 0 0 1 3 13.5z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M13 10.5h-2.5a1 1 0 0 0-1 1V14" fill="none" stroke="currentColor" stroke-width="1.3"/><line x1="5.5" y1="5" x2="10.5" y2="5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><line x1="5.5" y1="7.5" x2="10.5" y2="7.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
};

const STYLE = `
.sn-island{
  display:flex;
  align-items:center;
  gap:var(--size-gap-1-5, 6px);
  height:100%;
  font-size:var(--font-size-xs, 12px);
  color:var(--color-text-secondary);
  cursor:pointer;
  user-select:none;
  -webkit-user-select:none;
}
.sn-island:active{opacity:.8;}

.sn-island__btn{
  display:flex;
  align-items:center;
  justify-content:center;
  width:18px;
  height:18px;
  border:none;
  border-radius:var(--radius-sm, 6px);
  background:transparent;
  color:var(--color-text-secondary);
  cursor:pointer;
  padding:0;
}
.sn-island__btn:hover{
  background:color-mix(in oklch, var(--color-text-primary) 10%, transparent);
  color:var(--color-text-primary);
}
`;

export function activate(ctx) {
  const styleEl = document.createElement('style');
  styleEl.textContent = STYLE;
  document.head.appendChild(styleEl);

  const root = document.createElement('div');
  root.className = 'sn-island';
  ctx.mount(root);

  // Idle entry: new note button.
  const noteBtn = document.createElement('button');
  noteBtn.className = 'sn-island__btn';
  noteBtn.title = '新建便签';
  noteBtn.innerHTML = ICONS.note;
  noteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ctx.bus.emit(CREATE_EVENT);
  });

  root.append(noteBtn);

  return function cleanup() {
    root.remove();
    styleEl.remove();
  };
}
