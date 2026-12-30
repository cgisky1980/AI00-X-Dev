import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { open, save } from '@tauri-apps/plugin-dialog';
import { Button, Input, Modal } from '@/component-library';
import {
  createLocalWorkbenchProject,
  exportLocalWorkbenchFile,
  importLocalWorkbenchFile,
  listLocalWorkbenchProjects,
  loadLocalWorkbenchProject,
  runDeclarativeWorkbench,
  runWorkbenchAiAction,
  saveLocalWorkbenchProject,
  type MarketWorkbenchAction,
  type MarketWorkbenchComponent,
  type MarketWorkbenchDeclaration,
  type WorkbenchProject,
  type WorkbenchProjectSummary,
} from '@/infrastructure/api/service-api/PluginMarketApi';
import './PluginsScene.scss';

interface DeclarativeWorkbenchProps {
  isOpen: boolean;
  pluginId: string;
  pluginName: string;
  onClose: () => void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const DeclarativeWorkbench: React.FC<DeclarativeWorkbenchProps> = ({
  isOpen,
  pluginId,
  pluginName,
  onClose,
}) => {
  const { t } = useTranslation('scenes/plugins');
  const [declaration, setDeclaration] = useState<MarketWorkbenchDeclaration | null>(null);
  const [projects, setProjects] = useState<WorkbenchProjectSummary[]>([]);
  const [project, setProject] = useState<WorkbenchProject | null>(null);
  const [activePageId, setActivePageId] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const refreshProjects = useCallback(async () => {
    const listed = await listLocalWorkbenchProjects(pluginId);
    setProjects(listed.projects ?? []);
    return listed.projects ?? [];
  }, [pluginId]);

  const initialize = useCallback(async () => {
    setBusy('init');
    setError(null);
    setNotice('');
    try {
      const res = await runDeclarativeWorkbench({ pluginId });
      const result = res.result as { workbench?: MarketWorkbenchDeclaration } | undefined;
      const wb = result?.workbench ?? null;
      if (!wb) throw new Error(t('workbench.noDeclaration'));
      setDeclaration(wb);
      setActivePageId(wb.pages[0]?.id ?? '');
      const listed = await listLocalWorkbenchProjects(pluginId);
      setProjects(listed.projects ?? []);
      if (listed.projects.length > 0) {
        setProject(await loadLocalWorkbenchProject(pluginId, listed.projects[0].id));
      } else {
        setProject(null);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }, [pluginId, t]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      void initialize();
    }, 0);
    return () => clearTimeout(timer);
  }, [isOpen, initialize]);

  const updateData = (key: string, value: unknown) => {
    setProject((prev) =>
      prev ? { ...prev, data: { ...prev.data, [key]: value } } : prev,
    );
  };

  const handleCreate = async () => {
    const name = newName.trim() || t('workbench.defaultProjectName');
    setBusy('create');
    setError(null);
    try {
      const created = await createLocalWorkbenchProject(pluginId, name);
      setProject(created);
      setNewName('');
      await refreshProjects();
      setNotice(t('workbench.created', { name: created.name }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSelectProject = async (id: string) => {
    setBusy('load');
    setError(null);
    setNotice('');
    try {
      setProject(await loadLocalWorkbenchProject(pluginId, id));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async (): Promise<boolean> => {
    if (!project) return false;
    setBusy('save');
    setError(null);
    try {
      const saved = await saveLocalWorkbenchProject(pluginId, project.id, project.data);
      setProject(saved);
      setNotice(t('workbench.saved'));
      await refreshProjects();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const handleAction = async (action: MarketWorkbenchAction) => {
    if (!project) {
      setError(t('workbench.projectRequired'));
      return;
    }
    setBusy(`action-${action.id}`);
    setError(null);
    setNotice('');
    try {
      const kind = action.kind;
      if (kind === 'project.save') {
        await handleSave();
        return;
      }
      if (kind === 'file.pick') {
        const picked = await open({
          multiple: false,
          title: t('workbench.pickFileTitle'),
          filters: [{ name: 'Text', extensions: ['txt', 'md', 'markdown', 'json'] }],
        });
        if (!picked) return;
        const field = action.input?.[0] || 'transcript';
        const updated = await importLocalWorkbenchFile(
          pluginId,
          project.id,
          field,
          picked as string,
        );
        setProject(updated);
        setNotice(t('workbench.imported', { field }));
        return;
      }
      if (kind === 'file.export' || kind === 'export.markdown' || kind === 'export.json') {
        const format = kind === 'export.json' ? 'json' : 'md';
        const dest = await save({
          defaultPath: `${project.name}.${format}`,
          filters: [{ name: format.toUpperCase(), extensions: [format] }],
        });
        if (!dest) return;
        const res = await exportLocalWorkbenchFile(
          pluginId,
          project.id,
          dest as string,
          format,
        );
        setNotice(t('workbench.exported', { bytes: res.writtenBytes }));
        return;
      }
      if (kind === 'ai.summarize' || kind === 'ai.extract' || kind === 'ai.classify') {
        const inputField = action.input?.[0];
        const inputText = inputField
          ? String(project.data[inputField] ?? '')
          : JSON.stringify(project.data, null, 2);
        if (!inputText.trim()) {
          setError(t('workbench.aiInputEmpty', { field: inputField || 'data' }));
          return;
        }
        const res = await runWorkbenchAiAction(pluginId, action.id, inputText);
        const outField =
          action.output?.[0] || (kind === 'ai.summarize' ? 'summary' : 'result');
        updateData(outField, res.text);
        setNotice(t('workbench.aiDone', { field: outField, model: res.model }));
        return;
      }
      setError(t('workbench.unsupportedAction', { kind }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy((prev) => (prev === `action-${action.id}` ? null : prev));
    }
  };

  const actions = declaration?.actions ?? [];
  const activePage =
    declaration?.pages.find((p) => p.id === activePageId) ?? declaration?.pages[0] ?? null;
  const hasToolbar = Boolean(
    activePage?.layout.some((c) => c.component === 'toolbar'),
  );

  const renderComponent = (comp: MarketWorkbenchComponent, idx: number) => {
    const props = comp.props ?? {};
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const key = comp.id || `${comp.component}-${idx}`;
    switch (comp.component) {
      case 'list': {
        const source = str(props.source);
        const raw = source ? project?.data[source] : undefined;
        const items = Array.isArray(raw)
          ? raw
          : typeof raw === 'string' && raw.trim()
            ? raw.split('\n').filter(Boolean)
            : [];
        return (
          <div key={key} className="ai00-x-workbench__component">
            <div className="ai00-x-workbench__component-title">
              {str(props.title) || source || t('workbench.list')}
            </div>
            {items.length === 0 ? (
              <div className="ai00-x-workbench__muted">{t('workbench.emptyList')}</div>
            ) : (
              <ul className="ai00-x-workbench__list">
                {items.map((item, i) => (
                  <li key={i}>{typeof item === 'string' ? item : JSON.stringify(item)}</li>
                ))}
              </ul>
            )}
          </div>
        );
      }
      case 'editor': {
        const field = str(props.field) || 'content';
        return (
          <div key={key} className="ai00-x-workbench__component">
            <div className="ai00-x-workbench__component-title">
              {str(props.title) || field}
            </div>
            <textarea
              className="ai00-x-workbench__textarea"
              rows={8}
              value={String(project?.data[field] ?? '')}
              onChange={(e) => updateData(field, e.target.value)}
            />
          </div>
        );
      }
      case 'form': {
        const declared = Array.isArray(props.fields)
          ? (props.fields as Array<Record<string, unknown>>)
          : Object.keys(project?.data ?? {}).map((name) => ({ name, label: name }));
        return (
          <div key={key} className="ai00-x-workbench__component">
            {declared.map((f, fi) => {
              const name = String(f.name ?? `field_${fi}`);
              const label = String(f.label ?? name);
              return (
                <label key={name} className="ai00-x-workbench__field">
                  <span>{label}</span>
                  <Input
                    value={String(project?.data[name] ?? '')}
                    onChange={(e) => updateData(name, e.target.value)}
                  />
                </label>
              );
            })}
          </div>
        );
      }
      case 'preview': {
        const field = str(props.field);
        const text = field
          ? String(project?.data[field] ?? '')
          : JSON.stringify(project?.data ?? {}, null, 2);
        return (
          <div key={key} className="ai00-x-workbench__component">
            <div className="ai00-x-workbench__component-title">
              {str(props.title) || t('workbench.preview')}
            </div>
            <pre className="ai00-x-workbench__preview">{text}</pre>
          </div>
        );
      }
      case 'markdown': {
        const field = str(props.field) || 'content';
        return (
          <div key={key} className="ai00-x-workbench__component">
            <div className="ai00-x-workbench__component-title">
              {str(props.title) || t('workbench.markdown')}
            </div>
            <pre className="ai00-x-workbench__preview">
              {String(project?.data[field] ?? '')}
            </pre>
          </div>
        );
      }
      case 'detail': {
        return (
          <div key={key} className="ai00-x-workbench__component">
            <div className="ai00-x-workbench__component-title">
              {str(props.title) || t('workbench.detail')}
            </div>
            <dl className="ai00-x-workbench__detail">
              {Object.entries(project?.data ?? {}).map(([k, v]) => (
                <React.Fragment key={k}>
                  <dt>{k}</dt>
                  <dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
                </React.Fragment>
              ))}
            </dl>
          </div>
        );
      }
      case 'toolbar': {
        return (
          <div key={key} className="ai00-x-workbench__component">
            <div className="ai00-x-workbench__toolbar">
              {actions.map((action) => (
                <Button
                  key={action.id}
                  variant="secondary"
                  size="small"
                  disabled={busy !== null}
                  onClick={() => handleAction(action)}
                >
                  {action.label || action.id}
                </Button>
              ))}
            </div>
          </div>
        );
      }
      case 'sidebar': {
        return (
          <div key={key} className="ai00-x-workbench__component ai00-x-workbench__muted">
            {str(props.title) || t('workbench.sidebar')}
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${pluginName} · ${declaration?.title ?? t('workbench.title')}`}
      size="large"
    >
      <div className="ai00-x-workbench">
        {error && <div className="ai00-x-workbench__error">{error}</div>}
        {notice && <div className="ai00-x-workbench__notice">{notice}</div>}

        <div className="ai00-x-workbench__bar">
          <div className="ai00-x-workbench__projects">
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`ai00-x-plugins-scene__chip${project?.id === p.id ? ' is-active' : ''}`}
                onClick={() => handleSelectProject(p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="ai00-x-workbench__bar-actions">
            <Input
              placeholder={t('workbench.newProjectPlaceholder')}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <Button
              variant="secondary"
              size="small"
              disabled={busy !== null}
              onClick={handleCreate}
            >
              {t('workbench.newProject')}
            </Button>
            {project && (
              <Button
                variant="secondary"
                size="small"
                disabled={busy !== null}
                onClick={() => void handleSave()}
              >
                {t('workbench.save')}
              </Button>
            )}
          </div>
        </div>

        {!project ? (
          <div className="ai00-x-workbench__empty">
            <p>{t('workbench.emptyProject')}</p>
            {declaration?.starterPrompts?.length ? (
              <ul className="ai00-x-workbench__list">
                {declaration.starterPrompts.map((prompt, i) => (
                  <li key={i}>{prompt}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <>
            {declaration && declaration.pages.length > 1 && (
              <div className="ai00-x-workbench__pages">
                {declaration.pages.map((page) => (
                  <button
                    key={page.id}
                    type="button"
                    className={`ai00-x-plugins-scene__chip${activePage?.id === page.id ? ' is-active' : ''}`}
                    onClick={() => setActivePageId(page.id)}
                  >
                    {page.title}
                  </button>
                ))}
              </div>
            )}
            <div className="ai00-x-workbench__layout">
              {activePage?.layout.map((comp, idx) => renderComponent(comp, idx))}
            </div>
            {!hasToolbar && actions.length > 0 && (
              <div className="ai00-x-workbench__toolbar">
                {actions.map((action) => (
                  <Button
                    key={action.id}
                    variant="secondary"
                    size="small"
                    disabled={busy !== null}
                    onClick={() => handleAction(action)}
                  >
                    {action.label || action.id}
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
};

export default DeclarativeWorkbench;
