import { WindowAPI } from '@/infrastructure/windows/WindowAPI';
import { publishWindowMessage, queueWindowIntent } from '@/infrastructure/windows/windowBus';
import type { ConfigTab } from './settingsConfig';

export const DESKTOP_SETTINGS_TAB = 'desktop-settings:open';

export function openDesktopSettings(tab: ConfigTab = 'ui') {
  queueWindowIntent(DESKTOP_SETTINGS_TAB, tab, 120_000);
  publishWindowMessage(DESKTOP_SETTINGS_TAB, tab);
  return WindowAPI.open('settings');
}
