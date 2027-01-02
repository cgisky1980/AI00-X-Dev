import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/infrastructure/i18n';
import { fbApi, formatBytes, formatDate } from '../api';
import type { FbEntry } from '../types';

interface StatusBarProps {
  total: number;
  entries: FbEntry[];
  selectedEntries: FbEntry[];
  gitBranch?: string;
}

export function StatusBar({ total, entries, selectedEntries, gitBranch }: StatusBarProps) {
  const { t } = useI18n('files-window');
  const [sizeState, setSizeState] = useState<{ path: string; loading: boolean; text?: string } | null>(null);

  const single = selectedEntries.length === 1 ? selectedEntries[0] : null;
  const singleFolder = single?.isDirectory ? single : null;

  useEffect(() => {
    setSizeState(null);
  }, [single?.path]);

  const selectedBytes = useMemo(
    () => selectedEntries.reduce((sum, entry) => sum + (entry.isDirectory ? 0 : entry.size), 0),
    [selectedEntries]
  );

  const calculateSize = async (folder: FbEntry) => {
    setSizeState({ path: folder.path, loading: true });
    try {
      const result = await fbApi.folderSize(folder.path);
      setSizeState({
        path: folder.path,
        loading: false,
        text: t('status.folderSize', { size: formatBytes(result.bytes), files: result.files }),
      });
    } catch {
      setSizeState({ path: folder.path, loading: false, text: '—' });
    }
  };

  return (
    <footer className="fb-statusbar" role="status" data-fb-region="statusbar" tabIndex={-1}>
      <span className="fb-statusbar__item">{t('status.items', { count: total || entries.length })}</span>
      {gitBranch && (
        <>
          <span className="fb-statusbar__sep" />
          <span className="fb-statusbar__item fb-statusbar__git fb-data" title={t('git.branch')}>
            ⎇ {gitBranch}
          </span>
        </>
      )}
      {selectedEntries.length > 0 && (
        <>
          <span className="fb-statusbar__sep" />
          <span className="fb-statusbar__item">{t('status.selected', { count: selectedEntries.length })}</span>
          {selectedBytes > 0 && (
            <span className="fb-statusbar__item fb-statusbar__data">{formatBytes(selectedBytes)}</span>
          )}
        </>
      )}
      {single && !single.isDirectory && (
        <>
          <span className="fb-statusbar__sep" />
          <span className="fb-statusbar__item fb-statusbar__data">{formatBytes(single.size)}</span>
          <span className="fb-statusbar__item">{t('status.modified', { date: formatDate(single.modifiedMs) })}</span>
        </>
      )}
      {singleFolder && (
        <>
          <span className="fb-statusbar__sep" />
          {sizeState?.loading ? (
            <span className="fb-statusbar__item">{t('status.calculating')}</span>
          ) : sizeState?.text ? (
            <span className="fb-statusbar__item fb-statusbar__data">{sizeState.text}</span>
          ) : (
            <button
              type="button"
              className="fb-linkbtn"
              onClick={() => void calculateSize(singleFolder)}
            >
              {t('status.calculateSize')}
            </button>
          )}
        </>
      )}
    </footer>
  );
}
