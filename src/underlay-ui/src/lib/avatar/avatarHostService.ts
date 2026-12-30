import { isTauri } from '@tauri-apps/api/core';
import { hasSvgAvatar } from 'aa-avatar-editor/svg';
import { createProfileAvatarHost } from 'aa-avatar-host';
import type { Neighbor } from '../api/types';
import { buildNpcSelection } from './npcLooks';

export interface UnderlayAvatarProfile {
  avatarData: string | null;
  avatarSetupRequired: boolean;
  nickname?: string | null;
}

// 桌面包共用 loader.zip 根路由，Vite 开发与独立浏览器预览仍使用自己的 public。
const openAvatar = createProfileAvatarHost({
  baseUrl: import.meta.env.PROD && typeof window !== 'undefined' && isTauri() ? '/' : import.meta.env.BASE_URL,
});

/** 调试钩子：只计算 NPC 形象选择，不创建渲染会话（实机核对随机结果用）。
 *  宿主的目录解析较重，这里缓存一次，批量核对时不必重复验证安装图。 */
let npcPreviewHost: ReturnType<typeof openAvatar> | null = null;
if (typeof window !== 'undefined') {
  (window as any).__npcPreview = async (memberId: number, presetId?: string) => {
    npcPreviewHost ??= openAvatar({ avatarData: null, avatarSetupRequired: true });
    const host = await npcPreviewHost;
    return buildNpcSelection(host.selection, { memberId, presetId });
  };
}

/** 主角必须使用服务端精确安装的 aa-avatar；未设置或旧格式均不渲染。 */
export function openUnderlayProfileAvatar(profile: UnderlayAvatarProfile, signal?: AbortSignal) {
  if (profile.avatarSetupRequired || !hasSvgAvatar(profile.avatarData)) {
    throw new Error('A configured aa-avatar is required before entering the desktop garden');
  }
  return openAvatar({ avatarData: profile.avatarData, avatarSetupRequired: false }, signal);
}

/** 访客使用服务端精确选择；本地/服务端预设则从已验证 bundled selection 派生。 */
export function openNeighborAvatar(neighbor: Neighbor, signal?: AbortSignal) {
  if (neighbor.avatarPreset) {
    const presetId = neighbor.avatarPreset;
    return openAvatar({ avatarData: null, avatarSetupRequired: true }, signal).then(host => ({
      ...host,
      selection: buildNpcSelection(host.selection, {
        memberId: neighbor.memberId,
        presetId,
      }),
    }));
  }
  if (!hasSvgAvatar(neighbor.avatarData)) {
    throw new Error('Neighbor does not provide a valid aa-avatar selection');
  }
  return openAvatar({ avatarData: neighbor.avatarData, avatarSetupRequired: false }, signal);
}
