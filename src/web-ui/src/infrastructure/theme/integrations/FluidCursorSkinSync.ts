/**
 * Fluid cursor skin sync.
 *
 * Pushes the active Ai00-X skin seed colours to the native Rust fluid cursor
 * overlay (`fluid_cursor_set_skin_palette`) so the pointer, trail and glow follow
 * every skin switch. Silent no-op in a plain browser or on non-Windows platforms.
 */

import { invoke } from '@tauri-apps/api/core';
import { completeSeeds } from '@ai00-x/design-system/skin';
import { createLogger } from '@/shared/utils/logger';

const log = createLogger('FluidCursorSkinSync');

let initialized = false;
let lastSignature: string | null = null;

function isTauriEnv(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI__' in window || '__TAURI_INTERNALS__' in window)
  );
}

/** Pushes the current skin seeds to the fluid cursor overlay; safe to call repeatedly. */
export async function syncFluidCursorSkin(): Promise<void> {
  if (!isTauriEnv()) return;
  try {
    const { themeService } = await import('@/infrastructure/theme');
    const skin = themeService.getSkin();
    const seeds = completeSeeds(skin.seeds, skin.mode);
    const palette = {
      accent: seeds.accent,
      ink: seeds.ink,
      bg: seeds.bg,
      mark: seeds.mark,
    };
    const signature = JSON.stringify([skin.id, palette]);
    if (signature === lastSignature) return;
    await invoke('fluid_cursor_set_skin_palette', { palette });
    lastSignature = signature;
    log.debug('Fluid cursor skin colours synced', { skin: skin.id });
  } catch (error) {
    log.debug('Fluid cursor skin sync failed (ignored)', error);
  }
}

/** Subscribes to skin changes and pushes the current skin once. */
export function initFluidCursorSkinSync(): void {
  if (initialized) return;
  initialized = true;
  void (async () => {
    const { themeService } = await import('@/infrastructure/theme');
    themeService.on('skin:after-change', () => {
      void syncFluidCursorSkin();
    });
    themeService.on('skin:register', () => {
      void syncFluidCursorSkin();
    });
    await syncFluidCursorSkin();
  })().catch((error) => {
    log.debug('Fluid cursor skin sync init failed', error);
  });
}
