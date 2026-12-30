import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Puzzle,
  Trash2,
  RefreshCw,
  Plus,
  Github,
  FolderOpen,
  BookOpen,
  Search,
  Store,
} from 'lucide-react';
import {
  Badge,
  Button,
  ConfirmDialog,
  IconButton,
  Input,
  Modal,
  Switch,
  TabPane,
  Tabs,
} from '@/component-library';
import { isModuleHook, type PluginInfo } from '@ai00-x/shared';
import { useNotification } from '@/shared/notification-system';
import {
  getMarketItemDetail,
  inspectLocalMarketPackage,
  installMarketPlugin,
  listMarketCategories,
  listMarketItems,
  listMySubmissions,
  retryMySubmission,
  startSourceChallenge,
  submitMarketRelease,
  verifySource,
  withdrawMySubmission,
  type MarketCategory,
  type LocalInspectReport,
  type MarketChallenge,
  type MarketItem,
  type MarketItemDetail,
  type MarketSubmission,
} from '@/infrastructure/api/service-api/PluginMarketApi';
import { useInstalledPlugins } from './hooks/useInstalledPlugins';
import DeclarativeWorkbench from './DeclarativeWorkbench';
import './PluginsScene.scss';

type PluginsView = 'installed' | 'discover' | 'published';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const PluginsScene: React.FC = () => {
  const { t } = useTranslation('scenes/plugins');
  const notification = useNotification();
  const {
    plugins,
    loading,
    error,
    installing,
    loadPlugins,
    installLocal,
    installFromGithub,
    uninstallPlugin,
    setPluginEnabled,
  } = useInstalledPlugins();

  const [view, setView] = useState<PluginsView>('installed');
  const [githubSource, setGithubSource] = useState('');
  const [uninstallTarget, setUninstallTarget] = useState<PluginInfo | null>(null);

  // 发现市场
  const [categories, setCategories] = useState<MarketCategory[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>('');
  const [marketQuery, setMarketQuery] = useState('');
  const [marketItems, setMarketItems] = useState<MarketItem[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketItemDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [installingMarket, setInstallingMarket] = useState<string | null>(null);
  const [installedVersionByPlugin, setInstalledVersionByPlugin] = useState<Record<string, string>>({});
  const [permissionPrompt, setPermissionPrompt] = useState<{
    pluginId: string;
    version: string;
    permissions: string[];
  } | null>(null);

  // 我的发布
  const [submissions, setSubmissions] = useState<MarketSubmission[]>([]);
  const [submissionsLoading, setSubmissionsLoading] = useState(false);
  const [submissionsError, setSubmissionsError] = useState<string | null>(null);
  const [authorPluginId, setAuthorPluginId] = useState('');
  const [authorRepoUrl, setAuthorRepoUrl] = useState('');
  const [authorReleaseUrl, setAuthorReleaseUrl] = useState('');
  const [challenge, setChallenge] = useState<MarketChallenge | null>(null);
  const [authorBusy, setAuthorBusy] = useState<string | null>(null);
  const [inspectReport, setInspectReport] = useState<LocalInspectReport | null>(null);
  const [workbenchTarget, setWorkbenchTarget] = useState<{
    pluginId: string;
    name: string;
  } | null>(null);

  const loadMarket = useCallback(async (category: string, query: string) => {
    setMarketLoading(true);
    setMarketError(null);
    try {
      const res = await listMarketItems({
        category: category || undefined,
        q: query.trim() || undefined,
        limit: 30,
      });
      setMarketItems(res.items ?? []);
    } catch (err) {
      setMarketError(errorText(err));
      setMarketItems([]);
    } finally {
      setMarketLoading(false);
    }
  }, []);

  const loadSubmissions = useCallback(async () => {
    setSubmissionsLoading(true);
    setSubmissionsError(null);
    try {
      setSubmissions(await listMySubmissions());
    } catch (err) {
      setSubmissionsError(errorText(err));
    } finally {
      setSubmissionsLoading(false);
    }
  }, []);

  const loadCategories = useCallback(async () => {
    try {
      setCategories(await listMarketCategories());
    } catch {
      setCategories([]);
    }
  }, []);

  useEffect(() => {
    if (view === 'discover') {
      loadCategories();
      loadMarket(activeCategory, marketQuery);
    }
  }, [view, activeCategory, loadCategories, loadMarket, marketQuery]);

  useEffect(() => {
    if (view === 'published') {
      loadSubmissions();
    }
  }, [view, loadSubmissions]);

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const plugin of plugins) {
      map[plugin.manifest.id] = plugin.manifest.version;
    }
    setInstalledVersionByPlugin(map);
  }, [plugins]);

  const handleInstallLocal = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: t('install.selectPackage'),
        filters: [{ name: 'Ai00-X Plugin Package', extensions: ['a00pkg'] }],
      });
      if (!selected) return;
      await installLocal(selected as string);
      notification.success(t('messages.installSuccess'));
    } catch (err) {
      notification.error(t('messages.installFailed', { error: errorText(err) }));
    }
  };

  const handleInstallGithub = async () => {
    const source = githubSource.trim();
    if (!source) return;
    try {
      await installFromGithub(source);
      notification.success(t('messages.installSuccess'));
      setGithubSource('');
    } catch (err) {
      notification.error(t('messages.installFailed', { error: errorText(err) }));
    }
  };

  const handleToggle = async (plugin: PluginInfo, enabled: boolean) => {
    try {
      await setPluginEnabled(plugin.manifest.id, enabled);
    } catch (err) {
      notification.error(t('messages.toggleFailed', { error: errorText(err) }));
    }
  };

  const confirmUninstall = async () => {
    if (!uninstallTarget) return;
    const target = uninstallTarget;
    setUninstallTarget(null);
    try {
      await uninstallPlugin(target.manifest.id);
      notification.success(t('messages.uninstallSuccess', { name: target.manifest.name }));
    } catch (err) {
      notification.error(t('messages.uninstallFailed', { error: errorText(err) }));
    }
  };

  const openMarketDetail = async (pluginId: string) => {
    setDetailLoading(true);
    try {
      setDetail(await getMarketItemDetail(pluginId));
    } catch (err) {
      notification.error(t('market.detailFailed', { error: errorText(err) }));
    } finally {
      setDetailLoading(false);
    }
  };

  const handleMarketInstall = async (
    pluginId: string,
    version: string,
    acceptedPermissions: string[] = [],
  ) => {
    setInstallingMarket(`${pluginId}@${version}`);
    try {
      await installMarketPlugin(pluginId, version, acceptedPermissions);
      notification.success(t('messages.installSuccess'));
      await loadPlugins();
      setDetail(null);
    } catch (err) {
      const message = errorText(err);
      const marker = 'PERMISSION_CONFIRMATION_REQUIRED:';
      if (message.includes(marker)) {
        try {
          const permissions = JSON.parse(message.slice(message.indexOf(marker) + marker.length)) as string[];
          setPermissionPrompt({ pluginId, version, permissions });
        } catch {
          notification.error(t('market.installFailed', { error: message }));
        }
      } else {
        notification.error(t('market.installFailed', { error: message }));
      }
    } finally {
      setInstallingMarket(null);
    }
  };

  const confirmPermissionAndInstall = async () => {
    if (!permissionPrompt) return;
    const target = permissionPrompt;
    setPermissionPrompt(null);
    await handleMarketInstall(target.pluginId, target.version, target.permissions);
  };

  const handleChallenge = async () => {
    if (!authorPluginId.trim() || !authorRepoUrl.trim()) {
      notification.error(t('published.error.required'));
      return;
    }
    setAuthorBusy('challenge');
    try {
      const result = await startSourceChallenge(authorPluginId.trim(), authorRepoUrl.trim());
      setChallenge(result);
      if (result.alreadyVerified) {
        notification.success(t('published.messages.alreadyVerified'));
      }
    } catch (err) {
      notification.error(t('published.error.challengeFailed', { error: errorText(err) }));
    } finally {
      setAuthorBusy(null);
    }
  };

  const handleVerifyAndSubmit = async () => {
    if (!authorPluginId.trim() || !authorReleaseUrl.trim()) {
      notification.error(t('published.error.required'));
      return;
    }
    if (!challenge?.challenge) {
      notification.error(t('published.error.challengeFirst'));
      return;
    }
    setAuthorBusy('submit');
    try {
      await verifySource(authorPluginId.trim(), authorReleaseUrl.trim(), challenge.challenge);
      const submitted = await submitMarketRelease(authorReleaseUrl.trim());
      notification.success(
        t('published.messages.submitted', {
          id: submitted.submissionId,
          status: submitted.status,
        }),
      );
      setAuthorReleaseUrl('');
      setChallenge(null);
      await loadSubmissions();
    } catch (err) {
      notification.error(t('published.error.submitFailed', { error: errorText(err) }));
    } finally {
      setAuthorBusy(null);
    }
  };

  const handleWithdraw = async (id: number) => {
    setAuthorBusy(`withdraw-${id}`);
    try {
      await withdrawMySubmission(id);
      notification.success(t('published.messages.withdrawn'));
      await loadSubmissions();
    } catch (err) {
      notification.error(t('published.error.actionFailed', { error: errorText(err) }));
    } finally {
      setAuthorBusy(null);
    }
  };

  const handleInspectLocal = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: t('published.inspect.selectPackage'),
        filters: [{ name: 'Ai00-X Plugin Package', extensions: ['a00pkg'] }],
      });
      if (!selected) return;
      setAuthorBusy('inspect');
      const report = await inspectLocalMarketPackage(selected as string);
      setInspectReport(report);
      if (report.passed) {
        notification.success(t('published.inspect.passed'));
      } else {
        notification.error(t('published.inspect.failed'));
      }
    } catch (err) {
      notification.error(t('published.error.actionFailed', { error: errorText(err) }));
    } finally {
      setAuthorBusy(null);
    }
  };

  const handleRetry = async (id: number) => {
    setAuthorBusy(`retry-${id}`);
    try {
      await retryMySubmission(id);
      notification.success(t('published.messages.retried'));
      await loadSubmissions();
    } catch (err) {
      notification.error(t('published.error.actionFailed', { error: errorText(err) }));
    } finally {
      setAuthorBusy(null);
    }
  };

  const hasInjected = (plugin: PluginInfo) =>
    Object.values(plugin.manifest.hooks ?? {}).some(h => isModuleHook(h));

  const enabledCount = useMemo(() => plugins.filter(p => p.enabled).length, [plugins]);

  const renderInstalled = () => (
    <>
      <div className="ai00-x-plugins-scene__install">
        <Button variant="secondary" size="small" onClick={handleInstallLocal} disabled={installing}>
          <FolderOpen size={14} />
          {t('install.localButton')}
        </Button>
        <div className="ai00-x-plugins-scene__github">
          <Input
            placeholder={t('install.githubPlaceholder')}
            value={githubSource}
            onChange={(e) => setGithubSource(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleInstallGithub(); }}
            disabled={installing}
          />
          <Button
            variant="primary"
            size="small"
            onClick={handleInstallGithub}
            disabled={installing || !githubSource.trim()}
          >
            <Github size={14} />
            {installing ? t('install.installing') : t('install.githubButton')}
          </Button>
        </div>
        <IconButton
          variant="ghost"
          size="small"
          onClick={() => loadPlugins()}
          tooltip={t('install.refreshTooltip')}
        >
          <RefreshCw size={14} />
        </IconButton>
      </div>

      <div className="ai00-x-plugins-scene__body">
        {loading ? (
          <div className="ai00-x-plugins-scene__empty">{t('list.loading')}</div>
        ) : error ? (
          <div className="ai00-x-plugins-scene__empty ai00-x-plugins-scene__empty--error">
            {t('list.errorPrefix')}{error}
          </div>
        ) : plugins.length === 0 ? (
          <div className="ai00-x-plugins-scene__empty">
            <p>{t('list.empty')}</p>
            <Button variant="dashed" size="small" onClick={handleInstallLocal} disabled={installing}>
              <Plus size={14} />
              {t('install.localButton')}
            </Button>
          </div>
        ) : (
          <div className="ai00-x-plugins-scene__grid">
            {plugins.map(plugin => {
              const { manifest } = plugin;
              const hooks = Object.keys(manifest.hooks ?? {});
              return (
                <div
                  key={manifest.id}
                  className={`ai00-x-plugins-scene__card${plugin.enabled ? '' : ' is-disabled'}`}
                >
                  <div className="ai00-x-plugins-scene__card-head">
                    <div className="ai00-x-plugins-scene__card-name">{manifest.name}</div>
                    <Badge variant="info">v{manifest.version}</Badge>
                    {!plugin.enabled && <Badge variant="neutral">{t('list.disabled')}</Badge>}
                  </div>
                  <div className="ai00-x-plugins-scene__card-desc">
                    {manifest.description || manifest.id}
                  </div>
                  <div className="ai00-x-plugins-scene__card-hooks">
                    {hooks.map(h => (
                      <code key={h} className="ai00-x-plugins-scene__hook-tag">{h}</code>
                    ))}
                  </div>
                  <div className="ai00-x-plugins-scene__card-meta">
                    {manifest.author && <span>{manifest.author}</span>}
                    <span>
                      {' '}
                      · {t(`sources.${plugin.source || 'manual'}`)}
                    </span>
                  </div>
                  <div className="ai00-x-plugins-scene__card-actions">
                    {plugin.manifest.runtime === 'workbench-schema-v1' && plugin.source === 'market' && (
                      <Button
                        variant="secondary"
                        size="small"
                        onClick={() =>
                          setWorkbenchTarget({ pluginId: manifest.id, name: manifest.name })
                        }
                      >
                        {t('workbench.open')}
                      </Button>
                    )}
                    <Switch
                      size="small"
                      checked={plugin.enabled}
                      onChange={(e) => handleToggle(plugin, e.target.checked)}
                      aria-label={t('list.enabledLabel', { name: manifest.name })}
                    />
                    <IconButton
                      variant="ghost"
                      size="small"
                      className="ai00-x-plugins-scene__uninstall"
                      onClick={() => setUninstallTarget(plugin)}
                      tooltip={t('list.uninstallTooltip')}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );

  const renderDiscover = () => (
    <div className="ai00-x-plugins-scene__body">
      <div className="ai00-x-plugins-scene__market-toolbar">
        <div className="ai00-x-plugins-scene__market-search">
          <Search size={14} />
          <Input
            placeholder={t('market.searchPlaceholder')}
            value={marketQuery}
            onChange={(e) => setMarketQuery(e.target.value)}
          />
        </div>
        <div className="ai00-x-plugins-scene__chips">
          <button
            type="button"
            className={`ai00-x-plugins-scene__chip${activeCategory === '' ? ' is-active' : ''}`}
            onClick={() => setActiveCategory('')}
          >
            {t('market.allCategories')}
          </button>
          {categories.map(cat => (
            <button
              key={cat.id}
              type="button"
              className={`ai00-x-plugins-scene__chip${activeCategory === cat.id ? ' is-active' : ''}`}
              onClick={() => setActiveCategory(cat.id)}
            >
              {cat.name}
            </button>
          ))}
          <IconButton
            variant="ghost"
            size="small"
            onClick={() => loadMarket(activeCategory, marketQuery)}
            tooltip={t('install.refreshTooltip')}
          >
            <RefreshCw size={14} />
          </IconButton>
        </div>
      </div>

      {marketLoading ? (
        <div className="ai00-x-plugins-scene__empty">{t('market.loading')}</div>
      ) : marketError ? (
        <div className="ai00-x-plugins-scene__empty ai00-x-plugins-scene__empty--error">
          {t('market.errorPrefix')}{marketError}
        </div>
      ) : marketItems.length === 0 ? (
        <div className="ai00-x-plugins-scene__empty">{t('market.empty')}</div>
      ) : (
        <div className="ai00-x-plugins-scene__grid">
          {marketItems.map(item => {
            const installedVersion = installedVersionByPlugin[item.pluginId];
            return (
              <div key={item.pluginId} className="ai00-x-plugins-scene__card">
                <div className="ai00-x-plugins-scene__card-head">
                  <div className="ai00-x-plugins-scene__card-name">{item.title}</div>
                  <Badge variant="info">v{item.version}</Badge>
                  {item.beta && <Badge variant="warning">{t('market.betaBadge')}</Badge>}
                  {item.source === 'official' && <Badge variant="accent">{t('market.officialBadge')}</Badge>}
                </div>
                <div className="ai00-x-plugins-scene__card-desc">{item.summary || item.pluginId}</div>
                <div className="ai00-x-plugins-scene__card-hooks">
                  <code className="ai00-x-plugins-scene__hook-tag">{item.runtime}</code>
                  {item.permissions.slice(0, 4).map(p => (
                    <code key={p} className="ai00-x-plugins-scene__hook-tag">{p}</code>
                  ))}
                </div>
                <div className="ai00-x-plugins-scene__card-meta">
                  <span>{item.author || t('market.unknownAuthor')}</span>
                  <span> · {t('market.sizeLabel', { size: formatBytes(item.initialDownloadBytes) })}</span>
                  <span>
                    {' '}
                    ·{' '}
                    {item.source === 'official'
                      ? t('market.officialBadge')
                      : t('market.communityBadge')}
                  </span>
                  {item.optionalResources.length > 0 && (
                    <span>
                      {' '}
                      · {t('market.optionalResources', { count: item.optionalResources.length })}
                    </span>
                  )}
                  {installedVersion && (
                    <span> · {t('market.installedVersion', { version: installedVersion })}</span>
                  )}
                </div>
                <div className="ai00-x-plugins-scene__card-actions">
                  <Button variant="secondary" size="small" onClick={() => openMarketDetail(item.pluginId)}>
                    {t('market.detailButton')}
                  </Button>
                  <Button
                    variant="primary"
                    size="small"
                    disabled={installingMarket !== null}
                    onClick={() => handleMarketInstall(item.pluginId, item.version)}
                  >
                    {installingMarket === `${item.pluginId}@${item.version}`
                      ? t('install.installing')
                      : t('market.installButton')}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderPublished = () => (
    <div className="ai00-x-plugins-scene__body">
      <div className="ai00-x-plugins-scene__author-card">
        <h3>{t('published.title')}</h3>
        <p className="ai00-x-plugins-scene__modal-hint">{t('published.hint')}</p>
        <div className="ai00-x-plugins-scene__author-form">
          <Input
            placeholder={t('published.pluginIdPlaceholder')}
            value={authorPluginId}
            onChange={(e) => setAuthorPluginId(e.target.value)}
          />
          <Input
            placeholder={t('published.repoUrlPlaceholder')}
            value={authorRepoUrl}
            onChange={(e) => setAuthorRepoUrl(e.target.value)}
          />
          <Button variant="secondary" size="small" onClick={handleChallenge} disabled={authorBusy !== null}>
            {t('published.challengeButton')}
          </Button>
          <Button variant="secondary" size="small" onClick={handleInspectLocal} disabled={authorBusy !== null}>
            {t('published.inspect.button')}
          </Button>
        </div>
        {inspectReport && (
          <div className="ai00-x-plugins-scene__challenge">
            <p>
              <strong>{t('published.inspect.title')}</strong>：
              {inspectReport.passed ? t('published.inspect.passed') : t('published.inspect.failed')}
            </p>
            {inspectReport.errors.length > 0 && (
              <ul>
                {inspectReport.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            )}
            {inspectReport.passed && (
              <>
                <code className="ai00-x-plugins-scene__challenge-code">
                  {inspectReport.pluginId}@{inspectReport.version} · {inspectReport.expectedAssetName}
                </code>
                <p className="ai00-x-plugins-scene__modal-hint">{inspectReport.githubReleaseGuide}</p>
              </>
            )}
          </div>
        )}
        {challenge && !challenge.alreadyVerified && (
          <div className="ai00-x-plugins-scene__challenge">
            <p>{t('published.challengeReady', { repo: challenge.repoFullName })}</p>
            <code className="ai00-x-plugins-scene__challenge-code">{challenge.challenge}</code>
            <p className="ai00-x-plugins-scene__modal-hint">{challenge.instructions}</p>
          </div>
        )}
        <div className="ai00-x-plugins-scene__author-form">
          <Input
            placeholder={t('published.releaseUrlPlaceholder')}
            value={authorReleaseUrl}
            onChange={(e) => setAuthorReleaseUrl(e.target.value)}
          />
          <Button
            variant="primary"
            size="small"
            onClick={handleVerifyAndSubmit}
            disabled={authorBusy !== null || (!challenge && !!authorPluginId)}
          >
            {authorBusy === 'submit' ? t('published.submitting') : t('published.submitButton')}
          </Button>
        </div>
      </div>

      <div className="ai00-x-plugins-scene__submissions">
        <div className="ai00-x-plugins-scene__submissions-head">
          <h3>{t('published.mySubmissions')}</h3>
          <IconButton variant="ghost" size="small" onClick={loadSubmissions} tooltip={t('install.refreshTooltip')}>
            <RefreshCw size={14} />
          </IconButton>
        </div>
        {submissionsLoading ? (
          <div className="ai00-x-plugins-scene__empty">{t('market.loading')}</div>
        ) : submissionsError ? (
          <div className="ai00-x-plugins-scene__empty ai00-x-plugins-scene__empty--error">
            {submissionsError}
          </div>
        ) : submissions.length === 0 ? (
          <div className="ai00-x-plugins-scene__empty">{t('published.empty')}</div>
        ) : (
          submissions.map(s => (
            <div key={s.id} className="ai00-x-plugins-scene__submission-row">
              <div>
                <strong>{s.pluginId}</strong> v{s.version}{' '}
                <Badge variant={s.status === 'promoted' ? 'success' : s.status === 'needs_changes' || s.status === 'rejected' || s.status === 'fetch_failed' ? 'error' : 'info'}>
                  {s.status}
                </Badge>
                {s.statusMessage && <div className="ai00-x-plugins-scene__modal-hint">{s.statusMessage}</div>}
              </div>
              <div className="ai00-x-plugins-scene__submission-actions">
                {s.status === 'fetch_failed' && (
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={authorBusy !== null}
                    onClick={() => handleRetry(s.id)}
                  >
                    {t('published.retryButton')}
                  </Button>
                )}
                {['received', 'fetching', 'checking', 'pending_review', 'needs_changes', 'fetch_failed', 'rejected'].includes(s.status) && (
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={authorBusy !== null}
                    onClick={() => handleWithdraw(s.id)}
                  >
                    {t('published.withdrawButton')}
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <div className="ai00-x-plugins-scene">
      <div className="ai00-x-plugins-scene__header">
        <div className="ai00-x-plugins-scene__title">
          <Puzzle size={18} />
          <h2>{t('title')}</h2>
          {!loading && !error && view === 'installed' && (
            <span className="ai00-x-plugins-scene__count">
              {t('count', { total: plugins.length, enabled: enabledCount })}
            </span>
          )}
        </div>
        <Tabs
          type="pill"
          activeKey={view}
          onChange={key => setView(key as PluginsView)}
        >
          <TabPane tabKey="installed" label={t('tabs.installed')} />
          <TabPane tabKey="discover" label={t('tabs.discover')} />
          <TabPane tabKey="published" label={t('tabs.published')} />
        </Tabs>
      </div>

      {view === 'installed' && renderInstalled()}
      {view === 'discover' && renderDiscover()}
      {view === 'published' && renderPublished()}

      <div className="ai00-x-plugins-scene__footer">
        <BookOpen size={13} />
        <span>{t('footer.devGuide')}</span>
      </div>

      <Modal
        isOpen={detail !== null}
        onClose={() => setDetail(null)}
        title={detail?.item.title ?? t('market.detailTitle')}
        size="medium"
      >
        {detailLoading && <div>{t('market.loading')}</div>}
        {detail && (
          <div className="ai00-x-plugins-scene__detail">
            <div className="ai00-x-plugins-scene__detail-head">
              <Badge variant="info">v{detail.item.version}</Badge>
              {detail.item.beta && <Badge variant="warning">{t('market.betaBadge')}</Badge>}
              <span>{detail.item.author}</span>
              <span>{formatBytes(detail.item.initialDownloadBytes)}</span>
              <span>{detail.item.runtime}</span>
              <span>{detail.item.license}</span>
              {installedVersionByPlugin[detail.item.pluginId] &&
                detail.item.runtime === 'workbench-schema-v1' && (
                  <Button
                    variant="primary"
                    size="small"
                    onClick={() => {
                      setWorkbenchTarget({
                        pluginId: detail.item.pluginId,
                        name: detail.item.title,
                      });
                      setDetail(null);
                    }}
                  >
                    {t('workbench.open')}
                  </Button>
                )}
            </div>
            <p>{detail.descriptionMd || detail.item.summary}</p>
            <div className="ai00-x-plugins-scene__chips">
              {detail.item.permissions.map(p => (
                <code key={p} className="ai00-x-plugins-scene__hook-tag">{p}</code>
              ))}
            </div>
            {detail.item.repoUrl && (
              <p className="ai00-x-plugins-scene__modal-hint">
                <Store size={12} /> {detail.item.repoUrl}
              </p>
            )}
            {detail.item.optionalResources.length > 0 && (
              <div className="ai00-x-plugins-scene__detail-versions">
                <strong>{t('market.optionalResourcesTitle')}</strong>
                {detail.item.optionalResources.map((res, idx) => {
                  const label =
                    res && typeof res === 'object'
                      ? String(
                          (res as Record<string, unknown>).name ??
                            (res as Record<string, unknown>).id ??
                            'resource',
                        )
                      : String(res);
                  return (
                    <div key={idx} className="ai00-x-plugins-scene__submission-row">
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="ai00-x-plugins-scene__detail-versions">
              {detail.versions.map(v => (
                <div key={v.version} className="ai00-x-plugins-scene__submission-row">
                  <span>
                    v{v.version} · {formatBytes(v.size)} · {v.channels.join(' / ')}
                    {v.beta ? ` · ${t('market.betaBadge')}` : ''}
                  </span>
                  <Button
                    variant="primary"
                    size="small"
                    disabled={installingMarket !== null}
                    onClick={() => handleMarketInstall(detail.item.pluginId, v.version)}
                  >
                    {t('market.installButton')}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={permissionPrompt !== null}
        onClose={() => setPermissionPrompt(null)}
        title={t('market.permissionPromptTitle')}
      >
        <div className="ai00-x-plugins-scene__detail">
          <p>
            {t('market.permissionPromptDesc', {
              name: permissionPrompt ? `${permissionPrompt.pluginId}@${permissionPrompt.version}` : '',
            })}
          </p>
          <div className="ai00-x-plugins-scene__chips">
            {permissionPrompt?.permissions.map((p) => (
              <code key={p} className="ai00-x-plugins-scene__hook-tag">{p}</code>
            ))}
          </div>
          <div className="ai00-x-plugins-scene__author-form">
            <Button variant="secondary" size="small" onClick={() => setPermissionPrompt(null)}>
              {t('uninstallModal.cancel')}
            </Button>
            <Button variant="primary" size="small" onClick={confirmPermissionAndInstall}>
              {t('market.permissionConfirm')}
            </Button>
          </div>
        </div>
      </Modal>

      <DeclarativeWorkbench
        isOpen={workbenchTarget !== null}
        pluginId={workbenchTarget?.pluginId ?? ''}
        pluginName={workbenchTarget?.name ?? ''}
        onClose={() => setWorkbenchTarget(null)}
      />

      <ConfirmDialog
        isOpen={!!uninstallTarget}
        onClose={() => setUninstallTarget(null)}
        onConfirm={confirmUninstall}
        title={t('uninstallModal.title')}
        message={
          <>
            <p>{t('uninstallModal.message', { name: uninstallTarget?.manifest.name })}</p>
            <p className="ai00-x-plugins-scene__modal-hint">{t('uninstallModal.dataHint')}</p>
            {uninstallTarget && hasInjected(uninstallTarget) && (
              <p className="ai00-x-plugins-scene__modal-hint ai00-x-plugins-scene__modal-hint--warn">
                {t('uninstallModal.injectedWarning')}
              </p>
            )}
          </>
        }
        type="warning"
        confirmDanger
        confirmText={t('uninstallModal.confirm')}
        cancelText={t('uninstallModal.cancel')}
      />
    </div>
  );
};

export default PluginsScene;
