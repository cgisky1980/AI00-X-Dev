import { useFilesWindowStore } from './store';
import type { FbEntry, Side, ViewMode } from './types';

export interface PaneApi {
  getPath: () => string;
  getEntries: () => FbEntry[];
  getSelectedPaths: () => string[];
  getSelectedEntries: () => FbEntry[];
  getCursorEntry: () => FbEntry | null;
  setSelection: (paths: string[]) => void;
  selectAll: () => void;
  invertSelection: () => void;
  focus: () => void;
  focusAddress: () => void;
  focusFilter: () => void;
  focusSearch: () => void;
  toggleView: (view?: ViewMode) => void;
  reload: () => void;
}

const paneApis = new Map<Side, PaneApi>();

export function registerPaneApi(side: Side, api: PaneApi): () => void {
  paneApis.set(side, api);
  return () => {
    if (paneApis.get(side) === api) {
      paneApis.delete(side);
    }
  };
}

export function getPaneApi(side: Side): PaneApi | undefined {
  return paneApis.get(side);
}

export function getActivePaneApi(): PaneApi | undefined {
  const { activeSide, rightId } = useFilesWindowStore.getState();
  if (activeSide === 'right' && rightId) {
    return paneApis.get('right') ?? paneApis.get('left');
  }
  return paneApis.get('left') ?? paneApis.get('right');
}

export function getActiveSide(): Side {
  const { activeSide, rightId } = useFilesWindowStore.getState();
  return activeSide === 'right' && rightId ? 'right' : 'left';
}
