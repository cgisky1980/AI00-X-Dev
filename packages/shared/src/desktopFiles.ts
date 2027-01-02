import { invoke } from '@tauri-apps/api/core'
import { emit } from '@tauri-apps/api/event'

// Match image_studio_api's folder listing and the archive reader's supported formats.
export const isStudioImage = (path: string) => /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(path)
export const isDesktopArchive = (path: string) => /\.(zip|tar|tgz|gz)$/i.test(path)

export async function openDesktopFile(path: string, directory = false) {
  if (directory || isStudioImage(path)) {
    const id = directory ? 'files' : 'image'
    await invoke('pref_set', { key: directory ? 'files.openFolder' : 'image.openFile', value: path })
    await invoke('open_app_window', { id })
  } else if (isDesktopArchive(path)) {
    await emit('desktop://quicklook-open', { path })
  } else {
    await invoke('quicklook_open_path', { path })
  }
}
