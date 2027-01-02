import { getActivePaneApi } from './paneRegistry';
import { useFilesWindowStore } from './store';
import * as actions from './actions';

export interface CommandDef {
  id: string;
  titleKey: string;
  defaultKeys: string[];
  run: () => void | Promise<void>;
}

export const COMMANDS: CommandDef[] = [
  { id: 'copy', titleKey: 'commands.copy', defaultKeys: ['Ctrl+C'], run: () => actions.copySelection(false) },
  { id: 'cut', titleKey: 'commands.cut', defaultKeys: ['Ctrl+X'], run: () => actions.copySelection(true) },
  { id: 'paste', titleKey: 'commands.paste', defaultKeys: ['Ctrl+V'], run: () => actions.paste() },
  { id: 'pasteTextFile', titleKey: 'commands.pasteTextFile', defaultKeys: [], run: () => actions.pasteClipboardAsText() },
  { id: 'pasteImageFile', titleKey: 'commands.pasteImageFile', defaultKeys: [], run: () => actions.pasteClipboardAsImage() },
  { id: 'delete', titleKey: 'commands.delete', defaultKeys: ['Delete'], run: () => actions.deleteSelection(false) },
  {
    id: 'deletePermanent',
    titleKey: 'commands.deletePermanent',
    defaultKeys: ['Shift+Delete'],
    run: () => actions.deleteSelection(true),
  },
  { id: 'rename', titleKey: 'commands.rename', defaultKeys: ['F2'], run: () => actions.beginRename() },
  { id: 'newFolder', titleKey: 'commands.newFolder', defaultKeys: ['Ctrl+Shift+N'], run: () => actions.beginNewFolder() },
  { id: 'newFile', titleKey: 'commands.newFile', defaultKeys: ['Ctrl+Shift+Alt+N'], run: () => actions.beginNewFile() },
  { id: 'undo', titleKey: 'commands.undo', defaultKeys: ['Ctrl+Z'], run: () => actions.undoLast() },
  { id: 'refresh', titleKey: 'commands.refresh', defaultKeys: ['F5', 'Ctrl+R'], run: () => actions.refreshActive() },
  { id: 'up', titleKey: 'commands.up', defaultKeys: ['Backspace', 'Alt+ArrowUp'], run: () => actions.goUp() },
  { id: 'back', titleKey: 'commands.back', defaultKeys: ['Alt+ArrowLeft'], run: () => actions.goBack() },
  { id: 'forward', titleKey: 'commands.forward', defaultKeys: ['Alt+ArrowRight'], run: () => actions.goForward() },
  {
    id: 'focusAddress',
    titleKey: 'commands.focusAddress',
    defaultKeys: ['Ctrl+L', 'Alt+D'],
    run: () => getActivePaneApi()?.focusAddress(),
  },
  { id: 'filter', titleKey: 'commands.filter', defaultKeys: ['Ctrl+F'], run: () => getActivePaneApi()?.focusFilter() },
  {
    id: 'searchRecursive',
    titleKey: 'commands.searchRecursive',
    defaultKeys: ['Ctrl+Shift+F'],
    run: () => getActivePaneApi()?.focusSearch(),
  },
  { id: 'selectAll', titleKey: 'commands.selectAll', defaultKeys: ['Ctrl+A'], run: () => getActivePaneApi()?.selectAll() },
  {
    id: 'invertSelection',
    titleKey: 'commands.invertSelection',
    defaultKeys: ['Ctrl+Shift+I'],
    run: () => getActivePaneApi()?.invertSelection(),
  },
  { id: 'toggleHidden', titleKey: 'commands.toggleHidden', defaultKeys: ['Ctrl+H'], run: () => actions.toggleHidden() },
  { id: 'quickLook', titleKey: 'commands.quickLook', defaultKeys: ['Space'], run: () => actions.quickLookSelection() },
  { id: 'properties', titleKey: 'commands.properties', defaultKeys: ['Alt+Enter'], run: () => actions.openProperties() },
  { id: 'viewDetails', titleKey: 'commands.viewDetails', defaultKeys: ['Ctrl+Shift+6'], run: () => actions.setActiveView('details') },
  { id: 'viewList', titleKey: 'commands.viewList', defaultKeys: ['Ctrl+Shift+5'], run: () => actions.setActiveView('list') },
  { id: 'viewIcons', titleKey: 'commands.viewIcons', defaultKeys: ['Ctrl+Shift+4'], run: () => actions.setActiveView('icons') },
  { id: 'viewLarge', titleKey: 'commands.viewLarge', defaultKeys: ['Ctrl+Shift+3'], run: () => actions.setActiveView('large') },
  { id: 'togglePreview', titleKey: 'commands.togglePreview', defaultKeys: ['Ctrl+P'], run: () => actions.togglePreview() },
  { id: 'toggleSplit', titleKey: 'commands.toggleSplit', defaultKeys: ['Ctrl+Backslash'], run: () => actions.toggleSplit() },
  { id: 'newTab', titleKey: 'commands.newTab', defaultKeys: ['Ctrl+T'], run: () => actions.newTabHere() },
  { id: 'closeTab', titleKey: 'commands.closeTab', defaultKeys: ['Ctrl+W'], run: () => actions.closeActiveTab() },
  { id: 'reopenTab', titleKey: 'commands.reopenTab', defaultKeys: ['Ctrl+Shift+T'], run: () => actions.reopenClosedTab() },
  { id: 'openSettings', titleKey: 'commands.openSettings', defaultKeys: ['Ctrl+Comma'], run: () => actions.openSettings() },
  {
    id: 'commandPalette',
    titleKey: 'commands.commandPalette',
    defaultKeys: ['Ctrl+Shift+P'],
    run: () => actions.openPalette(),
  },
  { id: 'openDefault', titleKey: 'commands.openDefault', defaultKeys: [], run: () => actions.openDefaultSelection() },
  { id: 'openInNewTab', titleKey: 'commands.openInNewTab', defaultKeys: [], run: () => actions.openSelectionInNewTab() },
  {
    id: 'openInOtherPane',
    titleKey: 'commands.openInOtherPane',
    defaultKeys: [],
    run: () => actions.openSelectionInOtherPane(),
  },
  { id: 'extractHere', titleKey: 'commands.extractHere', defaultKeys: [], run: () => actions.extractSelectionHere() },
  { id: 'compress', titleKey: 'commands.compress', defaultKeys: [], run: () => actions.compressSelection() },
  { id: 'reveal', titleKey: 'commands.reveal', defaultKeys: [], run: () => actions.revealInExplorer() },
  { id: 'systemMenu', titleKey: 'commands.systemMenu', defaultKeys: [], run: () => actions.openSystemMenu() },
  { id: 'copyPath', titleKey: 'commands.copyPath', defaultKeys: ['Ctrl+Shift+C'], run: () => actions.copyPaths('plain') },
  { id: 'copyPathQuoted', titleKey: 'commands.copyPathQuoted', defaultKeys: [], run: () => actions.copyPaths('quoted') },
  { id: 'copyPathSlash', titleKey: 'commands.copyPathSlash', defaultKeys: [], run: () => actions.copyPaths('slash') },
  { id: 'recycleBin', titleKey: 'commands.recycleBin', defaultKeys: [], run: () => actions.openRecycleBinPage() },
  { id: 'collapseSidebar', titleKey: 'commands.collapseSidebar', defaultKeys: ['Ctrl+B'], run: () => actions.toggleSidebar() },
  { id: 'addFavorite', titleKey: 'commands.addFavorite', defaultKeys: [], run: () => actions.addFavoriteCurrent() },
  { id: 'home', titleKey: 'commands.home', defaultKeys: ['Alt+Home'], run: () => actions.navigateHome() },
  { id: 'swapPanes', titleKey: 'commands.swapPanes', defaultKeys: [], run: () => actions.swapPanes() },
  { id: 'syncPanes', titleKey: 'commands.syncPanes', defaultKeys: [], run: () => actions.toggleSyncPanes() },
  { id: 'comparePanes', titleKey: 'commands.comparePanes', defaultKeys: [], run: () => actions.toggleComparePanes() },
  { id: 'addToChat', titleKey: 'commands.addToChat', defaultKeys: [], run: () => actions.addSelectionToChat() },
  { id: 'askAi', titleKey: 'commands.askAi', defaultKeys: [], run: () => actions.askAi() },
  { id: 'viewPhotos', titleKey: 'commands.viewPhotos', defaultKeys: ['Ctrl+Shift+9'], run: () => actions.setActiveView('photos') },
  { id: 'viewColumns', titleKey: 'commands.viewColumns', defaultKeys: ['Ctrl+Shift+7'], run: () => actions.setActiveView('columns') },
  { id: 'globalSearch', titleKey: 'commands.globalSearch', defaultKeys: ['Ctrl+K'], run: () => actions.openGlobalSearch() },
  { id: 'cycleRegionNext', titleKey: 'commands.cycleRegionNext', defaultKeys: ['F6'], run: () => actions.cycleRegion(1) },
  { id: 'cycleRegionPrev', titleKey: 'commands.cycleRegionPrev', defaultKeys: ['Shift+F6'], run: () => actions.cycleRegion(-1) },
];

const commandMap = new Map<string, CommandDef>(COMMANDS.map((command) => [command.id, command]));

export function getCommand(id: string): CommandDef | undefined {
  return commandMap.get(id);
}

export function runCommand(id: string): void {
  const command = commandMap.get(id);
  if (!command) return;
  void Promise.resolve(command.run()).catch(() => {});
}

function keyNameFromEvent(event: KeyboardEvent): string | null {
  const code = event.code;
  if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad') && code.length > 6) return `Numpad${code.slice(6)}`;
  switch (code) {
    case 'Comma':
      return 'Comma';
    case 'Period':
      return 'Period';
    case 'Backslash':
      return 'Backslash';
    case 'Slash':
      return 'Slash';
    case 'Minus':
      return 'Minus';
    case 'Equal':
      return 'Equal';
    case 'BracketLeft':
      return 'BracketLeft';
    case 'BracketRight':
      return 'BracketRight';
    case 'Space':
      return 'Space';
    default:
      break;
  }
  switch (event.key) {
    case ' ':
      return 'Space';
    case ',':
      return 'Comma';
    case '\\':
      return 'Backslash';
    case 'Escape':
      return 'Escape';
    case 'Enter':
      return 'Enter';
    case 'Backspace':
      return 'Backspace';
    case 'Delete':
      return 'Delete';
    case 'Tab':
      return 'Tab';
    case 'Home':
      return 'Home';
    case 'End':
      return 'End';
    case 'PageUp':
      return 'PageUp';
    case 'PageDown':
      return 'PageDown';
    case 'ArrowUp':
      return 'ArrowUp';
    case 'ArrowDown':
      return 'ArrowDown';
    case 'ArrowLeft':
      return 'ArrowLeft';
    case 'ArrowRight':
      return 'ArrowRight';
    default:
      break;
  }
  if (/^F\d{1,2}$/.test(event.key)) return event.key;
  if (event.key.length === 1) return event.key.toUpperCase();
  return null;
}

/** 把键盘事件转成规范和弦串（Ctrl+Shift+1 / Shift+Delete / F2 …）。 */
export function chordFromEvent(event: KeyboardEvent): string | null {
  const key = keyNameFromEvent(event);
  if (!key) return null;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

function buildShortcutLookup(): Map<string, string> {
  const overrides = useFilesWindowStore.getState().settings.shortcuts ?? {};
  const lookup = new Map<string, string>();
  for (const command of COMMANDS) {
    const keys = Object.prototype.hasOwnProperty.call(overrides, command.id)
      ? overrides[command.id]
      : command.defaultKeys;
    for (const chord of keys ?? []) {
      if (chord) lookup.set(chord, command.id);
    }
  }
  return lookup;
}

/** 根据按键事件查找匹配的命令（考虑用户自定义快捷键）。 */
export function matchCommand(event: KeyboardEvent): CommandDef | undefined {
  const chord = chordFromEvent(event);
  if (!chord) return undefined;
  const id = buildShortcutLookup().get(chord);
  return id ? commandMap.get(id) : undefined;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}
