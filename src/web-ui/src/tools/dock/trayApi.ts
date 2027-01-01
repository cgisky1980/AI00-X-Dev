import { invoke } from '@tauri-apps/api/core'

export interface TrayIconInfo {
  name: string
  isOverflow: boolean
  icon?: string | null
}

export const trayApi = {
  list: (includeOverflow = false) => invoke<TrayIconInfo[]>('tray_list_icons', { includeOverflow }),
  trigger: (name: string, isOverflow: boolean, rightClick: boolean, anchor?: [number, number]) =>
    invoke<void>('tray_trigger_icon', { name, isOverflow, rightClick, anchor }),
}
