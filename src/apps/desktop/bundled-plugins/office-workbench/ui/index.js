import { styles } from './styles.js';
import { blank } from './document.js';
import { store } from './store.js';

const META = '.ai00-workbench.json';
const formats = ['docx', 'xlsx', 'pptx'];
const formatNames = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' };
const join = (base, name) => base.replace(/[\\/]+$/, '') + '/' + name;

/** 线性图标（继承 currentColor，不引入图片资产）。 */
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 12h6M10 16h6"/>',
  table: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16M16 4v16"/>',
  slides: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
  archive: '<path d="M4 8h16v12H4z"/><path d="M3 4h18v4H3z"/><path d="M10 12h4"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
  download: '<path d="M12 4v10m0 0 4-4m-4 4-4-4"/><path d="M5 19h14"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  arrow: '<path d="M5 12h14m0 0-5-5m5 5-5 5"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.6"/>',
  pencil: '<path d="M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="m13.5 6.5 4 4"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 14v5H5V6h5"/>',
};
const formatIcons = { docx: 'file', xlsx: 'table', pptx: 'slides' };

function createIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.innerHTML = ICONS[name] ?? ICONS.file;
  return svg;
}

export function activate(ctx) {
  const en = document.documentElement.lang.toLowerCase().startsWith('en');
  const t = (zh, english) => en ? english : zh;
  const life = new AbortController();
  const root = document.createElement('div');
  const style = document.createElement('style');
  style.textContent = styles;
  root.className = 'ai00-x-wb-layout ai00x-office';

  function add(parent, tag, className = '', text = '') {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function button(parent, label, action, className = 'office-btn') {
    const el = add(parent, 'button', className, label);
    el.type = 'button';
    el.addEventListener('click', action, { signal: life.signal });
    return el;
  }
  function iconButton(parent, name, label, action) {
    const el = button(parent, '', action, 'office-icon-btn');
    el.append(createIcon(name));
    el.setAttribute('aria-label', label);
    el.title = label;
    return el;
  }
  let saveStateEl = null;
  function setStatus(text, tone = '') {
    statusLine.textContent = text;
    if (tone) statusLine.dataset.tone = tone;
    else delete statusLine.dataset.tone;
  }
  function setSaveState(state) {
    const el = saveStateEl;
    if (!el || !el.isConnected) return;
    if (!state) {
      el.textContent = '';
      delete el.dataset.state;
      return;
    }
    el.dataset.state = state;
    el.textContent = state === 'error' ? t('未保存', 'Unsaved') : '';
  }
  function fail(error) {
    if (!life.signal.aborted) setStatus(String(error), 'error');
  }
  function timeLabel(value) {
    const time = typeof value === 'number' ? value : Date.parse(value ?? '');
    if (!Number.isFinite(time)) return '';
    const diff = time - Date.now();
    const distance = Math.abs(diff);
    try {
      if (distance < 60_000) return t('刚刚', 'just now');
      const relative = new Intl.RelativeTimeFormat(en ? 'en-US' : 'zh-CN', { numeric: 'auto' });
      if (distance < 3_600_000) return relative.format(Math.round(diff / 60_000), 'minute');
      if (distance < 86_400_000) return relative.format(Math.round(diff / 3_600_000), 'hour');
      if (distance < 604_800_000) return relative.format(Math.round(diff / 86_400_000), 'day');
      return new Intl.DateTimeFormat(en ? 'en-US' : 'zh-CN', { month: 'short', day: 'numeric' }).format(time);
    } catch {
      return '';
    }
  }
  function formatMeta(project) {
    const label = project.legacy
      ? t('旧版作品', 'Legacy')
      : project.format
        ? formatNames[project.format]
        : t('文档', 'Document');
    const detail = project.legacy ? '' : timeLabel(project.modified) || (project.format ? `.${project.format}` : '');
    return [label, detail].filter(Boolean).join(' · ');
  }

  // ---------- 左栏：文档 + 对话 ----------
  const rail = add(root, 'aside', 'ai00-x-wb-layout__rail office-rail');
  const railHead = add(rail, 'div', 'office-rail__head');
  const railHeading = add(railHead, 'div', 'office-rail__heading');
  add(railHeading, 'span', 'office-rail__title', t('我的文档', 'Documents'));
  const docCount = add(railHeading, 'span', 'office-rail__count', '0');
  const saveState = add(railHeading, 'span', 'office-save-state office-rail__save');
  saveStateEl = saveState;
  const newProject = button(railHead, '', () => openNew(), 'office-btn office-btn--primary office-btn--sm');
  newProject.append(createIcon('plus'), document.createTextNode(t('新建', 'New')));
  newProject.disabled = true;
  const moreWrap = add(railHead, 'div', 'office-rail__more');
  const moreButton = iconButton(moreWrap, 'more', t('文档操作', 'Document actions'), () => toggleMenu());
  moreButton.setAttribute('aria-haspopup', 'menu');
  moreButton.setAttribute('aria-expanded', 'false');
  moreButton.disabled = true;
  const moreMenu = add(moreWrap, 'div', 'office-menu');
  moreMenu.hidden = true;
  moreMenu.setAttribute('role', 'menu');
  function menuItem(icon, label, action) {
    const item = button(moreMenu, label, () => { closeMenu(); action(); }, 'office-menu__item');
    item.prepend(createIcon(icon));
    item.setAttribute('role', 'menuitem');
    return item;
  }
  const menuPreview = menuItem('eye', t('预览', 'Preview'), () => {
    if (active) previewDocument(active).catch(fail);
  });
  const menuRename = menuItem('pencil', t('重命名', 'Rename'), () => {
    if (active) askRename(active);
  });
  const menuExport = menuItem('download', t('导出副本', 'Export copy'), () => {
    if (active) exportDocument(active).catch(fail);
  });
  function closeMenu() {
    moreMenu.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
  }
  function toggleMenu() {
    if (!active || active.legacy) return;
    const opening = moreMenu.hidden;
    moreMenu.hidden = !opening;
    moreButton.setAttribute('aria-expanded', String(opening));
  }
  document.addEventListener('pointerdown', event => {
    if (!moreMenu.hidden && !moreWrap.contains(event.target)) closeMenu();
  }, { signal: life.signal });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !moreMenu.hidden) closeMenu();
  }, { signal: life.signal });
  const list = add(rail, 'div', 'office-rail__docs');
  const conversations = add(rail, 'section', 'office-conv');
  const convoHead = add(conversations, 'div', 'office-conv__head');
  add(convoHead, 'span', 'office-conv__title', t('对话', 'Conversations'));
  const convoCount = add(convoHead, 'span', 'office-conv__count', '0');
  const convoNew = iconButton(convoHead, 'plus', t('新建对话', 'New conversation'), () => {
    if (active) ctx.bus.emit('workbench:conversation-create', { projectId: active.id });
  });
  const convoList = add(conversations, 'div', 'office-conv__list');
  add(convoList, 'p', 'office-conv__empty', t('选中文档后显示对话', 'Select a document to see conversations'));

  // ---------- 主区 ----------
  const main = add(root, 'section', 'ai00-x-wb-layout__main office-main');
  const statusLine = add(main, 'p', 'office-status');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  const pane = add(main, 'div', 'office-content');

  let workspace;
  let active;
  let projects = [];
  let refreshId = 0;
  let lastContent = '';
  let starting = false;
  let pendingWrites = Promise.resolve();
  let pendingDeleteProject = null;
  let pendingRenameProject = null;
  const sessions = new Map();

  const fileRequest = (command, request) => ctx.invoke(command, { request });
  const read = (filePath) => fileRequest('read_file_content', { filePath });
  const exists = (path) => fileRequest('check_path_exists', { path });

  function announce() {
    if (active) ctx.bus.emit('workbench:active-project', { projectId: active.id, title: active.title });
  }

  function select(project) {
    if (active?.id === project?.id) return;
    active = project;
    lastContent = '';
    setSaveState('');
    closeMenu();
    moreButton.disabled = !project || Boolean(project.legacy);
    pane.replaceChildren();
    setStatus('');
    convoList.replaceChildren();
    convoCount.textContent = '0';
    add(convoList, 'p', 'office-conv__empty', project
      ? t('正在载入对话…', 'Loading conversations…')
      : t('选中文档后显示对话', 'Select a document to see conversations'));
    announce();
    renderProjects();
    pendingWrites = pendingWrites.catch(() => {}).then(() => ctx.storage.set('lastProjectId', project?.id ?? null));
    pendingWrites.catch(fail);
    refresh().catch(fail);
  }

  function askDelete(project) {
    if (!project || removeDialog.open) return;
    pendingDeleteProject = project;
    deleteMessage.textContent = t(
      `删除「${project.title}」及其文件？此操作无法撤销。`,
      `Delete “${project.title}” and its files? This cannot be undone.`,
    );
    deleteError.textContent = '';
    removeDialog.showModal();
    cancelDelete.focus();
  }

  function askRename(project) {
    if (!project || project.legacy || renameDialog.open) return;
    pendingRenameProject = project;
    renameInput.value = project.title;
    renameError.textContent = '';
    renameDialog.showModal();
    renameInput.focus();
    renameInput.select();
  }

  function renderProjects() {
    docCount.textContent = String(projects.length);
    list.replaceChildren();
    if (!projects.length) {
      const empty = add(list, 'div', 'office-rail__empty');
      const mark = add(empty, 'span', 'office-rail__empty-icon');
      mark.append(createIcon('file'));
      add(empty, 'p', 'office-rail__empty-text', t(
        '还没有文档。新建一份，或让助手帮你起草。',
        'No documents yet. Create one, or ask the assistant to draft.',
      ));
      return;
    }
    for (const project of projects) {
      const item = add(list, 'div', 'office-doc');
      const open = button(item, '', () => select(project), 'office-doc__open');
      const tile = add(open, 'span', 'office-doc__icon');
      tile.append(createIcon(formatIcons[project.format] ?? 'archive'));
      const body = add(open, 'span', 'office-doc__body');
      add(body, 'span', 'office-doc__title', project.title);
      add(body, 'span', 'office-doc__meta', formatMeta(project));
      item.classList.toggle('is-active', project === active);
      open.setAttribute('aria-pressed', String(project === active));
      open.title = project.title;
      item.dataset.projectId = project.id;
      const remove = iconButton(item, 'trash', t('删除文档', 'Delete document'), () => askDelete(project));
      remove.classList.add('office-doc__delete');
    }
  }

  function renderConversations(data) {
    if (!active || data?.projectId !== active.id) return;
    const items = Array.isArray(data.items) ? data.items : [];
    convoCount.textContent = String(items.length);
    convoList.replaceChildren();
    if (!items.length) {
      add(convoList, 'p', 'office-conv__empty', t('还没有对话。点击右上角 + 开始。', 'No conversations yet. Use + to start one.'));
      return;
    }
    for (const item of items) {
      const row = button(convoList, item.label, () => ctx.bus.emit('workbench:conversation-switch', {
        projectId: data.projectId, sessionId: item.sessionId,
      }), 'office-conv__item');
      row.classList.toggle('is-active', item.sessionId === data.activeSessionId);
      row.setAttribute('aria-current', item.sessionId === data.activeSessionId ? 'true' : 'false');
      row.title = item.label;
    }
  }

  const disk = store(ctx);

  async function persist(session) {
    clearTimeout(session.timer);
    const save = async () => {
      if (!session.dirty) return;
      if (active === session.project) setSaveState('saving');
      const seq = session.edits;
      const snapshot = structuredClone(session.doc);
      try {
        const bytes = session.exportBytes ? await session.exportBytes() : null;
        if (session.exportBytes && !bytes) throw Error(t('编辑器暂时无法保存文件。', 'The editor cannot save the file right now.'));
        session.doc.revision = await disk.save(session.project.path, snapshot, snapshot.revision, bytes);
        if (session.edits === seq) session.dirty = false;
        if (active === session.project) {
          session.project.modified = Date.now();
          setSaveState(session.dirty ? 'saving' : 'saved');
        }
      } catch (error) {
        if (active === session.project) setSaveState('error');
        throw error;
      }
    };
    session.pending = (session.pending ?? Promise.resolve()).catch(() => {}).then(save);
    return session.pending;
  }

  /** 取得可编辑文档的最新元数据；当前文档有未落盘输入时先保存。 */
  async function loadDoc(project) {
    if (active === project) {
      const session = sessions.get(project.id);
      if (session) {
        if (session.dirty) await persist(session);
        return session.doc;
      }
    }
    const meta = JSON.parse(await disk.read(join(project.path, META)));
    if (!meta.model) throw Error(t('旧版作品不支持此操作。', 'This action is not available for legacy projects.'));
    return meta;
  }

  async function ensureSession(project) {
    const existing = sessions.get(project.id);
    if (existing) return existing;
    const meta = JSON.parse(await disk.read(join(project.path, META)));
    if (!meta.model) return null;
    const session = { doc: meta, project, edits: 0, dirty: false };
    sessions.set(project.id, session);
    return session;
  }

  async function previewDocument(project) {
    const doc = await loadDoc(project);
    const name = disk.filename(doc);
    const tmp = (await window.__TAURI__.path.appCacheDir()) + '/office-preview-' + crypto.randomUUID();
    try {
      await disk.copy(join(project.path, name), tmp);
      const bytes = await window.__TAURI__.fs.readFile(tmp);
      root.dispatchEvent(new CustomEvent('office-document-preview', {
        bubbles: true,
        detail: { bytes, name },
      }));
    } finally {
      await window.__TAURI__.fs.remove(tmp).catch(() => {});
    }
  }

  async function exportDocument(project) {
    const doc = await loadDoc(project);
    const dest = await ctx.invoke('plugin:dialog|save', {
      options: {
        defaultPath: disk.filename(doc),
        filters: [{ name: formatNames[doc.format], extensions: [doc.format] }],
      },
    });
    if (dest) await disk.copy(join(project.path, disk.filename(doc)), dest);
  }

  function renderLanding() {
    setSaveState('');
    pane.replaceChildren();
    const wrap = add(pane, 'section', 'office-landing');
    const hero = add(wrap, 'div', 'office-landing__hero');
    add(hero, 'p', 'office-landing__kicker', t('办公文档', 'Office workspace'));
    add(hero, 'h1', 'office-landing__title', t('从一句话到一份成品', 'From a sentence to a finished file'));
    add(hero, 'p', 'office-landing__lead', t(
      '用对话起草、润色和校对 Word、Excel 与 PowerPoint；文档保存在本地，随时预览与导出。',
      'Draft, polish and review Word, Excel and PowerPoint in conversation. Files stay local — preview and export anytime.',
    ));
    const grid = add(wrap, 'div', 'office-landing__grid');
    const templates = [
      { format: 'docx', title: t('Word 文档', 'Word document'), hint: t('报告 · 方案 · 合同', 'Reports · proposals · contracts') },
      { format: 'xlsx', title: t('Excel 工作簿', 'Excel workbook'), hint: t('预算 · 清单 · 数据表', 'Budgets · lists · data tables') },
      { format: 'pptx', title: t('PowerPoint 演示', 'PowerPoint deck'), hint: t('提案 · 汇报 · 路演', 'Pitches · reviews · decks') },
    ];
    for (const template of templates) {
      const card = button(grid, '', () => openNew(template.format), 'office-template');
      const tile = add(card, 'span', 'office-template__icon');
      tile.append(createIcon(formatIcons[template.format]));
      add(card, 'span', 'office-template__name', template.title);
      add(card, 'span', 'office-template__hint', template.hint);
      const cta = add(card, 'span', 'office-template__cta');
      cta.append(document.createTextNode(t('新建文档', 'New document')), createIcon('arrow'));
      card.setAttribute('aria-label', `${template.title} · ${t('新建文档', 'New document')}`);
    }
  }

  async function renderLegacy(project) {
    if (active !== project || life.signal.aborted) return;
    setSaveState('');
    pane.replaceChildren();
    const wrap = add(pane, 'section', 'office-legacy');
    const head = add(wrap, 'div', 'office-legacy__head');
    const badge = add(head, 'span', 'office-doc-badge');
    badge.append(createIcon('archive'), document.createTextNode(t('旧版作品', 'Legacy project')));
    add(head, 'h1', 'office-legacy__title', project.title);
    add(head, 'p', 'office-legacy__lead', t(
      '这是一份旧版作品。可以打开已有成品，或基于原稿创建一份可编辑文档。',
      'This is a legacy project. Open an existing file, or create an editable document from the original draft.',
    ));
    const create = button(head, '', async () => {
      try {
        openNew(formats.includes(project.format) ? project.format : 'docx');
        name.value = project.title;
        const draftPath = join(project.path, 'draft.md');
        if (await exists(draftPath)) {
          requirements.value = await read(draftPath);
          requirements.dispatchEvent(new Event('input', { bubbles: true }));
        }
      } catch (error) {
        fail(error);
      }
    }, 'office-btn office-btn--primary');
    create.append(createIcon('plus'), document.createTextNode(t('从原稿创建文档', 'Create from draft')));

    const files = add(wrap, 'section', 'office-legacy__files');
    add(files, 'h2', 'office-legacy__files-title', t('成品文件', 'Output files'));
    const outputs = join(project.path, 'outputs');
    if (!await exists(outputs)) {
      if (active !== project) return;
      add(files, 'p', 'office-legacy__files-empty', t('这个作品还没有成品文件。', 'This project has no output files yet.'));
      return;
    }
    const children = await fileRequest('get_directory_children', { path: outputs });
    if (active !== project || life.signal.aborted) return;
    const visible = (Array.isArray(children) ? children : []).filter(child => !child.isDirectory);
    if (!visible.length) {
      add(files, 'p', 'office-legacy__files-empty', t('这个作品还没有成品文件。', 'This project has no output files yet.'));
      return;
    }
    for (const child of visible) {
      const row = button(files, '', () => ctx.invoke('plugin:opener|open_path', { path: child.path }).catch(fail), 'office-file');
      const tile = add(row, 'span', 'office-file__icon');
      tile.append(createIcon(formatIcons[String(child.extension ?? '').replace(/^\./, '')] ?? 'file'));
      add(row, 'span', 'office-file__name', child.name);
      const meta = timeLabel(child.lastModified);
      if (meta) add(row, 'span', 'office-file__meta', meta);
      const action = add(row, 'span', 'office-file__action', t('打开', 'Open'));
      action.append(createIcon('external'));
      row.title = child.path;
    }
  }

  async function renderDocument(project, session) {
    if (active !== project || life.signal.aborted) return;
    const doc = session.doc;
    pane.replaceChildren();

    const frame = add(pane, 'section', 'office-editor-frame');
    const editor = add(frame, 'div', 'office-editor');
    const opening = add(frame, 'div', 'office-editor-loading');
    opening.setAttribute('role', 'status');
    const bar = add(opening, 'span', 'office-editor-loading__bar');
    bar.setAttribute('aria-hidden', 'true');
    const label = add(opening, 'span', 'office-editor-loading__name', disk.filename(doc));

    function changed() {
      session.edits++;
      session.dirty = true;
      session.project.modified = Date.now();
      setSaveState('saving');
      clearTimeout(session.timer);
      session.timer = setTimeout(() => persist(session).catch(fail), 300);
    }

    const cache = (await window.__TAURI__.path.appCacheDir()) + '/office-open-' + crypto.randomUUID();
    try {
      label.textContent = t('正在准备办公编辑器，首次使用需下载资源…', 'Preparing Office editor. First use requires a download…');
      await ctx.invoke('ensure_office_assets', {});
      if (active !== project || !editor.isConnected) return;
      label.textContent = disk.filename(doc);
      await disk.copy(join(project.path, disk.filename(doc)), cache);
      const bytes = await window.__TAURI__.fs.readFile(cache);
      if (active !== project || !editor.isConnected) return;
      opening.remove();
      root.dispatchEvent(new CustomEvent('office-document-edit', {
        bubbles: true,
        detail: {
          container: editor,
          file: bytes,
          name: disk.filename(doc),
          format: doc.format,
          changed,
          ready(saveFile) {
            session.exportBytes = saveFile;
            setSaveState('saved');
          },
          error: fail,
        },
      }));
      setSaveState('saved');
    } catch (error) {
      opening.remove();
      if (active === project) {
        lastContent = '';
        fail(error);
      }
    } finally {
      await window.__TAURI__.fs.remove(cache).catch(() => {});
    }
  }

  async function refresh() {
    const project = active;
    const revision = ++refreshId;
    if (!project) {
      renderLanding();
      return;
    }
    let session;
    try {
      session = await ensureSession(project);
    } catch (error) {
      if (active === project) fail(error);
      return;
    }
    if (revision !== refreshId || life.signal.aborted) return;
    if (!session) {
      if (lastContent === project.id) return;
      lastContent = project.id;
      await renderLegacy(project);
      return;
    }
    if (!session.applying && await exists(join(project.path, 'office-change.json'))) {
      session.applying = true;
      try {
        const proposal = JSON.parse(await read(join(project.path, 'office-change.json')));
        if (session.dirty || proposal.id !== session.doc.id || proposal.revision !== session.doc.revision) {
          if (active === project) setStatus(t(
            '文档已修改，请让助手基于最新版本重试。',
            'The document changed. Ask the assistant to retry against the latest version.',
          ), 'warning');
          return;
        }
        const updated = { ...session.doc, model: proposal.model };
        updated.revision = await disk.save(project.path, updated, proposal.revision);
        session.doc = updated;
        await disk.remove(join(project.path, 'office-change.json'));
        lastContent = '';
      } finally {
        session.applying = false;
      }
    }
    if (revision !== refreshId || active !== project || life.signal.aborted || lastContent === project.id) return;
    lastContent = project.id;
    await renderDocument(project, session);
  }

  // ---------- 新建文档 ----------
  let dialogSeq = 0;
  function makeDialog(titleText) {
    const dialog = add(root, 'dialog', 'office-dialog');
    const head = add(dialog, 'div', 'office-dialog__head');
    const heading = add(head, 'h2', 'office-dialog__title', titleText);
    heading.id = 'office-dialog-' + (++dialogSeq);
    dialog.setAttribute('aria-labelledby', heading.id);
    iconButton(head, 'close', t('关闭', 'Close'), () => dialog.close());
    const body = add(dialog, 'div', 'office-dialog__body');
    const foot = add(dialog, 'div', 'office-dialog__foot');
    return { dialog, body, foot };
  }

  const newDialogParts = makeDialog(t('新建文档', 'New document'));
  const dialog = newDialogParts.dialog;
  const form = add(newDialogParts.body, 'form', 'office-form');
  form.id = 'office-new-document';
  const choices = add(form, 'fieldset', 'office-types');
  add(choices, 'legend', 'office-types__legend', t('文档类型', 'Document type'));
  const typeOptions = new Map();
  const typeCopy = {
    docx: t('报告、方案与合同', 'Reports, proposals and contracts'),
    xlsx: t('预算、清单与数据表', 'Budgets, lists and data tables'),
    pptx: t('提案、汇报与路演', 'Pitches, reviews and decks'),
  };
  const typeNames = {
    docx: t('Word 文档', 'Word document'),
    xlsx: t('Excel 工作簿', 'Excel workbook'),
    pptx: t('PowerPoint 演示', 'PowerPoint deck'),
  };
  for (const format of formats) {
    const option = add(choices, 'label', 'office-type');
    const radio = add(option, 'input');
    radio.type = 'radio';
    radio.name = 'format';
    radio.value = format;
    radio.required = true;
    if (format === formats[0]) {
      radio.checked = true;
      radio.defaultChecked = true;
    }
    const tile = add(option, 'span', 'office-type__icon');
    tile.append(createIcon(formatIcons[format]));
    const text = add(option, 'span', 'office-type__text');
    add(text, 'span', 'office-type__name', typeNames[format]);
    add(text, 'span', 'office-type__hint', `.${format} · ${typeCopy[format]}`);
    typeOptions.set(format, option);
  }
  function syncTypeSelection() {
    for (const option of typeOptions.values()) {
      option.classList.toggle('is-selected', Boolean(option.querySelector('input')?.checked));
    }
  }
  choices.addEventListener('change', syncTypeSelection, { signal: life.signal });
  syncTypeSelection();

  function field(labelText, hintText = '') {
    const label = add(form, 'label', 'office-field');
    add(label, 'span', 'office-field__label', labelText);
    const control = add(label, 'input');
    if (hintText) add(label, 'span', 'office-field__hint', hintText);
    return control;
  }
  function areaField(labelText, hintText = '') {
    const label = add(form, 'label', 'office-field');
    add(label, 'span', 'office-field__label', labelText);
    const control = add(label, 'textarea');
    control.rows = 4;
    if (hintText) add(label, 'span', 'office-field__hint', hintText);
    return control;
  }
  const name = field(t('文档名称', 'Document name'));
  name.name = 'title';
  name.required = true;
  name.maxLength = 100;
  name.placeholder = t('例如：季度经营复盘', 'Example: Quarterly business review');
  const audience = field(t('用途与读者', 'Purpose and audience'), t('可留空。说明给谁看、用来做什么。', 'Optional. Who is it for, and what is it for?'));
  audience.placeholder = t('例如：给管理层做季度汇报', 'Example: Brief the leadership team');
  const requirements = areaField(t('内容要求与参考材料', 'Requirements and source material'), t('可留空。列出要点、格式要求，或粘贴参考材料。', 'Optional. Add key points, format requirements or source material.'));
  requirements.placeholder = t('列出要点、格式要求，或粘贴参考材料', 'Add key points, format requirements or source material');

  button(newDialogParts.foot, t('取消', 'Cancel'), () => dialog.close());
  const submit = add(newDialogParts.foot, 'button', 'office-btn office-btn--primary', t('创建文档', 'Create document'));
  submit.type = 'submit';
  submit.setAttribute('form', form.id);

  function openNew(format = 'docx') {
    if (!workspace || starting || dialog.open) return;
    form.reset();
    const target = formats.includes(format) ? format : 'docx';
    const radio = form.querySelector(`input[name="format"][value="${target}"]`);
    if (radio) radio.checked = true;
    syncTypeSelection();
    submit.textContent = t('创建文档', 'Create document');
    dialog.showModal();
    name.focus();
  }

  form.addEventListener('input', () => {
    submit.textContent = audience.value.trim() || requirements.value.trim()
      ? t('创建并起草', 'Create and draft')
      : t('创建文档', 'Create document');
  }, { signal: life.signal });
  dialog.addEventListener('close', () => {
    form.reset();
    syncTypeSelection();
    submit.textContent = t('创建文档', 'Create document');
    newProject.focus();
  }, { signal: life.signal });
  dialog.addEventListener('cancel', event => {
    if (starting) event.preventDefault();
  }, { signal: life.signal });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = name.value.trim();
    const format = new FormData(form).get('format');
    if (!title || !formats.includes(format) || starting || !workspace) return;
    const brief = [
      [t('用途与读者', 'Purpose and audience'), audience.value.trim()],
      [t('内容要求与参考材料', 'Requirements and source material'), requirements.value.trim()],
    ].filter(([, value]) => value).map(([heading, value]) => `## ${heading}\n\n${value}`).join('\n\n');
    starting = true;
    submit.disabled = true;
    setStatus('');
    const id = `office-${crypto.randomUUID()}`;
    const path = join(workspace, id);
    try {
      await fileRequest('create_directory', { path });
      await disk.save(path, { id, title, format, revision: 0, model: blank(format) }, 0);
      if (brief) await fileRequest('write_file_content', {
        workspacePath: path, filePath: join(path, 'BRIEF.md'), content: brief,
      });
      if (life.signal.aborted) return;
      const project = { id, path, title, format, legacy: false, modified: Date.now() };
      projects.unshift(project);
      dialog.close();
      select(project);
      if (brief) ctx.bus.emit('workbench:chat-draft', { text: t('请根据以下要求在当前文档写入首稿：\n', 'Draft the current document from these requirements:\n') + brief, send: true });
    } catch (error) {
      fail(error);
    } finally {
      starting = false;
      submit.disabled = false;
    }
  }, { signal: life.signal });

  // ---------- 删除文档 ----------
  const removeParts = makeDialog(t('删除文档', 'Delete document'));
  const removeDialog = removeParts.dialog;
  const deleteMessage = add(removeParts.body, 'p', 'office-dialog__message');
  const deleteError = add(removeParts.body, 'p', 'office-dialog__error');
  deleteError.setAttribute('role', 'alert');
  const cancelDelete = button(removeParts.foot, t('取消', 'Cancel'), () => removeDialog.close());
  const deleteProject = button(removeParts.foot, t('删除', 'Delete'), async () => {
    const project = pendingDeleteProject;
    if (!project || !/^office-[a-z0-9-]+$/.test(project.id)) return;
    deleteProject.disabled = true;
    cancelDelete.disabled = true;
    deleteError.textContent = '';
    try {
      await fileRequest('delete_directory', { path: join(workspace, project.id), recursive: true });
      const index = projects.indexOf(project);
      const wasActive = active === project;
      projects = projects.filter(item => item !== project);
      sessions.delete(project.id);
      ctx.bus.emit('workbench:project-removed', { projectId: project.id });
      pendingDeleteProject = null;
      removeDialog.close();
      if (wasActive) select(projects[Math.min(index, projects.length - 1)] ?? null);
      else renderProjects();
    } catch (error) {
      deleteError.textContent = String(error);
    } finally {
      deleteProject.disabled = false;
      cancelDelete.disabled = false;
    }
  }, 'office-btn office-btn--danger');
  removeDialog.addEventListener('cancel', event => {
    if (deleteProject.disabled) event.preventDefault();
  }, { signal: life.signal });

  // ---------- 重命名文档 ----------
  const renameParts = makeDialog(t('重命名文档', 'Rename document'));
  const renameDialog = renameParts.dialog;
  const renameLabel = add(renameParts.body, 'label', 'office-field');
  add(renameLabel, 'span', 'office-field__label', t('文档名称', 'Document name'));
  const renameInput = add(renameLabel, 'input');
  renameInput.maxLength = 100;
  renameInput.placeholder = t('输入新的文档名称', 'Enter a new document name');
  const renameError = add(renameParts.body, 'p', 'office-dialog__error');
  renameError.setAttribute('role', 'alert');
  button(renameParts.foot, t('取消', 'Cancel'), () => renameDialog.close());
  const renameSave = button(renameParts.foot, t('保存', 'Save'), () => { void saveRename(); }, 'office-btn office-btn--primary');
  renameInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveRename();
    }
  }, { signal: life.signal });
  renameDialog.addEventListener('close', () => {
    pendingRenameProject = null;
    renameInput.value = '';
    renameError.textContent = '';
  }, { signal: life.signal });
  renameDialog.addEventListener('cancel', event => {
    if (renameSave.disabled) event.preventDefault();
  }, { signal: life.signal });

  async function saveRename() {
    const project = pendingRenameProject;
    if (!project) return;
    const value = renameInput.value.trim();
    if (!value) {
      renameError.textContent = t('请输入文档名称。', 'Enter a document name.');
      renameInput.focus();
      return;
    }
    if (value === project.title) {
      renameDialog.close();
      return;
    }
    renameSave.disabled = true;
    renameError.textContent = '';
    let doc;
    try {
      doc = await loadDoc(project);
      doc.title = value;
      const session = active === project ? sessions.get(project.id) : null;
      const bytes = session?.exportBytes ? await session.exportBytes() : null;
      doc.revision = await disk.save(project.path, doc, doc.revision, bytes);
      project.title = value;
      project.modified = Date.now();
      if (session) {
        session.doc.title = value;
        session.doc.revision = doc.revision;
        session.dirty = false;
      }
      if (active === project) {
        announce();
        setSaveState('saved');
        lastContent = '';
        refresh().catch(fail);
      }
      renderProjects();
      renameDialog.close();
    } catch (error) {
      if (doc) doc.title = project.title;
      renameError.textContent = String(error);
    } finally {
      renameSave.disabled = false;
    }
  }

  // ---------- 宿主事件 ----------
  const off = [
    ctx.bus.on('workbench:host-ready', announce),
    ctx.bus.on('workbench:conversations', renderConversations),
    ctx.bus.on('workbench:project-written', data => {
      if (data?.projectId === active?.id) {
        lastContent = '';
        refresh().catch(fail);
      }
    }),
  ];

  document.head.append(style);
  ctx.mount(root);
  setStatus(t('正在加载项目…', 'Loading projects…'));

  async function start() {
    await ctx.invoke('plugin_sync_skills', { pluginId: ctx.pluginId });
    workspace = await ctx.invoke('workbench_get_root', { workbenchId: 'office', dataDirName: 'office' });
    const [nodes, last] = await Promise.all([
      fileRequest('get_directory_children', { path: workspace }),
      ctx.storage.get('lastProjectId'),
    ]);
    const loaded = await Promise.all((Array.isArray(nodes) ? nodes : [])
      .filter(node => node.isDirectory && /^office-[a-z0-9-]+$/.test(node.name))
      .map(async node => {
        try {
          const { title, format, model } = JSON.parse(await read(join(node.path, META)));
          return {
            id: node.name,
            path: node.path,
            title,
            format: formats.includes(format) ? format : undefined,
            legacy: !model,
            modified: node.lastModified,
          };
        } catch {
          return null;
        }
      }));
    if (life.signal.aborted) return;
    projects = loaded
      .filter(project => typeof project?.title === 'string')
      .sort((a, b) => (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0));
    setStatus('');
    newProject.disabled = false;
    renderProjects();
    const initial = projects.find(project => project.id === last) ?? projects[0];
    if (initial) select(initial);
    else renderLanding();
  }
  start().catch(fail);

  const refreshTimer = setInterval(() => {
    if (active && root.getClientRects().length) refresh().catch(fail);
  }, 5000);

  return () => {
    life.abort();
    clearInterval(refreshTimer);
    off.forEach(unsubscribe => unsubscribe());
    root.remove();
    style.remove();
  };
}
