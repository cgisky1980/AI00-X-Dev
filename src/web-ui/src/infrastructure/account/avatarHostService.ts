import { isTauri } from '@tauri-apps/api/core';
import { createProfileAvatarHost, type ProfileAvatarHost } from 'aa-avatar-host';
import type { MemberProfileV1Response } from './api';

// 桌面包共用 loader.zip 根路由，Vite 开发与独立浏览器预览仍使用自己的 public。
const openAvatar = createProfileAvatarHost({
  baseUrl: import.meta.env.PROD && typeof window !== 'undefined' && isTauri() ? '/' : import.meta.env.BASE_URL,
});

/** Opens only the profile's exact active installation; legacy data never becomes a fallback. */
export function openProfileAvatar(
  profile: MemberProfileV1Response,
  signal?: AbortSignal,
): Promise<ProfileAvatarHost> {
  return openAvatar(profile, signal);
}

export type { ProfileAvatarHost } from 'aa-avatar-host';
