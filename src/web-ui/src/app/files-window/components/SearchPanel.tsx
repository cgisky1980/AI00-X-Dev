import type { RefObject } from 'react';
import { FileText, Folder, FolderOpen } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import type { FbSearchResult, FbSearchState } from '../types';

interface SearchPanelProps {
  rootPath: string;
  state: FbSearchState;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (patch: Partial<FbSearchState>) => void;
  onRun: () => void;
  onClose: () => void;
  onOpenResult: (result: FbSearchResult) => void;
  onOpenLocation: (result: FbSearchResult) => void;
}

function relativeToRoot(root: string, target: string): string {
  const normalizedRoot = root.replace(/[\\/]+$/, '').toLowerCase();
  const normalizedTarget = target.replace(/\//g, '\\');
  if (normalizedRoot && normalizedTarget.toLowerCase().startsWith(`${normalizedRoot}\\`)) {
    return normalizedTarget.slice(root.replace(/[\\/]+$/, '').length + 1);
  }
  return target;
}

export function SearchPanel({
  rootPath,
  state,
  inputRef,
  onChange,
  onRun,
  onClose,
  onOpenResult,
  onOpenLocation,
}: SearchPanelProps) {
  const { t } = useI18n('files-window');

  return (
    <div className="fb-search">
      <div className="fb-search__bar">
        <form
          className="fb-search__form"
          onSubmit={(event) => {
            event.preventDefault();
            onRun();
          }}
        >
          <input
            ref={inputRef}
            className="fb-input fb-search__input"
            value={state.query}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
            onChange={(event) => onChange({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
          />
        </form>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={state.content}
            onChange={(event) => onChange({ content: event.target.checked })}
          />
          <span>{t('search.content')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={state.caseSensitive}
            onChange={(event) => onChange({ caseSensitive: event.target.checked })}
          />
          <span>{t('search.caseSensitive')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={state.useRegex}
            onChange={(event) => onChange({ useRegex: event.target.checked })}
          />
          <span>{t('search.regex')}</span>
        </label>
        <label className="fb-check">
          <input
            type="checkbox"
            checked={state.wholeWord}
            onChange={(event) => onChange({ wholeWord: event.target.checked })}
          />
          <span>{t('search.wholeWord')}</span>
        </label>
        <button
          type="button"
          className="fb-btn fb-btn--small fb-btn--primary"
          disabled={state.loading || !state.query.trim()}
          onClick={onRun}
        >
          {state.loading ? t('search.loading') : t('search.run')}
        </button>
        <button type="button" className="fb-btn fb-btn--small" onClick={onClose}>
          {t('search.close')}
        </button>
      </div>

      <div className="fb-search__summary">
        {state.error ? (
          <span role="alert" className="fb-search__error">
            {t('search.failed', { message: state.error })}
          </span>
        ) : state.loading ? (
          <span>{t('search.loading')}</span>
        ) : state.executed ? (
          <span>
            {t('search.results', { count: state.results.length })}
            {state.truncated ? ` · ${t('search.truncated', { limit: state.limit })}` : ''}
          </span>
        ) : (
          <span className="fb-dialog__hint">{t('search.placeholder')}</span>
        )}
      </div>

      {state.executed && !state.loading && !state.error && state.results.length === 0 ? (
        <div className="fb-pane__state">{t('search.empty')}</div>
      ) : (
        <ul className="fb-search__list">
          {state.results.map((result, index) => (
            <li
              key={`${result.path}-${result.matchType}-${result.lineNumber ?? 0}-${index}`}
              className="fb-search__item"
            >
              <button
                type="button"
                className="fb-search__main"
                title={result.path}
                onClick={() => onOpenResult(result)}
              >
                <span className="fb-search__name">
                  {result.isDirectory ? (
                    <Folder size={14} className="fb-entry-icon fb-entry-icon--folder" />
                  ) : (
                    <FileText size={14} className="fb-entry-icon" />
                  )}
                  <span>{result.name}</span>
                  {result.matchType === 'content' && result.lineNumber != null && (
                    <small>{t('search.contentMatch', { line: result.lineNumber })}</small>
                  )}
                </span>
                <span className="fb-search__path">{relativeToRoot(rootPath, result.path)}</span>
                {result.matchType === 'content' &&
                  (result.previewBefore || result.previewInside || result.previewAfter) && (
                    <span className="fb-search__preview fb-data">
                      {result.previewBefore ?? ''}
                      <mark>{result.previewInside ?? ''}</mark>
                      {result.previewAfter ?? ''}
                    </span>
                  )}
              </button>
              <button
                type="button"
                className="fb-iconbtn fb-search__locate"
                title={t('search.openLocation')}
                aria-label={t('search.openLocation')}
                onClick={() => onOpenLocation(result)}
              >
                <FolderOpen size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
