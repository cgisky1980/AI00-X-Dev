import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Switch } from '@/component-library';
import { ConfigPageRow, ConfigPageSection } from './common';
import './FluidCursorSettingsSection.scss';

type FluidPreset = 'mist' | 'skydive' | 'fluid' | 'obsidian' | 'invert' | 'custom';
type FluidCursorStyle = 'skydive' | 'classic' | 'osu' | 'dot' | 'paperplane' | 'lightning' | 'native';
type FluidTrailStyle = 'comet' | 'neon' | 'beads' | 'minimal' | 'fluid';
type FluidInvertMode = 'off' | 'color' | 'bw';

interface FluidCursorConfig {
  enabled: boolean;
  preset: FluidPreset;
  followSkin: boolean;
  skinAccent: string;
  skinInk: string;
  skinBg: string;
  skinMark: string;
  cursorStyle: FluidCursorStyle;
  trailStyle: FluidTrailStyle;
  morphAnimation: 'grow' | 'spin';
  invertMode: FluidInvertMode;
  hideSystemCursor: boolean;
  arrowSize: number;
  trailWidth: number;
  trailDurationMs: number;
  trailOpacity: number;
  arrowOpacity: number;
  glowStrength: number;
  glowWidth: number;
  shadowOpacity: number;
  shadowBlur: number;
  morphStartSpeed: number;
  morphFullSpeed: number;
  morphInMs: number;
  morphOutMs: number;
  maxTrailNodes: number;
  enableTrail: boolean;
  enableMorph: boolean;
  rainbowCursor: boolean;
  breathingEffect: boolean;
  speedColors: boolean;
  slashEffect: boolean;
  sparkParticles: boolean;
  physicsMotionBlur: boolean;
  clickPulse: boolean;
  shakeToLocate: boolean;
  shakeMaxScale: number;
  autoHideDelaySec: number;
  customColor: string;
  customAccent: string;
  customTrailColor: string;
}

interface FluidCursorStatus {
  supported: boolean;
  active: boolean;
  cursorReplaced?: boolean;
  detectedShape?: number;
}

const FLUID_PRESETS: FluidPreset[] = ['invert', 'skydive', 'mist', 'fluid', 'obsidian'];
const FLUID_CURSOR_STYLES: FluidCursorStyle[] = ['skydive', 'classic', 'osu', 'dot', 'paperplane', 'lightning', 'native'];
const FLUID_TRAIL_STYLES: FluidTrailStyle[] = ['comet', 'neon', 'beads', 'minimal', 'fluid'];
const FLUID_INVERT_MODES: FluidInvertMode[] = ['color', 'bw', 'off'];

/**
 * Windows 专属流体光标（Rust 原生复刻 FluidCursor）设置分区。
 * 渲染于「设置 · 鼠标特效」页；非 Windows 或后端命令不可用时静默不渲染。
 */
const FluidCursorSettingsSection: React.FC = () => {
  const { t } = useTranslation('settings/basics');
  const [supported, setSupported] = useState(false);
  const [config, setConfig] = useState<FluidCursorConfig | null>(null);
  const [active, setActive] = useState(false);
  const configRef = useRef<FluidCursorConfig | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const isWindows = typeof navigator?.platform === 'string' && /WIN/i.test(navigator.platform);
    if (!isWindows) return;
    let cancelled = false;
    invoke<FluidCursorConfig>('fluid_cursor_get_config')
      .then((cfg) => {
        if (cancelled || !cfg || typeof cfg.enabled !== 'boolean') return;
        setSupported(true);
        configRef.current = cfg;
        setConfig(cfg);
        return invoke<FluidCursorStatus>('fluid_cursor_status');
      })
      .then((status) => {
        if (!cancelled && status) setActive(Boolean(status.active));
      })
      .catch(() => {
        // 旧版本后端或非 Windows：不显示该分区
      });
    return () => {
      cancelled = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, []);

  /** 即时更新本地状态并防抖持久化（滑块连续拖动只提交最后一次）。 */
  const queueConfig = useCallback((patch: Partial<FluidCursorConfig>) => {
    const current = configRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    configRef.current = next;
    setConfig(next);
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void (async () => {
        try {
          const saved = await invoke<FluidCursorConfig>('fluid_cursor_set_config', { config: next });
          configRef.current = saved;
          setConfig(saved);
          const status = await invoke<FluidCursorStatus>('fluid_cursor_status');
          setActive(Boolean(status?.active));
        } catch (err) {
          console.error('Failed to save fluid cursor config:', err);
        }
      })();
    }, 120);
  }, []);

  const applyPreset = useCallback(async (preset: FluidPreset) => {
    try {
      const saved = await invoke<FluidCursorConfig>('fluid_cursor_apply_preset', { preset });
      configRef.current = saved;
      setConfig(saved);
    } catch (err) {
      console.error('Failed to apply fluid cursor preset:', err);
    }
  }, []);

  const renderRange = (
    labelKey: string,
    field: keyof FluidCursorConfig,
    min: number,
    max: number,
    step: number,
    digits = 0,
  ) => {
    if (!config) return null;
    const raw = config[field];
    const value = typeof raw === 'number' ? raw : min;
    return (
      <ConfigPageRow label={t(labelKey)}>
        <div className="ai00-x-fluid-cursor-settings__range">
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => queueConfig({ [field]: Number(e.target.value) } as Partial<FluidCursorConfig>)}
          />
          <span className="ai00-x-fluid-cursor-settings__range-value">{value.toFixed(digits)}</span>
        </div>
      </ConfigPageRow>
    );
  };

  const renderToggle = (labelKey: string, hintKey: string, field: keyof FluidCursorConfig) => {
    if (!config) return null;
    return (
      <ConfigPageRow label={t(labelKey)} description={t(hintKey)} align="center">
        <Switch
          checked={Boolean(config[field])}
          onChange={(e) => queueConfig({ [field]: e.target.checked } as Partial<FluidCursorConfig>)}
        />
      </ConfigPageRow>
    );
  };

  if (!supported || !config) return null;

  return (
    <ConfigPageSection
      title={t('smartDesktop.fluidCursor.title')}
      description={t('smartDesktop.fluidCursor.description')}
    >
      <ConfigPageRow
        label={t('smartDesktop.fluidCursor.enabled')}
        description={t('smartDesktop.fluidCursor.enabledHint')}
        align="center"
      >
        <Switch
          checked={config.enabled}
          onChange={(e) => queueConfig({ enabled: e.target.checked })}
        />
      </ConfigPageRow>
      {config.enabled && (
        <>
          <ConfigPageRow label={t('smartDesktop.fluidCursor.status')} align="center">
            <span className="ai00-x-fluid-cursor-settings__status">
              {active ? t('smartDesktop.fluidCursor.running') : t('smartDesktop.fluidCursor.idle')}
            </span>
          </ConfigPageRow>

          <ConfigPageRow
            label={t('smartDesktop.fluidCursor.preset')}
            description={t('smartDesktop.fluidCursor.presetHint')}
          >
            <div className="ai00-x-fluid-cursor-settings__chips">
              {FLUID_PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`ai00-x-fluid-cursor-settings__chip${config.preset === p ? ' ai00-x-fluid-cursor-settings__chip--active' : ''}`}
                  onClick={() => {
                    void applyPreset(p);
                  }}
                >
                  {t(`smartDesktop.fluidCursor.presets.${p}`)}
                </button>
              ))}
            </div>
          </ConfigPageRow>

          <ConfigPageRow
            label={t('smartDesktop.fluidCursor.cursorStyle')}
            description={t('smartDesktop.fluidCursor.cursorStyleHint')}
          >
            <div className="ai00-x-fluid-cursor-settings__chips">
              {FLUID_CURSOR_STYLES.map((style) => (
                <button
                  key={style}
                  type="button"
                  className={`ai00-x-fluid-cursor-settings__chip${config.cursorStyle === style ? ' ai00-x-fluid-cursor-settings__chip--active' : ''}`}
                  onClick={() => queueConfig({ cursorStyle: style, preset: 'custom' })}
                >
                  {t(`smartDesktop.fluidCursor.cursorStyles.${style}`)}
                </button>
              ))}
            </div>
          </ConfigPageRow>

          <ConfigPageRow
            label={t('smartDesktop.fluidCursor.trailStyle')}
            description={t('smartDesktop.fluidCursor.trailStyleHint')}
          >
            <div className="ai00-x-fluid-cursor-settings__chips">
              {FLUID_TRAIL_STYLES.map((style) => (
                <button
                  key={style}
                  type="button"
                  className={`ai00-x-fluid-cursor-settings__chip${config.trailStyle === style ? ' ai00-x-fluid-cursor-settings__chip--active' : ''}`}
                  onClick={() => queueConfig({ trailStyle: style, preset: 'custom' })}
                >
                  {t(`smartDesktop.fluidCursor.trailStyles.${style}`)}
                </button>
              ))}
            </div>
          </ConfigPageRow>

          <ConfigPageRow
            label={t('smartDesktop.fluidCursor.invertMode')}
            description={t('smartDesktop.fluidCursor.invertModeHint')}
          >
            <div className="ai00-x-fluid-cursor-settings__chips">
              {FLUID_INVERT_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`ai00-x-fluid-cursor-settings__chip${config.invertMode === mode ? ' ai00-x-fluid-cursor-settings__chip--active' : ''}`}
                  onClick={() => queueConfig({ invertMode: mode, preset: 'custom' })}
                >
                  {t(`smartDesktop.fluidCursor.invertModes.${mode}`)}
                </button>
              ))}
            </div>
          </ConfigPageRow>

          {renderRange('smartDesktop.fluidCursor.arrowSize', 'arrowSize', 12, 56, 1, 0)}
          {renderRange('smartDesktop.fluidCursor.trailWidth', 'trailWidth', 3, 32, 0.5, 1)}
          {renderRange('smartDesktop.fluidCursor.trailOpacity', 'trailOpacity', 0.05, 1, 0.01, 2)}
          {renderRange('smartDesktop.fluidCursor.trailDuration', 'trailDurationMs', 60, 600, 5, 0)}
          {renderRange('smartDesktop.fluidCursor.glowWidth', 'glowWidth', 0.3, 3, 0.1, 2)}

          {renderToggle('smartDesktop.fluidCursor.followSkin', 'smartDesktop.fluidCursor.followSkinHint', 'followSkin')}
          {renderToggle('smartDesktop.fluidCursor.hideSystemCursor', 'smartDesktop.fluidCursor.hideSystemCursorHint', 'hideSystemCursor')}
          {renderToggle('smartDesktop.fluidCursor.enableTrail', 'smartDesktop.fluidCursor.enableTrailHint', 'enableTrail')}
          {renderToggle('smartDesktop.fluidCursor.enableMorph', 'smartDesktop.fluidCursor.enableMorphHint', 'enableMorph')}
          {renderToggle('smartDesktop.fluidCursor.clickPulse', 'smartDesktop.fluidCursor.clickPulseHint', 'clickPulse')}
          {renderToggle('smartDesktop.fluidCursor.shakeToLocate', 'smartDesktop.fluidCursor.shakeToLocateHint', 'shakeToLocate')}
          {renderToggle('smartDesktop.fluidCursor.breathingEffect', 'smartDesktop.fluidCursor.breathingEffectHint', 'breathingEffect')}
          {renderToggle('smartDesktop.fluidCursor.speedColors', 'smartDesktop.fluidCursor.speedColorsHint', 'speedColors')}
          {renderToggle('smartDesktop.fluidCursor.slashEffect', 'smartDesktop.fluidCursor.slashEffectHint', 'slashEffect')}
          {renderToggle('smartDesktop.fluidCursor.sparkParticles', 'smartDesktop.fluidCursor.sparkParticlesHint', 'sparkParticles')}
          {renderToggle('smartDesktop.fluidCursor.physicsMotionBlur', 'smartDesktop.fluidCursor.physicsMotionBlurHint', 'physicsMotionBlur')}
          {renderToggle('smartDesktop.fluidCursor.rainbowCursor', 'smartDesktop.fluidCursor.rainbowCursorHint', 'rainbowCursor')}
        </>
      )}
    </ConfigPageSection>
  );
};

export default FluidCursorSettingsSection;
