/**
 * DesktopEnhanceConfig — 设置 → 桌面美化 → 桌面增强。
 *
 * 汇总 Windows 桌面美化新增能力的统一配置入口：
 * - Spotlight 全局搜索热键（默认 Alt+Space，可改键/关闭，含 WinRust 同热键冲突提示）；
 * - 桌面文件专区开关（underlay 画廊面板显隐）；
 * - QuickLook / 桌面小组件操作说明。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Alert, Button, Input, Switch } from '@/component-library';
import {
  ConfigPageContent,
  ConfigPageHeader,
  ConfigPageLayout,
  ConfigPageRow,
  ConfigPageSection,
} from './common';
import './DesktopEnhanceConfig.scss';

const isWindows =
  typeof navigator !== 'undefined' && /WIN/i.test(navigator.platform || '');

const SHELF_VISIBLE_KEY = 'desktop.shelf.visible';

const DesktopEnhanceConfig: React.FC = () => {
  const { t } = useTranslation('settings');
  const [hotkeyDraft, setHotkeyDraft] = useState('Alt+Space');
  const [shelfVisible, setShelfVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const flash = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    window.setTimeout(() => setNotice(null), 3200);
  }, []);

  useEffect(() => {
    void invoke<string>('spotlight_get_hotkey')
      .then((value) => setHotkeyDraft(value === 'off' ? '' : value))
      .catch(() => {});
    void invoke<string | null>('pref_get', { key: SHELF_VISIBLE_KEY })
      .then((value) => setShelfVisible(value === '1'))
      .catch(() => {});
  }, []);

  const saveHotkey = useCallback(
    async (value: string) => {
      if (busy) return;
      setBusy(true);
      const spec = value.trim() || 'off';
      try {
        await invoke('spotlight_set_hotkey', { spec });
        setHotkeyDraft(spec === 'off' ? '' : spec);
        flash(
          'success',
          spec === 'off'
            ? t('desktopEnhance.spotlight.disabled')
            : t('desktopEnhance.spotlight.saved', { hotkey: spec })
        );
      } catch (error) {
        flash('error', String(error));
      } finally {
        setBusy(false);
      }
    },
    [busy, flash, t]
  );

  const toggleShelf = useCallback((next: boolean) => {
    setShelfVisible(next);
    void invoke('pref_set', { key: SHELF_VISIBLE_KEY, value: next ? '1' : '0' }).catch(() => {});
  }, []);

  return (
    <ConfigPageLayout className="ai00-x-desktop-enhance-config">
      <ConfigPageHeader
        title={t('desktopEnhance.title')}
        subtitle={t('desktopEnhance.subtitle')}
      />
      <ConfigPageContent>
        {!isWindows && (
          <Alert type="info" message={t('desktopEnhance.windowsOnly')} />
        )}
        {notice && (
          <Alert
            type={notice.type === 'error' ? 'error' : 'success'}
            message={notice.text}
          />
        )}

        <ConfigPageSection
          title={t('desktopEnhance.spotlight.title')}
          description={t('desktopEnhance.spotlight.description')}
        >
          <ConfigPageRow label={t('desktopEnhance.spotlight.hotkey')}>
            <div className="ai00-x-desktop-enhance-config__inline">
              <Input
                value={hotkeyDraft}
                onChange={(event) => setHotkeyDraft(event.target.value)}
                placeholder="Alt+Space"
                aria-label={t('desktopEnhance.spotlight.hotkey')}
              />
              <Button
                size="small"
                onClick={() => void saveHotkey(hotkeyDraft)}
                disabled={busy}
              >
                {t('desktopEnhance.spotlight.save')}
              </Button>
              <Button
                size="small"
                variant="secondary"
                onClick={() => void saveHotkey('off')}
                disabled={busy}
              >
                {t('desktopEnhance.spotlight.disable')}
              </Button>
            </div>
          </ConfigPageRow>
          <ConfigPageRow label={t('desktopEnhance.spotlight.hotkeyHintLabel')}>
            <span className="ai00-x-desktop-enhance-config__hint">
              {t('desktopEnhance.spotlight.hotkeyHint')}
            </span>
          </ConfigPageRow>
        </ConfigPageSection>

        <ConfigPageSection
          title={t('desktopEnhance.quickLook.title')}
          description={t('desktopEnhance.quickLook.description')}
        >
          <ConfigPageRow label={t('desktopEnhance.quickLook.shelf')} align="center">
            <Switch
              checked={shelfVisible}
              onChange={(event) => toggleShelf(event.currentTarget.checked)}
              aria-label={t('desktopEnhance.quickLook.shelf')}
            />
          </ConfigPageRow>
          <ConfigPageRow label={t('desktopEnhance.quickLook.tipsLabel')}>
            <span className="ai00-x-desktop-enhance-config__hint">
              {t('desktopEnhance.quickLook.tips')}
            </span>
          </ConfigPageRow>
        </ConfigPageSection>

        <ConfigPageSection
          title={t('desktopEnhance.widgets.title')}
          description={t('desktopEnhance.widgets.description')}
        >
          <ConfigPageRow label={t('desktopEnhance.widgets.listLabel')}>
            <span className="ai00-x-desktop-enhance-config__hint">
              {t('desktopEnhance.widgets.list')}
            </span>
          </ConfigPageRow>
        </ConfigPageSection>
      </ConfigPageContent>
    </ConfigPageLayout>
  );
};

export default DesktopEnhanceConfig;
