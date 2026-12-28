/**
 * Sticky Notes — plain-text desktop notes plugin (overlay:mount hook).
 *
 * v2.0.0: PURE TEXT notes. The todo mode and the focus (pomodoro) engine
 * moved to the dedicated `com.ai00x.todo` plugin — 便签定位为碎片捕获的
 * 轻量底座（future 碎片知识管理 evolves on this codebase, not a rewrite).
 * Legacy todo-mode notes are converted to plain text once on load (each
 * item becomes a line, checked items prefixed "✓ ").
 *
 * Kept from v1: multiple notes, drag / resize, 5-color paper palette
 * (sanctioned scene palette), click-to-front stacking, auto-save.
 *
 * Every interactive element is marked `.no-penetrate` and the layer re-
 * enables pointer-events (both gates required — plugin layer is
 * click-through otherwise).
 */

const PLUGIN_PREFIX = 'com.ai00x.sticky-notes';
const NOTES_KEY = 'notes';
const DATA_VERSION = 1;
const MIN_W = 200;
const MIN_H = 160;
const SAVE_DEBOUNCE_MS = 600;
const CREATE_EVENT = `${PLUGIN_PREFIX}:create`;

/** Scene palette (visual-spec exempt): functional paper colors only. */
const COLORS = {
  yellow: { bg: '#fdf6b2', fg: '#6b6420', bar: '#f0e58f' },
  green: { bg: '#d3f2b8', fg: '#3f5a26', bar: '#bfe69e' },
  blue: { bg: '#cfe7fa', fg: '#2a567f', bar: '#b3d8f4' },
  pink: { bg: '#fadce7', fg: '#7f4560', bar: '#f5c6d6' },
  purple: { bg: '#e6dcf7', fg: '#544282', bar: '#d6c8f0' },
};
const COLOR_ORDER = ['yellow', 'green', 'blue', 'pink', 'purple'];

const ICONS = {
  plus: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>',
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let ctxRef = null;
let root = null;
let styleEl = null;
/** @type {Array<any>} */
let notes = [];
/** @type {Map<string, HTMLElement>} */
let noteEls = new Map();
/** @type {string[]} note ids, front-most last */
let zStack = [];
let saveTimer = null;
let disposed = false;
let busOffCreate = null;

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

function colorCss() {
  return COLOR_ORDER.map((c) => {
    const v = COLORS[c];
    return `.sn-note--${c}{--sn-bg:${v.bg};--sn-fg:${v.fg};--sn-bar:${v.bar};}`;
  }).join('\n');
}

function injectStyle() {
  styleEl = document.createElement('style');
  styleEl.id = 'ai00x-sticky-notes-style';
  styleEl.textContent = `
${colorCss()}

.sn-note{
  position:fixed;
  display:flex;
  flex-direction:column;
  border-radius:10px;
  background:var(--sn-bg);
  color:var(--sn-fg);
  box-shadow:0 6px 18px rgba(0,0,0,.28);
  overflow:hidden;
  font-family:var(--font-family-sans, "Noto Sans SC","Microsoft YaHei",sans-serif);
  font-size:13px;
  user-select:none;
  pointer-events:auto;
}

/* --- note head: drag handle + low-interference actions --- */
.sn-head{
  display:flex;
  align-items:center;
  gap:4px;
  height:26px;
  padding:0 4px 0 10px;
  flex-shrink:0;
  background:var(--sn-bar);
  cursor:grab;
}
.sn-head:active{cursor:grabbing;}

.sn-actions{
  margin-left:auto;
  display:flex;
  align-items:center;
  gap:2px;
  opacity:0;
  transition:opacity .15s ease;
}
.sn-note:hover .sn-actions{opacity:1;}

.sn-btn{
  display:flex;
  align-items:center;
  justify-content:center;
  width:22px;
  height:22px;
  border:none;
  border-radius:6px;
  background:transparent;
  color:var(--sn-fg);
  cursor:pointer;
  padding:0;
}
.sn-btn:hover{background:rgba(0,0,0,.10);}
.sn-btn--dot{font-size:0;}
.sn-btn--dot::before{
  content:"";
  display:block;
  width:10px;
  height:10px;
  border-radius:50%;
  background:var(--sn-fg);
  opacity:.8;
}

/* --- color palette popover --- */
.sn-palette{
  position:absolute;
  top:30px;
  right:6px;
  display:none;
  gap:6px;
  padding:8px;
  border-radius:8px;
  background:#ffffff;
  box-shadow:0 4px 16px rgba(0,0,0,.30);
  z-index:10;
}
.sn-palette--open{display:flex;}
.sn-swatch{
  width:18px;
  height:18px;
  border-radius:50%;
  border:2px solid rgba(0,0,0,.12);
  cursor:pointer;
  padding:0;
}
.sn-swatch:hover{transform:scale(1.15);}

/* --- note body (plain text) --- */
.sn-body{
  flex:1;
  display:flex;
  flex-direction:column;
  overflow:hidden;
  min-height:0;
}
.sn-text{
  flex:1;
  padding:8px 10px;
  outline:none;
  overflow-y:auto;
  white-space:pre-wrap;
  word-break:break-word;
  line-height:1.5;
  cursor:text;
  user-select:text;
}
.sn-text:empty::before{
  content:attr(data-ph);
  opacity:.45;
}

/* --- note resize handle --- */
.sn-resize{
  position:absolute;
  right:0;
  bottom:0;
  width:16px;
  height:16px;
  cursor:nwse-resize;
  background:linear-gradient(135deg,transparent 50%,var(--sn-fg) 50%);
  opacity:.18;
}
.sn-resize:hover{opacity:.45;}
`;
  document.head.appendChild(styleEl);
}

// ---------------------------------------------------------------------------
// Notes data layer
// ---------------------------------------------------------------------------

function genId() {
  return 'n-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
}

function clampNum(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function validNotesData(data) {
  return (
    !!data &&
    typeof data === 'object' &&
    data.version === DATA_VERSION &&
    Array.isArray(data.notes) &&
    data.notes.every(
      (n) =>
        n && typeof n === 'object' && typeof n.id === 'string' &&
        typeof n.x === 'number' && typeof n.y === 'number' &&
        typeof n.w === 'number' && typeof n.h === 'number' &&
        typeof n.color === 'string',
    )
  );
}

function sanitizeNotes(data) {
  return {
    version: DATA_VERSION,
    notes: data.notes.map((n) => ({
      id: n.id,
      text: typeof n.text === 'string' ? n.text : '',
      x: clampNum(n.x, 0, 100000),
      y: clampNum(n.y, 0, 100000),
      w: Math.max(MIN_W, n.w | 0),
      h: Math.max(MIN_H, n.h | 0),
      color: COLORS[n.color] ? n.color : 'yellow',
    })),
  };
}

/**
 * One-time v1→v2 conversion: legacy todo-mode notes become plain text
 * (each item a line, checked prefixed "✓ "). User chose NOT to migrate
 * them into the todo plugin — content stays readable here, nothing lost.
 */
function convertLegacyTodoNote(n) {
  if (n.mode !== 'todo' || !Array.isArray(n.items)) return n;
  const text = n.items.map((it) => (it && it.d ? '✓ ' : '') + (it && it.t ? it.t : '')).join('\n');
  return { ...n, mode: 'text', text };
}

async function loadNotes() {
  let raw = null;
  try {
    raw = await ctxRef.storage.get(NOTES_KEY);
  } catch (e) {
    console.error('[sticky-notes] load failed:', e);
  }
  if (disposed) return;

  let converted = false;
  if (validNotesData(raw)) {
    raw.notes = raw.notes.map((n) => {
      const c = convertLegacyTodoNote(n);
      if (c !== n) converted = true;
      return c;
    });
    notes = sanitizeNotes(raw).notes;
  } else {
    notes = [];
  }
  for (const note of notes) {
    renderNote(note);
  }
  if (notes.length === 0) {
    createNote({ x: 120, y: 90 }, { save: false });
  }
  applyZOrder();
  saveNotesNow();
}

function scheduleSaveNotes() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNotesNow, SAVE_DEBOUNCE_MS);
}

function saveNotesNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const payload = { version: DATA_VERSION, notes };
  ctxRef.storage.set(NOTES_KEY, payload).catch((e) => {
    console.error('[sticky-notes] save failed:', e);
  });
}

// ---------------------------------------------------------------------------
// Note CRUD
// ---------------------------------------------------------------------------

function cascadePosition() {
  const count = notes.length;
  const offset = (count * 28) % 260;
  const maxX = Math.max(40, window.innerWidth - 300);
  const maxY = Math.max(40, window.innerHeight - 240);
  return {
    x: Math.min(120 + offset, maxX),
    y: Math.min(90 + offset, maxY),
  };
}

function createNote(pos, opts) {
  const p = pos || cascadePosition();
  const note = {
    id: genId(),
    text: '',
    x: Math.round(p.x),
    y: Math.round(p.y),
    w: 240,
    h: 200,
    color: COLOR_ORDER[notes.length % COLOR_ORDER.length],
  };
  notes.push(note);
  renderNote(note);
  bringToFront(note.id);
  const textEl = noteEls.get(note.id)?.querySelector('.sn-text');
  if (textEl) textEl.focus();
  if (!opts || opts.save !== false) saveNotesNow();
  return note;
}

function deleteNote(id) {
  notes = notes.filter((n) => n.id !== id);
  const eln = noteEls.get(id);
  if (eln) eln.remove();
  noteEls.delete(id);
  zStack = zStack.filter((z) => z !== id);
  saveNotesNow();
}

// ---------------------------------------------------------------------------
// Note rendering
// ---------------------------------------------------------------------------

function applyGeometry(eln, note) {
  eln.style.left = note.x + 'px';
  eln.style.top = note.y + 'px';
  eln.style.width = note.w + 'px';
  eln.style.height = note.h + 'px';
}

function applyZOrder() {
  zStack.forEach((id, i) => {
    const eln = noteEls.get(id);
    if (eln) eln.style.zIndex = String(50001 + i);
  });
}

function bringToFront(id) {
  zStack = zStack.filter((z) => z !== id);
  zStack.push(id);
  applyZOrder();
}

function renderNote(note) {
  // Idempotency guard: a duplicate render for the same id replaces the old
  // element instead of leaving an unmanaged ghost copy.
  const prevEl = noteEls.get(note.id);
  if (prevEl) {
    prevEl.remove();
    zStack = zStack.filter((z) => z !== note.id);
  }
  const eln = document.createElement('div');
  eln.className = `sn-note no-penetrate sn-note--${note.color}`;
  eln.dataset.noteId = note.id;
  applyGeometry(eln, note);

  const head = document.createElement('div');
  head.className = 'sn-head';

  const actions = document.createElement('div');
  actions.className = 'sn-actions';

  const colorBtn = document.createElement('button');
  colorBtn.className = 'sn-btn sn-btn--dot';
  colorBtn.title = '颜色';
  colorBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    palette.classList.toggle('sn-palette--open');
  });

  const addBtn = document.createElement('button');
  addBtn.className = 'sn-btn';
  addBtn.title = '新建便签';
  addBtn.innerHTML = ICONS.plus;
  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const fresh = createNote();
    bringToFront(fresh.id);
    saveNotesNow();
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'sn-btn';
  delBtn.title = '删除便签';
  delBtn.innerHTML = ICONS.close;
  delBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteNote(note.id);
  });

  actions.append(colorBtn, addBtn, delBtn);
  head.append(actions);

  const palette = document.createElement('div');
  palette.className = 'sn-palette';
  for (const c of COLOR_ORDER) {
    const sw = document.createElement('button');
    sw.className = 'sn-swatch';
    sw.style.background = COLORS[c].bg;
    sw.title = c;
    sw.addEventListener('click', (e) => {
      e.stopPropagation();
      note.color = c;
      eln.className = `sn-note no-penetrate sn-note--${c}`;
      palette.classList.remove('sn-palette--open');
      saveNotesNow();
    });
    palette.appendChild(sw);
  }

  const body = document.createElement('div');
  body.className = 'sn-body';
  const text = document.createElement('div');
  text.className = 'sn-text';
  text.contentEditable = 'true';
  text.dataset.ph = '记点什么…';
  text.innerText = note.text || '';
  text.addEventListener('input', () => {
    note.text = text.innerText;
    scheduleSaveNotes();
  });
  body.appendChild(text);

  eln.append(head, palette, body);

  eln.addEventListener('pointerdown', () => bringToFront(note.id));
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.sn-btn, .sn-palette')) return;
    startDrag(e, note, eln);
  });

  const resize = document.createElement('div');
  resize.className = 'sn-resize';
  resize.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    startResize(e, note, eln);
  });
  eln.appendChild(resize);

  noteEls.set(note.id, eln);
  root.appendChild(eln);
  return eln;
}

// ---------------------------------------------------------------------------
// Drag / resize
// ---------------------------------------------------------------------------

function startDrag(e, note, eln) {
  e.preventDefault();
  const startX = e.clientX;
  const startY = e.clientY;
  const origX = note.x;
  const origY = note.y;
  eln.setPointerCapture(e.pointerId);

  const onMove = (ev) => {
    note.x = clampNum(origX + (ev.clientX - startX), 0, Math.max(0, window.innerWidth - 60));
    note.y = clampNum(origY + (ev.clientY - startY), 0, Math.max(0, window.innerHeight - 40));
    applyGeometry(eln, note);
  };
  const onUp = () => {
    eln.removeEventListener('pointermove', onMove);
    eln.removeEventListener('pointerup', onUp);
    eln.removeEventListener('pointercancel', onUp);
    saveNotesNow();
  };
  eln.addEventListener('pointermove', onMove);
  eln.addEventListener('pointerup', onUp);
  eln.addEventListener('pointercancel', onUp);
}

function startResize(e, note, eln) {
  e.preventDefault();
  const startX = e.clientX;
  const startY = e.clientY;
  const origW = note.w;
  const origH = note.h;
  eln.setPointerCapture(e.pointerId);

  const onMove = (ev) => {
    note.w = clampNum(origW + (ev.clientX - startX), MIN_W, window.innerWidth);
    note.h = clampNum(origH + (ev.clientY - startY), MIN_H, window.innerHeight);
    applyGeometry(eln, note);
  };
  const onUp = () => {
    eln.removeEventListener('pointermove', onMove);
    eln.removeEventListener('pointerup', onUp);
    eln.removeEventListener('pointercancel', onUp);
    saveNotesNow();
  };
  eln.addEventListener('pointermove', onMove);
  eln.addEventListener('pointerup', onUp);
  eln.addEventListener('pointercancel', onUp);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export function activate(ctx) {
  ctxRef = ctx;
  disposed = false;
  notes = [];
  noteEls = new Map();
  zStack = [];

  injectStyle();
  root = document.createElement('div');
  root.className = 'sn-root';
  ctx.mount(root);

  // Island entry (island.mjs): create a fresh plain-text note.
  busOffCreate = ctx.bus.on(CREATE_EVENT, () => {
    if (disposed) return;
    const note = createNote();
    bringToFront(note.id);
    saveNotesNow();
  });

  loadNotes();

  return function cleanup() {
    disposed = true;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (busOffCreate) busOffCreate();
    if (root) root.remove();
    if (styleEl) styleEl.remove();
    noteEls.clear();
    zStack = [];
    root = null;
    styleEl = null;
    busOffCreate = null;
    ctxRef = null;
  };
}
