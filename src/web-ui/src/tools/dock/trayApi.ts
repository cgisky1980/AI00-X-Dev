import { invoke } from '@tauri-apps/api/core'

export interface TrayIconInfo {
  name: string
  isOverflow: boolean
}

export const trayApi = {
  list: () => invoke<TrayIconInfo[]>('tray_list_icons'),
  trigger: (name: string, isOverflow: boolean, rightClick: boolean) =>
    invoke<void>('tray_trigger_icon', { name, isOverflow, rightClick }),
}
