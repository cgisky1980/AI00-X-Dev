import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ConfigPageContent,
  ConfigPageHeader,
  ConfigPageLayout,
  ConfigPageSection,
  ConfigPageRow,
} from './common';
import { Switch } from '@/component-library';
import { configAPI } from '@/infrastructure/api';
import { wallpaperAPI, type WallpaperProject } from '@/infrastructure/api/service-api/WallpaperAPI';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { Paintbrush } from 'lucide-react';
import { EMBEDDED_SERVER_PORT, LOCAL_HOST } from '@/infrastructure/config/constants';
import { LAYOUT_PREF_KEY, parseLayoutPreference, type LayoutPreference } from '@/tools/desktopLayout';
import './SmartDesktopConfig.scss';

type BgSlot =
  | { type: 'default'; config: Record<string, unknown> }
  | { type: 'web'; config: { src: string } };

interface BackgroundConfig {
  mode: 'single' | 'per-monitor';
  default: BgSlot;
  monitors?: Record<number, BgSlot>;
}

/** Per-monitor edit state */
interface MonitorEditState {
  webSrc: string;
  expanded: boolean;
}

/** Empty src means the built-in default background (never persist an empty web iframe). */
function slotFromState(state: Partial<MonitorEditState>): BgSlot {
  const src = (state.webSrc ?? '').trim();
  return src ? { type: 'web', config: { src } } : { type: 'default', config: {} };
}

function stateFromSlot(slot: { type?: string; config?: Record<string, unknown> }): Partial<MonitorEditState> {
  const src = slot?.type === 'web' ? String(slot.config?.src ?? '') : '';
  return { webSrc: src };
}

const DOCK_ENABLED_PREF_KEY = 'desktop.dock.enabled';
const DOCK_APPEARANCE_PREF_KEY = 'desktop.dock.appearance';
const DOCK_PINNED_PREF_KEY = 'desktop.dock.pinned';
const DOCK_HIDE_TASKBAR_PREF_KEY = 'desktop.dock.hideTaskbar';

interface DockAppearancePref {
  iconScale: 'compact' | 'standard' | 'large';
  autoHide: boolean;
  magnify: boolean;
  showLauncher: boolean;
}

const DEFAULT_DOCK_APPEARANCE: DockAppearancePref = {
  iconScale: 'standard',
  autoHide: true,
  magnify: true,
  showLauncher: true,
};

function parseDockAppearance(raw: string | null): DockAppearancePref {
  if (!raw) return DEFAULT_DOCK_APPEARANCE;
  try {
    const data = JSON.parse(raw) as Partial<DockAppearancePref> | null;
    if (!data || typeof data !== 'object') return DEFAULT_DOCK_APPEARANCE;
    return {
      iconScale:
        data.iconScale === 'compact' || data.iconScale === 'large' ? data.iconScale : 'standard',
      autoHide: data.autoHide !== false,
      magnify: data.magnify !== false,
      showLauncher: data.showLauncher !== false,
    };
  } catch {
    return DEFAULT_DOCK_APPEARANCE;
  }
}


const SmartDesktopConfig: React.FC = () => {
  const { t } = useTranslation('settings/basics');
  const [underlayEnabled, setUnderlayEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [publishedWallpapers, setPublishedWallpapers] = useState<WallpaperProject[]>([]);
  /** Keep unrelated underlay fields (mode/grid_columns/grid_rows/...) when saving. */
  const underlayBaseRef = useRef<Record<string, unknown>>({});
  /** Windows 专属 Dock 底栏开关与外观（UI 偏好 KV，overlay 层监听 kv_changed 即时生效）。 */
  const [dockSupported, setDockSupported] = useState(false);
  const [dockEnabled, setDockEnabled] = useState(true);
  const [dockAppearance, setDockAppearance] = useState<DockAppearancePref>(DEFAULT_DOCK_APPEARANCE);
  const [dockPinnedCount, setDockPinnedCount] = useState(0);
  const [dockHideTaskbar, setDockHideTaskbar] = useState(true);
  /** 桌面布局偏好（desktop.dock.layout，v1）：原布局 legacy / 侧栏 side。 */
  const [layoutPref, setLayoutPref] = useState<LayoutPreference>(() => parseLayoutPreference(null));

  // Single / default background state
  const [bgMode, setBgMode] = useState<'single' | 'per-monitor'>('single');
  const [webSrc, setWebSrc] = useState('');

  // Per-monitor state
  const [monitorList, setMonitorList] = useState<{ id: number; x: number; y: number; w: number; h: number; primary: boolean }[]>([]);
  const [monitorEdits, setMonitorEdits] = useState<Record<number, MonitorEditState>>({});

  const buildDefaultSlot = useCallback((): BgSlot => {
    return slotFromState({ webSrc });
  }, [webSrc]);

  const buildBgConfig = useCallback((): BackgroundConfig => {
    const cfg: BackgroundConfig = { mode: bgMode, default: buildDefaultSlot() };
    if (bgMode === 'per-monitor') {
      cfg.monitors = {};
      for (const [idStr, edit] of Object.entries(monitorEdits)) {
        cfg.monitors[parseInt(idStr, 10)] = slotFromState(edit);
      }
    }
    return cfg;
  }, [bgMode, buildDefaultSlot, monitorEdits]);

  const loadConfig = useCallback(async () => {
    try {
      const raw = await configAPI.getConfig('underlay');
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === 'object') {
          underlayBaseRef.current = parsed as Record<string, unknown>;
        }
        setUnderlayEnabled(parsed?.enabled ?? false);

        const bg = parsed?.background as BackgroundConfig | undefined;
        if (bg) {
          const isPerMonitor = bg.mode === 'per-monitor';
          setBgMode(isPerMonitor ? 'per-monitor' : 'single');
          const defState = stateFromSlot((bg.default ?? { type: 'default', config: {} }) as { type?: string; config?: Record<string, unknown> });
          setWebSrc(defState.webSrc ?? '');

          // Load per-monitor state
          if (bg.monitors) {
            const edits: Record<number, MonitorEditState> = {};
            for (const [idStr, slot] of Object.entries(bg.monitors)) {
              const id = parseInt(idStr, 10);
              const slotState = stateFromSlot(slot);
              edits[id] = {
                webSrc: slotState.webSrc ?? '',
                expanded: false,
              };
            }
            setMonitorEdits(edits);
          }

          // If per-monitor mode, also load the monitor list so the UI renders correctly
          if (isPerMonitor) {
            try {
              const list = await invoke<{ id: number; x: number; y: number; width: number; height: number; isPrimary: boolean }[]>('get_monitors');
              if (list && list.length > 0) {
                setMonitorList(list.map(m => ({ id: m.id, x: m.x, y: m.y, w: m.width, h: m.height, primary: m.isPrimary })));
              }
            } catch {
              // Monitor detection failed, per-monitor UI may not show
            }
          }
        }
      }
    } catch (e) {
      console.warn('Failed to load underlay config:', e);
    } finally {
      setIsLoading(false);
    }

    // Load published wallpapers list
    try {
      const projects = await wallpaperAPI.listProjects();
      setPublishedWallpapers(projects || []);
    } catch {
      setPublishedWallpapers([]);
    }
  }, []);

  // Load monitors when switching to per-monitor mode
  const loadMonitors = useCallback(async () => {
    try {
      const list = await invoke<{ id: number; x: number; y: number; width: number; height: number; isPrimary: boolean }[]>('get_monitors');
      if (list && list.length > 0) {
        setMonitorList(list.map(m => ({ id: m.id, x: m.x, y: m.y, w: m.width, h: m.height, primary: m.isPrimary })));
        setMonitorEdits(prev => {
          const next = { ...prev };
          for (const m of list) {
            if (!next[m.id]) {
              next[m.id] = { webSrc, expanded: false };
            }
          }
          return next;
        });
      }
    } catch {
      // fallback
    }
  }, [webSrc]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  // Windows 专属 Dock：读取开关 / 外观 / 固定应用偏好（未设置时默认开启）
  useEffect(() => {
    const isWindows = typeof navigator?.platform === 'string' && /WIN/i.test(navigator.platform);
    setDockSupported(isWindows);
    if (!isWindows) return;
    invoke<string | null>('pref_get', { key: DOCK_ENABLED_PREF_KEY })
      .then((raw) => {
        if (raw !== null && raw !== undefined) {
          setDockEnabled(raw !== '0' && raw !== 'false');
        }
      })
      .catch(() => {});
    invoke<string | null>('pref_get', { key: DOCK_APPEARANCE_PREF_KEY })
      .then((raw) => setDockAppearance(parseDockAppearance(raw)))
      .catch(() => {});
    invoke<string | null>('pref_get', { key: DOCK_PINNED_PREF_KEY })
      .then((raw) => {
        try {
          const list: unknown = raw ? JSON.parse(raw) : []
          setDockPinnedCount(Array.isArray(list) ? list.length : 0)
        } catch {
          setDockPinnedCount(0)
        }
      })
      .catch(() => {});
    invoke<string | null>('pref_get', { key: DOCK_HIDE_TASKBAR_PREF_KEY })
      .then((raw) => {
        if (raw !== null && raw !== undefined) {
          setDockHideTaskbar(raw !== '0' && raw !== 'false');
        }
      })
      .catch(() => {});
    invoke<string | null>('pref_get', { key: LAYOUT_PREF_KEY })
      .then((raw) => setLayoutPref(parseLayoutPreference(raw)))
      .catch(() => {});
  }, []);

  const saveLayoutPref = useCallback(async (patch: Partial<LayoutPreference>) => {
    const previous = layoutPref;
    const next: LayoutPreference = { ...layoutPref, ...patch, version: 1 };
    setLayoutPref(next);
    try {
      await invoke('pref_set', { key: LAYOUT_PREF_KEY, value: JSON.stringify(next) });
    } catch (err) {
      console.error('Failed to save dock layout:', err);
      setLayoutPref(previous);
    }
  }, [layoutPref]);

  const handleDockToggle = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const enabled = e.target.checked;
    setDockEnabled(enabled);
    try {
      await invoke('pref_set', { key: DOCK_ENABLED_PREF_KEY, value: enabled ? '1' : '0' });
    } catch (err) {
      console.error('Failed to toggle dock:', err);
      setDockEnabled(!enabled);
    }
  }, []);

  const saveDockAppearance = useCallback(async (next: DockAppearancePref) => {
    setDockAppearance(next);
    try {
      await invoke('pref_set', { key: DOCK_APPEARANCE_PREF_KEY, value: JSON.stringify(next) });
    } catch (err) {
      console.error('Failed to save dock appearance:', err);
    }
  }, []);

  const handleDockAppearanceChange = useCallback((patch: Partial<DockAppearancePref>) => {
    void saveDockAppearance({ ...dockAppearance, ...patch });
  }, [dockAppearance, saveDockAppearance]);

  const handleClearDockPinned = useCallback(async () => {
    try {
      await invoke('pref_set', { key: DOCK_PINNED_PREF_KEY, value: '[]' });
      setDockPinnedCount(0);
    } catch (err) {
      console.error('Failed to clear dock pinned:', err);
    }
  }, []);

  const handleDockHideTaskbarToggle = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const hidden = e.target.checked;
    setDockHideTaskbar(hidden);
    try {
      await invoke('pref_set', { key: DOCK_HIDE_TASKBAR_PREF_KEY, value: hidden ? '1' : '0' });
    } catch (err) {
      console.error('Failed to toggle dock hide taskbar:', err);
      setDockHideTaskbar(!hidden);
    }
  }, []);

  const syncBackground = useCallback(async (enabled: boolean, cfg: BackgroundConfig) => {
    try {
      const nextUnderlay = { ...underlayBaseRef.current, enabled, background: cfg };
      await configAPI.setConfig('underlay', nextUnderlay);
      underlayBaseRef.current = nextUnderlay;
      try {
        await emit('underlay_background_change', cfg);
      } catch {
        // underlay may not be open
      }
    } catch (err) {
      console.error('Failed to sync background config:', err);
    }
  }, []);

  const doSync = useCallback(async () => {
    await syncBackground(underlayEnabled, buildBgConfig());
  }, [underlayEnabled, buildBgConfig, syncBackground]);

  /** Sync with an explicit new webSrc value (avoids stale state from async setState). */
  const doSyncWithValue = useCallback(async (newSrc: string) => {
    const cfg: BackgroundConfig = {
      mode: bgMode,
      default: slotFromState({ webSrc: newSrc }),
    };
    if (bgMode === 'per-monitor') {
      cfg.monitors = {};
      for (const [idStr, edit] of Object.entries(monitorEdits)) {
        cfg.monitors[parseInt(idStr, 10)] = slotFromState(edit);
      }
    }
    await syncBackground(underlayEnabled, cfg);
  }, [underlayEnabled, bgMode, monitorEdits, syncBackground]);

  const handleToggle = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const enabled = e.target.checked;
    try {
      setUnderlayEnabled(enabled);
      await syncBackground(enabled, buildBgConfig());
      if (enabled) {
        await invoke('open_underlay_force');
      } else {
        await invoke('close_underlay');
      }
    } catch (err) {
      console.error('Failed to toggle underlay:', err);
      setUnderlayEnabled(!enabled);
    }
  }, [buildBgConfig, syncBackground]);

  const handleModeChange = useCallback(async (mode: 'single' | 'per-monitor') => {
    setBgMode(mode);
    if (mode === 'per-monitor') {
      await loadMonitors();
    }
    setTimeout(async () => {
      const cfg = buildBgConfig();
      cfg.mode = mode;
      await syncBackground(underlayEnabled, cfg);
    }, 0);
  }, [loadMonitors, syncBackground, underlayEnabled, buildBgConfig]);

  const handleMonitorFieldChange = useCallback((monitorId: number, field: string, value: string) => {
    setMonitorEdits(prev => ({
      ...prev,
      [monitorId]: { ...prev[monitorId], [field]: value },
    }));
  }, []);

  const toggleMonitorExpand = useCallback((monitorId: number) => {
    setMonitorEdits(prev => ({
      ...prev,
      [monitorId]: { ...prev[monitorId], expanded: !prev[monitorId]?.expanded },
    }));
  }, []);

  const inputStyle: React.CSSProperties = {
    padding: '4px 8px', borderRadius: '4px', width: '100%',
    background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)',
  };
  const selectStyle: React.CSSProperties = {
    padding: '4px 8px', borderRadius: '4px', background: 'var(--background)', color: 'var(--foreground)',
  };

  /** Render the wallpaper source selector: default background + published packages + custom URL */
  const renderWallpaperSource = (
    currentSrc: string,
    onChange: (value: string) => void,
    onBlur: () => void,
    /** Direct sync with explicit value — avoids stale React state. */
    onSyncValue: (newSrc: string) => void,
  ) => {
    const publishedUrl = (id: string) => `http://${LOCAL_HOST}:${EMBEDDED_SERVER_PORT}/wallpapers/projects/${id}/index.html`;
    const isPublished = publishedWallpapers.some(wp => publishedUrl(wp.id) === currentSrc);
    const selectValue = currentSrc && !isPublished ? '__custom__' : currentSrc;

    return (
      <>
        {/* Published wallpaper packages */}
        <ConfigPageRow label={t('smartDesktop.background.selectWallpaper', { defaultValue: 'Wallpaper Package' })} align="center">
          <select
            value={selectValue}
            onChange={e => {
              const value = e.target.value;
              if (value === '__custom__') return;
              onChange(value);
              onSyncValue(value);
            }}
            disabled={isLoading}
            style={{ ...selectStyle, width: '100%' }}
          >
            <option value="">{t('smartDesktop.background.defaultBackground', { defaultValue: 'Default Background' })}</option>
            {publishedWallpapers.map(wp => (
              <option key={wp.id} value={publishedUrl(wp.id)}>
                {wp.name}
              </option>
            ))}
            {currentSrc && !isPublished && (
              <option value="__custom__">{t('smartDesktop.background.customUrl', { defaultValue: 'Custom URL' })}</option>
            )}
          </select>
        </ConfigPageRow>

        {/* Custom URL */}
        <ConfigPageRow label={t('smartDesktop.background.customUrl', { defaultValue: 'Custom URL' })}>
          <input
            type="text"
            value={currentSrc}
            onChange={e => onChange(e.target.value)}
            onBlur={onBlur}
            disabled={isLoading}
            placeholder="https://example.com/wallpaper.html"
            style={inputStyle}
          />
        </ConfigPageRow>
      </>
    );
  };

  return (
    <ConfigPageLayout className="ai00-x-smart-desktop-config">
      <ConfigPageHeader title={t('smartDesktop.title')} subtitle={t('smartDesktop.subtitle')} />
      <ConfigPageContent className="ai00-x-smart-desktop-config__content">

        {/* --- Enable toggle --- */}
        <ConfigPageSection title={t('smartDesktop.underlay.title')} description={t('smartDesktop.underlay.description')}>
          <ConfigPageRow label={t('smartDesktop.underlay.enabled')} description={t('smartDesktop.underlay.enabledHint')} align="center">
            <Switch checked={underlayEnabled} onChange={handleToggle} disabled={isLoading} />
          </ConfigPageRow>
        </ConfigPageSection>

        {/* --- Windows 专属 Dock 底栏 --- */}
        {dockSupported && (
          <ConfigPageSection title={t('smartDesktop.dock.title')} description={t('smartDesktop.dock.description')}>
            <ConfigPageRow label={t('smartDesktop.dock.enabled')} description={t('smartDesktop.dock.enabledHint')} align="center">
              <Switch checked={dockEnabled} onChange={handleDockToggle} disabled={isLoading} />
            </ConfigPageRow>
            {dockEnabled && (
              <>
                <ConfigPageRow
                  label={t('smartDesktop.dock.layout', { defaultValue: '桌面布局' })}
                  description={t('smartDesktop.dock.layoutHint', { defaultValue: '只把中间的固定应用和运行窗口移到侧边。左下角的开始与搜索、右下角的托盘与时间保留原位，底部中央留给灵动岛。' })}
                  align="center"
                >
                  <select
                    value={layoutPref.layout}
                    onChange={e => void saveLayoutPref({ layout: e.target.value as LayoutPreference['layout'] })}
                    disabled={isLoading}
                    style={selectStyle}
                  >
                    <option value="legacy">{t('smartDesktop.dock.layoutLegacy', { defaultValue: '原布局（底部横栏）' })}</option>
                    <option value="side">{t('smartDesktop.dock.layoutSide', { defaultValue: '仅应用移至侧边' })}</option>
                  </select>
                </ConfigPageRow>
                {layoutPref.layout === 'side' && (
                  <>
                    <ConfigPageRow
                      label={t('smartDesktop.dock.sideEdge', { defaultValue: '应用栏位置' })}
                      description={t('smartDesktop.dock.sideEdgeHint', { defaultValue: '应用栏可放在左侧或右侧，窗口预览向屏内展开。控制中心仍在右下角。' })}
                      align="center"
                    >
                      <select
                        value={layoutPref.edge}
                        onChange={e => void saveLayoutPref({ edge: e.target.value as LayoutPreference['edge'] })}
                        disabled={isLoading}
                        style={selectStyle}
                      >
                        <option value="left">{t('smartDesktop.dock.sideLeft', { defaultValue: '左侧' })}</option>
                        <option value="right">{t('smartDesktop.dock.sideRight', { defaultValue: '右侧' })}</option>
                      </select>
                    </ConfigPageRow>
                    <ConfigPageRow
                      label={t('smartDesktop.dock.sideMode', { defaultValue: '显示模式' })}
                      description={t('smartDesktop.dock.sideModeHint', { defaultValue: '常驻会预留侧栏条带；智能在最大化/全屏时隐藏；贴边隐藏仅贴边唤出。三者全屏时均让位' })}
                      align="center"
                    >
                      <select
                        value={layoutPref.mode}
                        onChange={e => void saveLayoutPref({ mode: e.target.value as LayoutPreference['mode'] })}
                        disabled={isLoading}
                        style={selectStyle}
                      >
                        <option value="always">{t('smartDesktop.dock.sideModeAlways', { defaultValue: '常驻' })}</option>
                        <option value="smart">{t('smartDesktop.dock.sideModeSmart', { defaultValue: '智能隐藏' })}</option>
                        <option value="edge">{t('smartDesktop.dock.sideModeEdge', { defaultValue: '贴边隐藏' })}</option>
                      </select>
                    </ConfigPageRow>
                  </>
                )}
                <ConfigPageRow label={t('smartDesktop.dock.hideTaskbar')} description={t('smartDesktop.dock.hideTaskbarHint')} align="center">
                  <Switch checked={dockHideTaskbar} onChange={handleDockHideTaskbarToggle} disabled={isLoading} />
                </ConfigPageRow>
                <ConfigPageRow label={t('smartDesktop.dock.iconScale')} description={t('smartDesktop.dock.iconScaleHint')} align="center">
                  <select
                    value={dockAppearance.iconScale}
                    onChange={e => handleDockAppearanceChange({ iconScale: e.target.value as DockAppearancePref['iconScale'] })}
                    disabled={isLoading}
                    style={selectStyle}
                  >
                    <option value="compact">{t('smartDesktop.dock.iconScaleCompact')}</option>
                    <option value="standard">{t('smartDesktop.dock.iconScaleStandard')}</option>
                    <option value="large">{t('smartDesktop.dock.iconScaleLarge')}</option>
                  </select>
                </ConfigPageRow>
                <ConfigPageRow label={t('smartDesktop.dock.autoHide')} description={t('smartDesktop.dock.autoHideHint')} align="center">
                  <Switch checked={dockAppearance.autoHide} onChange={e => handleDockAppearanceChange({ autoHide: e.target.checked })} disabled={isLoading} />
                </ConfigPageRow>
                <ConfigPageRow label={t('smartDesktop.dock.magnify')} description={t('smartDesktop.dock.magnifyHint')} align="center">
                  <Switch checked={dockAppearance.magnify} onChange={e => handleDockAppearanceChange({ magnify: e.target.checked })} disabled={isLoading} />
                </ConfigPageRow>
                <ConfigPageRow label={t('smartDesktop.dock.showLauncher')} description={t('smartDesktop.dock.showLauncherHint')} align="center">
                  <Switch checked={dockAppearance.showLauncher} onChange={e => handleDockAppearanceChange({ showLauncher: e.target.checked })} disabled={isLoading} />
                </ConfigPageRow>
                {dockPinnedCount > 0 && (
                  <ConfigPageRow
                    label={t('smartDesktop.dock.pinnedCount', { n: dockPinnedCount })}
                    description={t('smartDesktop.dock.pinnedHint')}
                    align="center"
                  >
                    <button
                      type="button"
                      onClick={handleClearDockPinned}
                      style={{ padding: '4px 10px', borderRadius: '4px', border: '1px solid var(--border)', background: 'var(--background)', color: 'var(--foreground)', cursor: 'pointer' }}
                    >
                      {t('smartDesktop.dock.clearPinned')}
                    </button>
                  </ConfigPageRow>
                )}
              </>
            )}
          </ConfigPageSection>
        )}

        {/* --- Background settings --- */}
        <ConfigPageSection title={t('smartDesktop.background.title')} description={t('smartDesktop.background.description')}>

          {/* AI Wallpaper entry hint */}
          <ConfigPageRow
            label={t('smartDesktop.background.aiCustom')}
            description={t('smartDesktop.background.aiCustomHint')}
            align="center"
          >
            <span className="ai00-x-smart-desktop-config__ai-hint" style={{ color: 'var(--muted-foreground)', fontSize: '13px' }}>
              <Paintbrush size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              {t('smartDesktop.background.aiNavHint')}
            </span>
          </ConfigPageRow>

          {/* Mode selector */}
          <ConfigPageRow label={t('smartDesktop.background.mode')} description={t('smartDesktop.background.modeHint')} align="center">
            <select value={bgMode} onChange={e => handleModeChange(e.target.value as 'single' | 'per-monitor')} disabled={isLoading} style={selectStyle}>
              <option value="single">{t('smartDesktop.background.modeSingle')}</option>
              <option value="per-monitor">{t('smartDesktop.background.modePerMonitor')}</option>
            </select>
          </ConfigPageRow>

          {/* Single mode: wallpaper source selector */}
          {bgMode === 'single' && (
            renderWallpaperSource(webSrc, (v) => setWebSrc(v), doSync, doSyncWithValue)
          )}

          {/* Per-monitor mode */}
          {bgMode === 'per-monitor' && (
            <div style={{ marginTop: '12px' }}>
              {monitorList.length === 0 && (
                <ConfigPageRow label={t('smartDesktop.background.monitorLabel', { id: '' })}>
                  <span style={{ color: 'var(--muted-foreground)', fontSize: '14px' }}>
                    {isLoading ? 'Loading...' : 'No monitor data available'}
                  </span>
                </ConfigPageRow>
              )}
              {monitorList.map(m => {
                const edit = monitorEdits[m.id];
                if (!edit) return null;
                return (
                  <div key={m.id} style={{ marginBottom: '8px', border: '1px solid var(--border)', borderRadius: '6px', padding: '8px' }}>
                    <ConfigPageRow
                      label={`${t('smartDesktop.background.monitorLabel', { id: m.id })}${m.primary ? ` (${t('smartDesktop.background.monitorPrimary')})` : ''}`}
                      description={`${m.w}x${m.h}  (${m.x}, ${m.y})`}
                      align="center"
                    >
                      <button
                        type="button"
                        onClick={() => toggleMonitorExpand(m.id)}
                        style={{ marginLeft: '8px', padding: '2px 8px', borderRadius: '4px', border: '1px solid var(--border)', background: 'var(--background)', color: 'var(--foreground)', cursor: 'pointer' }}
                      >
                        {edit.expanded ? '-' : '+'}
                      </button>
                    </ConfigPageRow>
                    {edit.expanded && (
                      <div style={{ paddingLeft: '16px' }}>
                        {renderWallpaperSource(
                          edit.webSrc,
                          (v) => handleMonitorFieldChange(m.id, 'webSrc', v),
                          doSync,
                          (newSrc) => {
                            // For per-monitor, update state and sync with explicit value
                            handleMonitorFieldChange(m.id, 'webSrc', newSrc);
                            const updatedEdits = { ...monitorEdits };
                            updatedEdits[m.id] = { ...updatedEdits[m.id], webSrc: newSrc };
                            const cfg: BackgroundConfig = {
                              mode: 'per-monitor',
                              default: buildDefaultSlot(),
                              monitors: {},
                            };
                            for (const [idStr, e] of Object.entries(updatedEdits)) {
                              if (cfg.monitors) {
                                cfg.monitors[parseInt(idStr, 10)] = slotFromState(e as any);
                              }
                            }
                            syncBackground(underlayEnabled, cfg);
                          },
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

        </ConfigPageSection>
      </ConfigPageContent>
    </ConfigPageLayout>
  );
};

export default SmartDesktopConfig;
