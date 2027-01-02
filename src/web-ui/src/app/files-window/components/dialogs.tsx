import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, toastError, toastSuccess } from '@/component-library';
import { Check, Pause, Play, Trash2, X } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { tr } from '../actions';
import { basename, fbApi, formatBytes, formatDate, joinPath } from '../api';
import { COMMANDS, chordFromEvent, runCommand } from '../commands';
import { useFilesWindowStore } from '../store';
import type {
  ConflictAction,
  CustomCommand,
  CustomCommandScope,
  DialogState,
  ExtractConflictAction,
  FbFolderSize,
  FbProperties,
} from '../types';

type InputState = Extract<DialogState, { type: 'input' }>;
type ConflictState = Extract<DialogState, { type: 'conflict' }>;
type ExtractState = Extract<DialogState, { type: 'extractConflict' }>;
type BatchState = Extract<DialogState, { type: 'batchRename' }>;
type PropsState = Extract<DialogState, { type: 'properties' }>;

// ---------------------------------------------------------------------------
// 新建 / 重命名输入框
// ---------------------------------------------------------------------------

export function FileInputDialog({ state, onClose }: { state: InputState; onClose: () => void }) {
  const { t } = useI18n('files-window');
  const [value, setValue] = useState(state.initial);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(state.initial);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [state.initial, state.mode, state.path]);

  const title =
    state.mode === 'newFolder'
      ? t('dialog.newFolder.title')
      : state.mode === 'newFile'
        ? t('dialog.newFile.title')
        : t('dialog.rename.title');
  const placeholder =
    state.mode === 'newFolder'
      ? t('dialog.newFolder.placeholder')
      : state.mode === 'newFile'
        ? t('dialog.newFile.placeholder')
        : t('dialog.rename.placeholder');

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await actions.confirmInput(state.mode, state.parent, state.path, value);
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={title} size="small">
      <form
        className="fb-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          ref={inputRef}
          className="fb-input"
          value={value}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          aria-label={placeholder}
        />
        <div className="fb-dialog__actions">
          <button type="button" className="fb-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="fb-btn fb-btn--primary" disabled={busy}>
            {t('dialog.ok')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 冲突对话框
// ---------------------------------------------------------------------------

const CONFLICT_ACTIONS: ConflictAction[] = ['replace', 'skip', 'rename'];

export function ConflictDialog({ state, onClose }: { state: ConflictState; onClose: () => void }) {
  const { t } = useI18n('files-window');
  const { pending } = state;
  const [decisions, setDecisions] = useState<Record<string, ConflictAction>>(() => {
    const initial: Record<string, ConflictAction> = {};
    for (const conflict of pending.conflicts) {
      initial[conflict.source] = pending.defaultAction ?? 'rename';
    }
    return initial;
  });
  const [busy, setBusy] = useState(false);

  const applyAll = (action: ConflictAction) => {
    const next: Record<string, ConflictAction> = {};
    for (const conflict of pending.conflicts) next[conflict.source] = action;
    setDecisions(next);
  };

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await actions.executeTransfer(pending.op, pending.sources, pending.targetDir, decisions, 'rename');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t('dialog.conflict.title')} size="medium">
      <div className="fb-dialog">
        <p className="fb-dialog__hint">
          {t('dialog.conflict.message', { count: pending.conflicts.length })}
        </p>
        <div className="fb-conflict__all">
          <span>{t('dialog.conflict.applyAll')}</span>
          {CONFLICT_ACTIONS.map((action) => (
            <button
              key={action}
              type="button"
              className="fb-btn fb-btn--small"
              onClick={() => applyAll(action)}
            >
              {t(`dialog.conflict.${action}`)}
            </button>
          ))}
        </div>
        <ul className="fb-conflict__list">
          {pending.conflicts.map((conflict) => (
            <li key={conflict.source} className="fb-conflict__item">
              <span className="fb-conflict__name" title={conflict.target}>
                {conflict.name}
              </span>
              <span className="fb-conflict__choices">
                {CONFLICT_ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    className={`fb-btn fb-btn--small${decisions[conflict.source] === action ? ' fb-btn--primary' : ''}`}
                    aria-pressed={decisions[conflict.source] === action}
                    onClick={() =>
                      setDecisions((previous) => ({ ...previous, [conflict.source]: action }))
                    }
                  >
                    {t(`dialog.conflict.${action}`)}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <div className="fb-dialog__actions">
          <button type="button" className="fb-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button
            type="button"
            className="fb-btn fb-btn--primary"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {t('dialog.conflict.confirm')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 解压冲突（逐项选择）
// ---------------------------------------------------------------------------

const EXTRACT_CONFLICT_ACTIONS: ExtractConflictAction[] = ['rename', 'overwrite', 'skip'];

export function ExtractConflictDialog({ state, onClose }: { state: ExtractState; onClose: () => void }) {
  const { t } = useI18n('files-window');
  const [decisions, setDecisions] = useState<Record<string, ExtractConflictAction>>(() => {
    const initial: Record<string, ExtractConflictAction> = {};
    for (const name of state.conflicts) initial[name] = 'rename';
    return initial;
  });

  const applyAll = (action: ExtractConflictAction) => {
    const next: Record<string, ExtractConflictAction> = {};
    for (const name of state.conflicts) next[name] = action;
    setDecisions(next);
  };

  return (
    <Modal isOpen onClose={onClose} title={t('dialog.extractConflict.title')} size="medium">
      <div className="fb-dialog">
        <p className="fb-dialog__hint">
          {t('dialog.extractConflict.message', {
            count: state.conflicts.length,
            destination: state.destination,
          })}
        </p>
        <div className="fb-conflict__all">
          <span>{t('dialog.extractConflict.applyAll')}</span>
          {EXTRACT_CONFLICT_ACTIONS.map((action) => (
            <button
              key={action}
              type="button"
              className="fb-btn fb-btn--small"
              onClick={() => applyAll(action)}
            >
              {t(`dialog.extractConflict.${action}`)}
            </button>
          ))}
        </div>
        <ul className="fb-conflict__list">
          {state.conflicts.map((name) => (
            <li key={name} className="fb-conflict__item">
              <span className="fb-conflict__name" title={joinPath(state.destination, name)}>
                {name}
              </span>
              <span className="fb-conflict__choices">
                {EXTRACT_CONFLICT_ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    className={`fb-btn fb-btn--small${decisions[name] === action ? ' fb-btn--primary' : ''}`}
                    aria-pressed={decisions[name] === action}
                    onClick={() => setDecisions((previous) => ({ ...previous, [name]: action }))}
                  >
                    {t(`dialog.extractConflict.${action}`)}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <div className="fb-dialog__actions">
          <button type="button" className="fb-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button
            type="button"
            className="fb-btn fb-btn--primary"
            onClick={() => actions.confirmExtractConflict(state, decisions)}
          >
            {t('dialog.extractConflict.confirm')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 属性
// ---------------------------------------------------------------------------

export function PropertiesDialog({ state, onClose }: { state: PropsState; onClose: () => void }) {
  const { t } = useI18n('files-window');
  const [props, setProps] = useState<FbProperties | null>(null);
  const [folderSize, setFolderSize] = useState<FbFolderSize | null>(null);
  const [error, setError] = useState('');
  const [hashing, setHashing] = useState(false);
  const [sizeLoading, setSizeLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setProps(null);
    setFolderSize(null);
    setError('');
    fbApi
      .properties(state.path, false)
      .then((value) => {
        if (!live) return;
        setProps(value);
        if (value.isDirectory) {
          setSizeLoading(true);
          fbApi
            .folderSize(state.path)
            .then((size) => {
              if (live) setFolderSize(size);
            })
            .catch(() => {})
            .finally(() => {
              if (live) setSizeLoading(false);
            });
        }
      })
      .catch((reason: unknown) => {
        if (live) setError(String(reason));
      });
    return () => {
      live = false;
    };
  }, [state.path]);

  const computeHash = async () => {
    setHashing(true);
    try {
      const value = await fbApi.properties(state.path, true);
      setProps(value);
    } catch (reason) {
      toastError(tr('toast.opFailed', { message: String(reason) }));
    } finally {
      setHashing(false);
    }
  };

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(state.path);
      toastSuccess(tr('toast.copied'));
    } catch {
      // ignore
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t('dialog.properties.title')} size="medium">
      <div className="fb-dialog fb-props">
        {error ? (
          <p role="alert" className="fb-dialog__error">
            {error}
          </p>
        ) : !props ? (
          <p className="fb-dialog__hint">{t('empty.loading')}</p>
        ) : (
          <dl className="fb-props__list">
            <dt>{t('dialog.properties.name')}</dt>
            <dd>{props.name}</dd>
            <dt>{t('dialog.properties.type')}</dt>
            <dd>
              {props.isDirectory
                ? t('types.folder')
                : props.extension
                  ? props.extension.toUpperCase()
                  : t('types.file')}
            </dd>
            <dt>{t('dialog.properties.size')}</dt>
            <dd className="fb-data">{formatBytes(props.size)}</dd>
            {props.isDirectory && (
              <>
                <dt>{t('dialog.properties.folderSize')}</dt>
                <dd className="fb-data">
                  {sizeLoading
                    ? t('dialog.properties.calculating')
                    : folderSize
                      ? `${formatBytes(folderSize.bytes)} (${folderSize.files})`
                      : '—'}
                </dd>
              </>
            )}
            <dt>{t('dialog.properties.location')}</dt>
            <dd className="fb-props__path">{props.path}</dd>
            <dt>{t('dialog.properties.created')}</dt>
            <dd className="fb-data">{formatDate(props.createdMs)}</dd>
            <dt>{t('dialog.properties.modified')}</dt>
            <dd className="fb-data">{formatDate(props.modifiedMs)}</dd>
            <dt>{t('dialog.properties.accessed')}</dt>
            <dd className="fb-data">{formatDate(props.accessedMs)}</dd>
            <dt>{t('dialog.properties.attributes')}</dt>
            <dd>
              {[
                props.isReadonly ? t('dialog.properties.readonly') : null,
                props.isHidden ? t('dialog.properties.hidden') : null,
                props.isSymlink ? t('dialog.properties.symlink') : null,
              ]
                .filter(Boolean)
                .join(' · ') || '—'}
            </dd>
            {props.linkTarget && (
              <>
                <dt>{t('dialog.properties.target')}</dt>
                <dd className="fb-props__path">{props.linkTarget}</dd>
              </>
            )}
            {!props.isDirectory && (
              <>
                <dt>{t('dialog.properties.sha256')}</dt>
                <dd className="fb-props__hash">
                  {props.sha256 ? (
                    <code>{props.sha256}</code>
                  ) : (
                    <button
                      type="button"
                      className="fb-linkbtn"
                      disabled={hashing}
                      onClick={() => void computeHash()}
                    >
                      {t('dialog.properties.computeHash')}
                    </button>
                  )}
                </dd>
              </>
            )}
          </dl>
        )}
        <div className="fb-dialog__actions">
          <button type="button" className="fb-btn" onClick={() => void copyPath()}>
            {t('toolbar.copyPath')}
          </button>
          <button type="button" className="fb-btn fb-btn--primary" onClick={onClose}>
            {t('dialog.close')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 批量重命名
// ---------------------------------------------------------------------------

export function BatchRenameDialog({ state, onClose }: { state: BatchState; onClose: () => void }) {
  const { t } = useI18n('files-window');
  const [names, setNames] = useState<string[]>(() => state.paths.map((path) => basename(path)));
  const [skipConflicts, setSkipConflicts] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNames(state.paths.map((path) => basename(path)));
  }, [state.paths]);

  const apply = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const items = state.paths.map((path, index) => ({
        from: path,
        toName: names[index] ?? basename(path),
      }));
      const ok = await actions.applyBatchRename(items, skipConflicts);
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t('dialog.batchRename.title', { count: state.paths.length })} size="medium">
      <div className="fb-dialog">
        <p className="fb-dialog__hint">{t('dialog.batchRename.hint')}</p>
        <ul className="fb-batch__list">
          {state.paths.map((path, index) => (
            <li key={path} className="fb-batch__item">
              <span className="fb-batch__orig" title={path}>
                {basename(path)}
              </span>
              <input
                className="fb-input fb-batch__input"
                value={names[index] ?? ''}
                aria-label={basename(path)}
                onChange={(event) =>
                  setNames((previous) => {
                    const next = [...previous];
                    next[index] = event.target.value;
                    return next;
                  })
                }
              />
            </li>
          ))}
        </ul>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={skipConflicts}
            onChange={(event) => setSkipConflicts(event.target.checked)}
          />
          <span>{t('dialog.batchRename.skipConflicts')}</span>
        </label>
        <div className="fb-dialog__actions">
          <button type="button" className="fb-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="button" className="fb-btn fb-btn--primary" disabled={busy} onClick={() => void apply()}>
            {t('dialog.apply')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n('files-window');
  const settings = useFilesWindowStore((state) => state.settings);
  const update = useFilesWindowStore((state) => state.updateSettings);
  const [recording, setRecording] = useState<string | null>(null);
  const [excludeText, setExcludeText] = useState(() => settings.indexExclude.join(', '));
  const [cmdName, setCmdName] = useState('');
  const [cmdProgram, setCmdProgram] = useState('');
  const [cmdArgs, setCmdArgs] = useState('');
  const [cmdScope, setCmdScope] = useState<CustomCommandScope>('selection');
  const commandScopes: CustomCommandScope[] = ['selection', 'folder', 'always'];

  const addCustomCommand = () => {
    const name = cmdName.trim();
    const program = cmdProgram.trim();
    if (!name || !program) return;
    const args = cmdArgs.trim() ? cmdArgs.trim().split(/\s+/) : [];
    const command: CustomCommand = {
      id: `cmd-${Date.now().toString(36)}`,
      name,
      program,
      args,
      scope: cmdScope,
    };
    update({ customCommands: [...settings.customCommands, command] });
    setCmdName('');
    setCmdProgram('');
    setCmdArgs('');
  };

  const removeCustomCommand = (id: string) => {
    update({ customCommands: settings.customCommands.filter((item) => item.id !== id) });
  };

  const commitExclude = (value: string) => {
    const list = value
      .split(/[,，\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
    update({ indexExclude: Array.from(new Set(list)) });
  };

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecording(null);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        const next = { ...settings.shortcuts };
        delete next[recording];
        update({ shortcuts: next });
        setRecording(null);
        return;
      }
      const chord = chordFromEvent(event);
      if (!chord) return;
      update({ shortcuts: { ...settings.shortcuts, [recording]: [chord] } });
      setRecording(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, settings.shortcuts, update]);

  const effectiveKeys = (id: string, defaults: string[]) =>
    Object.prototype.hasOwnProperty.call(settings.shortcuts, id)
      ? settings.shortcuts[id]
      : defaults;

  return (
    <Modal isOpen onClose={onClose} title={t('dialog.settings.title')} size="large">
      <div className="fb-dialog fb-settings">
        <h4>{t('dialog.settings.browsing')}</h4>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.showHidden}
            onChange={(event) => update({ showHidden: event.target.checked })}
          />
          <span>{t('dialog.settings.showHidden')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.showExtensions}
            onChange={(event) => update({ showExtensions: event.target.checked })}
          />
          <span>{t('dialog.settings.showExtensions')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.showThumbnails}
            onChange={(event) => update({ showThumbnails: event.target.checked })}
          />
          <span>{t('dialog.settings.showThumbnails')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.showTree}
            onChange={(event) => update({ showTree: event.target.checked })}
          />
          <span>{t('dialog.settings.showTree')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.newTabOpensHome}
            onChange={(event) => update({ newTabOpensHome: event.target.checked })}
          />
          <span>{t('dialog.settings.newTabOpensHome')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.showGitStatus}
            onChange={(event) => update({ showGitStatus: event.target.checked })}
          />
          <span>{t('dialog.settings.showGitStatus')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.syncPanes}
            onChange={(event) => update({ syncPanes: event.target.checked })}
          />
          <span>{t('toolbar.sync')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.comparePanes}
            onChange={(event) => update({ comparePanes: event.target.checked })}
          />
          <span>{t('toolbar.compare')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.confirmDelete}
            onChange={(event) => update({ confirmDelete: event.target.checked })}
          />
          <span>{t('dialog.settings.confirmDelete')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={settings.confirmPermanentDelete}
            onChange={(event) => update({ confirmPermanentDelete: event.target.checked })}
          />
          <span>{t('dialog.settings.confirmPermanentDelete')}</span>
        </label>
        <div className="fb-settings__row">
          <span>{t('dialog.settings.defaultView')}</span>
          <div className="fb-settings__views">
            {(['details', 'list', 'icons', 'large'] as const).map((view) => (
              <button
                key={view}
                type="button"
                className={`fb-btn fb-btn--small${settings.defaultView === view ? ' fb-btn--primary' : ''}`}
                aria-pressed={settings.defaultView === view}
                onClick={() => update({ defaultView: view })}
              >
                {t(`toolbar.views.${view}`)}
              </button>
            ))}
          </div>
        </div>

        <h4>{t('dialog.settings.index')}</h4>
        <label className="fb-settings__field">
          <span>{t('dialog.settings.indexExclude')}</span>
          <input
            className="fb-input"
            value={excludeText}
            placeholder={t('dialog.settings.indexExcludePlaceholder')}
            aria-label={t('dialog.settings.indexExclude')}
            onChange={(event) => setExcludeText(event.target.value)}
            onBlur={() => commitExclude(excludeText)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitExclude(excludeText);
              }
            }}
          />
        </label>
        <p className="fb-dialog__hint">{t('dialog.settings.indexExcludeHint')}</p>

        <h4>{t('dialog.settings.customCommands')}</h4>
        <p className="fb-dialog__hint">{t('dialog.settings.customCommandsHint')}</p>
        {settings.customCommands.length === 0 ? (
          <p className="fb-dialog__hint">{t('dialog.settings.noCustomCommands')}</p>
        ) : (
          <ul className="fb-settings__cmds">
            {settings.customCommands.map((command) => (
              <li key={command.id} className="fb-settings__cmd">
                <span className="fb-settings__cmd-name">{command.name}</span>
                <span className="fb-settings__cmd-line" title={[command.program, ...command.args].join(' ')}>
                  {[command.program, ...command.args].join(' ')}
                </span>
                <span className="fb-settings__cmd-scope">
                  {t(`dialog.settings.scope.${command.scope}`)}
                </span>
                <button
                  type="button"
                  className="fb-btn fb-btn--small"
                  aria-label={t('dialog.settings.removeCommand')}
                  title={t('dialog.settings.removeCommand')}
                  onClick={() => removeCustomCommand(command.id)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="fb-settings__cmdform">
          <input
            className="fb-input"
            value={cmdName}
            placeholder={t('dialog.settings.commandName')}
            aria-label={t('dialog.settings.commandName')}
            onChange={(event) => setCmdName(event.target.value)}
          />
          <input
            className="fb-input"
            value={cmdProgram}
            placeholder={t('dialog.settings.commandProgram')}
            aria-label={t('dialog.settings.commandProgram')}
            onChange={(event) => setCmdProgram(event.target.value)}
          />
          <input
            className="fb-input"
            value={cmdArgs}
            placeholder={t('dialog.settings.commandArgs')}
            aria-label={t('dialog.settings.commandArgs')}
            onChange={(event) => setCmdArgs(event.target.value)}
          />
          <div className="fb-settings__cmdform-row">
            <span>{t('dialog.settings.commandScope')}</span>
            {commandScopes.map((scope) => (
              <button
                key={scope}
                type="button"
                className={`fb-btn fb-btn--small${cmdScope === scope ? ' fb-btn--primary' : ''}`}
                aria-pressed={cmdScope === scope}
                onClick={() => setCmdScope(scope)}
              >
                {t(`dialog.settings.scope.${scope}`)}
              </button>
            ))}
            <button
              type="button"
              className="fb-btn fb-btn--small"
              disabled={!cmdName.trim() || !cmdProgram.trim()}
              onClick={addCustomCommand}
            >
              {t('dialog.settings.addCommand')}
            </button>
          </div>
        </div>

        <h4>{t('dialog.settings.shortcuts')}</h4>
        <p className="fb-dialog__hint">{t('dialog.settings.shortcutsHint')}</p>
        <div className="fb-shortcuts">
          {COMMANDS.map((command) => {
            const keys = effectiveKeys(command.id, command.defaultKeys);
            const isRecording = recording === command.id;
            return (
              <div key={command.id} className="fb-shortcuts__row">
                <span>{t(command.titleKey)}</span>
                <button
                  type="button"
                  className={`fb-btn fb-btn--small${isRecording ? ' fb-btn--primary' : ''}`}
                  onClick={() => setRecording(isRecording ? null : command.id)}
                >
                  {isRecording ? '…' : keys.length > 0 ? keys.join(' / ') : '—'}
                </button>
              </div>
            );
          })}
        </div>
        <div className="fb-dialog__actions">
          <button
            type="button"
            className="fb-btn"
            onClick={() => update({ shortcuts: {} })}
          >
            {t('dialog.settings.resetDefaults')}
          </button>
          <button type="button" className="fb-btn fb-btn--primary" onClick={onClose}>
            {t('dialog.close')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 命令面板
// ---------------------------------------------------------------------------

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { t } = useI18n('files-window');
  const settings = useFilesWindowStore((state) => state.settings);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo(() => {
    const term = query.trim().toLowerCase();
    const builtin = COMMANDS.map((command) => ({
      id: command.id,
      title: t(command.titleKey),
      keys: Object.prototype.hasOwnProperty.call(settings.shortcuts, command.id)
        ? settings.shortcuts[command.id]
        : command.defaultKeys,
      run: () => runCommand(command.id),
    }));
    const custom = settings.customCommands.map((command) => ({
      id: `custom:${command.id}`,
      title: command.name,
      keys: [] as string[],
      run: () => void actions.runCustomCommand(command),
    }));
    return [...builtin, ...custom].filter((item) => {
      if (!term) return true;
      return item.title.toLowerCase().includes(term) || item.id.toLowerCase().includes(term);
    });
  }, [query, t, settings.shortcuts, settings.customCommands]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  const execute = useCallback(
    (item: { run: () => void }) => {
      onClose();
      item.run();
    },
    [onClose]
  );

  return (
    <div
      className="fb-palette__backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fb-palette" role="dialog" aria-label={t('commands.commandPalette')}>
        <input
          ref={inputRef}
          className="fb-palette__input"
          value={query}
          placeholder={t('commands.commandPalette')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              setIndex((value) => Math.min(value + 1, Math.max(items.length - 1, 0)));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setIndex((value) => Math.max(value - 1, 0));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              const command = items[index];
              if (command) execute(command);
            }
          }}
        />
        <ul className="fb-palette__list">
          {items.map((command, itemIndex) => (
            <li key={command.id}>
              <button
                type="button"
                className={`fb-palette__item${itemIndex === index ? ' is-active' : ''}`}
                onMouseEnter={() => setIndex(itemIndex)}
                onClick={() => execute(command)}
              >
                <span>{command.title}</span>
                {command.keys && command.keys.length > 0 && (
                  <span className="fb-palette__keys">{command.keys.join(' / ')}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 任务进度条 + 撤销条
// ---------------------------------------------------------------------------

const OP_LABEL_KEYS: Record<string, string> = {
  copy: 'ops.copy',
  move: 'ops.move',
  delete: 'ops.delete',
  delete_permanent: 'ops.deletePermanent',
};

export function OpsBar() {
  const { t } = useI18n('files-window');
  const ops = useFilesWindowStore((state) => state.ops);
  const undoStack = useFilesWindowStore((state) => state.undoStack);

  if (ops.length === 0 && undoStack.length === 0) return null;

  return (
    <div className="fb-opsbar" role="status">
      {ops.map((op) => {
        const label = t(OP_LABEL_KEYS[op.op] ?? 'ops.copy');
        const percent =
          op.totalBytes > 0
            ? Math.min(100, Math.round((op.doneBytes / op.totalBytes) * 100))
            : op.totalFiles > 0
              ? Math.min(100, Math.round((op.doneFiles / op.totalFiles) * 100))
              : 0;
        const determinate = op.totalBytes > 0 || op.totalFiles > 0;
        return (
          <div key={op.jobId} className="fb-opsbar__op">
            <span className="fb-opsbar__label">{label}</span>
            <span className="fb-opsbar__track">
              <span
                className={`fb-opsbar__fill${determinate ? '' : ' is-indeterminate'}`}
                style={determinate ? { width: `${percent}%` } : undefined}
              />
            </span>
            <span className="fb-opsbar__meta fb-data">
              {t('ops.progress', { op: label, done: op.doneFiles, total: op.totalFiles })}
            </span>
            <button
              type="button"
              className="fb-iconbtn"
              title={op.paused ? t('ops.resume') : t('ops.pause')}
              aria-label={op.paused ? t('ops.resume') : t('ops.pause')}
              onClick={() => {
                const next = !op.paused;
                useFilesWindowStore.getState().setOpPaused(op.jobId, next);
                void fbApi.pauseOp(op.jobId, next).catch(() => {});
              }}
            >
              {op.paused ? <Play size={13} /> : <Pause size={13} />}
            </button>
            <button
              type="button"
              className="fb-iconbtn"
              title={t('ops.cancel')}
              aria-label={t('ops.cancel')}
              onClick={() => void fbApi.cancelOp(op.jobId).catch(() => {})}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
      {undoStack.length > 0 && (
        <button
          type="button"
          className="fb-btn fb-btn--small fb-opsbar__undo"
          onClick={() => void actions.undoLast()}
        >
          <Check size={12} />
          {t('ops.undo')} · {t(undoStack[undoStack.length - 1].labelKey)}
        </button>
      )}
    </div>
  );
}
