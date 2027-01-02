import { invoke } from '@tauri-apps/api/core'

export interface TrayIconInfo {
  nativeId?: string | null
  customPopup?: boolean
  name: string
  isOverflow: boolean
  icon?: string | null
}

export const trayApi = {
  setNative: (enabled?: boolean) => invoke<boolean>('tray_native_mode', { enabled }),
  list: (includeOverflow = false) => invoke<TrayIconInfo[]>('tray_list_icons', { includeOverflow }),
  trigger: (item: TrayIconInfo, rightClick: boolean, anchor?: [number, number], action?: string, iconRect?: number[]) =>
    invoke<void>('tray_trigger_icon', {
      name: item.name, isOverflow: item.isOverflow, nativeId: item.nativeId, rightClick, anchor, action, iconRect,
    }),
}
