/** Dock 打开的桌面设置窗口，与工作台共用配置组件。 */
import React, { useEffect, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { DESKTOP_CATEGORIES, isDesktopTab } from '@/app/scenes/settings/settingsConfig';
import { DESKTOP_SETTINGS_TAB } from '@/app/scenes/settings/openDesktopSettings';
import { subscribeWindowMessage, takePendingIntents } from '@/infrastructure/windows/windowBus';
import { useI18n } from '@/infrastructure/i18n';
import type { ConfigTab } from '@/app/scenes/settings/settingsConfig';
import { getSettingsTabContent } from '@/app/scenes/settings/settingsContent';
import './settings-view.scss';

/** 二级导航分组定义（label 走 settings 命名空间既有 i18n key）。 */
export interface SecondaryNavGroup {
  id: string;
  nameKey: string;
  items: { tab: ConfigTab; labelKey: string; Icon: LucideIcon }[];
}

/** 设/美两视图共用的二级导航 + 内容区外壳（竖列第二栏）。 */
export const SecondaryNavLayout: React.FC<{
  groups: SecondaryNavGroup[];
  active: ConfigTab;
  onSelect: (tab: ConfigTab) => void;
}> = ({ groups, active, onSelect }) => {
  const { t } = useI18n('settings');
  const Content = getSettingsTabContent(active);

  return (
    <div className="td-settings">
      <nav className="td-settings__nav" aria-label="设置分类">
        {groups.map(group => (
          <div key={group.id} className="td-settings__nav-group">
            <div className="td-settings__nav-group-label">{t(group.nameKey)}</div>
            {group.items.map(({ tab, labelKey, Icon }) => (
              <button
                key={tab}
                type="button"
                className={`td-settings__nav-item${active === tab ? ' is-active' : ''}`}
                onClick={() => onSelect(tab)}
                title={t(labelKey)}
              >
                <Icon size={14} className="td-settings__nav-item-icon" />
                <span className="td-settings__nav-item-label">{t(labelKey)}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="td-settings__content">
        {Content && (
          <div key={active} className="td-settings__content-inner">
            <Content />
          </div>
        )}
      </div>
    </div>
  );
};

const groups = DESKTOP_CATEGORIES.map(({ id, nameKey, tabs }) => ({
  id, nameKey,
  items: tabs.map(({ id: tab, labelKey, icon: Icon }) => ({ tab, labelKey, Icon })),
})).sort((a, b) => Number(b.id === 'basic') - Number(a.id === 'basic'));

export const SettingsView: React.FC = () => {
  const [active, setActive] = useState<ConfigTab>('ui');
  useEffect(() => {
    const select = (tab: unknown) => {
      if (typeof tab === 'string' && isDesktopTab(tab)) setActive(tab);
    };
    select(takePendingIntents<string>(DESKTOP_SETTINGS_TAB)[0]);
    return subscribeWindowMessage(message => {
      if (message.type !== DESKTOP_SETTINGS_TAB) return;
      takePendingIntents(DESKTOP_SETTINGS_TAB);
      select(message.payload);
    });
  }, []);
  return <SecondaryNavLayout groups={groups} active={active} onSelect={setActive} />;
};
