import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/common';
import { readFile } from '@tauri-apps/plugin-fs';
import {
  ExternalLink,
  File as FileIcon,
  FileArchive,
  FileText,
  Folder,
  Image as ImageIcon,
  Maximize2,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import {
  basename,
  fbApi,
  formatBytes,
  formatDate,
  isArchiveName,
  isAudioName,
  isImageName,
  isMarkdownName,
  isOfficeName,
  isPdfName,
  isVideoName,
} from '../api';
import type { FbEntry, QuickLookProbe } from '../types';

interface PreviewPaneProps {
  entry: FbEntry | null;
  panePath: string;
  folderCounts: { folders: number; files: number };
}

/** Office 内嵌预览内核（懒加载，不进主包）：doc/docx/odt · xls/xlsx/ods · pptx。 */
const OfficeViewer = lazy(() =>
  import('@/tools/todo/components/OfficeViewer').then((m) => ({ default: m.OfficeViewer }))
);

/** Office 文档内嵌预览的字节上限（整文件读入内存喂给渲染器）。 */
const OFFICE_LIMIT = 64 * 1024 * 1024;

/** 可走内置渲染器的 Office 格式（legacy .ppt 不在内）。 */
function isInlineOfficeName(name: string): boolean {
  return /\.(docx?|odt|xlsx?|xlsm|ods|pptx)$/i.test(name);
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  rs: 'rust',
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  toml: 'ini',
  yaml: 'yaml',
  yml: 'yaml',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  py: 'python',
  sh: 'bash',
  bash: 'bash',
  ps1: 'powershell',
  bat: 'dos',
  cmd: 'dos',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  java: 'java',
  go: 'go',
  rb: 'ruby',
  php: 'php',
  sql: 'sql',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  vue: 'xml',
  svelte: 'xml',
};

function highlightCode(code: string, extension: string | null): { html: string; language: string } {
  const language = extension ? LANGUAGE_BY_EXT[extension] : undefined;
  try {
    if (language && hljs.getLanguage(language)) {
      return { html: hljs.highlight(code, { language, ignoreIllegals: true }).value, language };
    }
    const auto = hljs.highlightAuto(code);
    return { html: auto.value, language: auto.language ?? 'text' };
  } catch {
    return { html: '', language: 'text' };
  }
}

function isTextLike(entry: FbEntry): boolean {
  if (entry.isDirectory) return false;
  if (isImageName(entry.name) || isVideoName(entry.name) || isAudioName(entry.name)) return false;
  if (isPdfName(entry.name) || isOfficeName(entry.name) || isArchiveName(entry.name)) return false;
  return true;
}

export function PreviewPane({ entry, panePath, folderCounts }: PreviewPaneProps) {
  const { t } = useI18n('files-window');
  const [probe, setProbe] = useState<QuickLookProbe | null>(null);
  const [probeError, setProbeError] = useState('');
  const [shellThumb, setShellThumb] = useState<string | null>(null);
  const [folderSize, setFolderSize] = useState<{ loading: boolean; text?: string } | null>(null);
  const [officeBytes, setOfficeBytes] = useState<ArrayBuffer | Uint8Array | null>(null);
  const [officeError, setOfficeError] = useState(false);

  useEffect(() => {
    setProbe(null);
    setProbeError('');
    setShellThumb(null);
    setFolderSize(null);
    setOfficeBytes(null);
    setOfficeError(false);
    if (!entry || entry.isDirectory) return;
    let live = true;
    const needsProbe = isTextLike(entry) || isImageName(entry.name);
    if (needsProbe) {
      fbApi
        .probe(entry.path)
        .then((value) => {
          if (live) setProbe(value);
        })
        .catch((reason: unknown) => {
          if (live) setProbeError(String(reason));
        });
    }
    if (isPdfName(entry.name) || isOfficeName(entry.name)) {
      fbApi
        .thumbnail(entry.path, 1024)
        .then((cached) => {
          if (live && cached) setShellThumb(fbApi.convertFileSrc(cached));
        })
        .catch(() => {});
    }
    if (isInlineOfficeName(entry.name)) {
      if (entry.size > OFFICE_LIMIT) {
        setOfficeError(true);
      } else {
        readFile(entry.path)
          .then((bytes) => {
            if (!live) return;
            if (bytes.byteLength > OFFICE_LIMIT) {
              setOfficeError(true);
              return;
            }
            setOfficeBytes(bytes);
          })
          .catch(() => {
            if (live) setOfficeError(true);
          });
      }
    }
    return () => {
      live = false;
    };
  }, [entry]);

  const highlighted = useMemo(() => {
    if (!entry || !probe?.text) return null;
    if (!entry.extension || entry.extension === 'txt' || entry.extension === 'log') return null;
    return highlightCode(probe.text, entry.extension);
  }, [entry, probe]);

  const calculateFolderSize = async (folder: FbEntry) => {
    setFolderSize({ loading: true });
    try {
      const result = await fbApi.folderSize(folder.path);
      setFolderSize({
        loading: false,
        text: t('status.folderSize', { size: formatBytes(result.bytes), files: result.files }),
      });
    } catch {
      setFolderSize({ loading: false, text: '—' });
    }
  };

  if (!entry) {
    return (
      <aside className="fb-preview" aria-label={t('a11y.preview')} data-fb-region="preview" tabIndex={-1}>
        <div className="fb-preview__head">
          <Folder size={34} className="fb-preview__icon" />
          <strong title={panePath}>{basename(panePath) || t('pathBar.empty')}</strong>
          <small>
            {t('preview.itemsSummary', {
              folders: folderCounts.folders,
              files: folderCounts.files,
            })}
          </small>
        </div>
        <p className="fb-preview__hint">{t('empty.noSelection')}</p>
        <p className="fb-preview__hint">{t('empty.previewHint')}</p>
      </aside>
    );
  }

  const src = fbApi.convertFileSrc(entry.path);
  const isImage = !entry.isDirectory && isImageName(entry.name);
  const isVideo = !entry.isDirectory && isVideoName(entry.name);
  const isAudio = !entry.isDirectory && isAudioName(entry.name);
  const isArchive = !entry.isDirectory && isArchiveName(entry.name);
  const isPdf = !entry.isDirectory && isPdfName(entry.name);
  const isInlineOffice = !entry.isDirectory && isInlineOfficeName(entry.name);
  const isLegacyOffice = !entry.isDirectory && isOfficeName(entry.name) && !isInlineOffice;
  const isDocument = isPdf || isInlineOffice;
  const isMarkdown = !entry.isDirectory && isMarkdownName(entry.name);
  const isText = !entry.isDirectory && isTextLike(entry);

  return (
    <aside className="fb-preview" aria-label={t('a11y.preview')} data-fb-region="preview" tabIndex={-1}>
      <div className={`fb-preview__stage${isDocument ? ' fb-preview__stage--document' : ''}`}>
        {entry.isDirectory ? (
          <Folder size={56} className="fb-preview__icon" />
        ) : isImage ? (
          <img className="fb-preview__image" src={src} alt={entry.name} draggable={false} />
        ) : isVideo ? (
          <div className="fb-preview__video-wrap">
            <video className="fb-preview__video" src={src} controls preload="metadata" />
            <button
              type="button"
              className="fb-iconbtn fb-preview__fullscreen"
              title={t('preview.fullscreen')}
              aria-label={t('preview.fullscreen')}
              onClick={(event) => {
                const video = event.currentTarget.parentElement?.querySelector('video');
                void video?.requestFullscreen?.().catch(() => {});
              }}
            >
              <Maximize2 size={14} />
            </button>
          </div>
        ) : isAudio ? (
          <div className="fb-preview__audio">
            <FileText size={40} className="fb-preview__icon" />
            <audio src={src} controls preload="metadata" />
          </div>
        ) : isPdf ? (
          <iframe className="fb-preview__pdf" src={src} title={entry.name} />
        ) : isInlineOffice && officeBytes ? (
          <div className="fb-preview__office">
            <Suspense fallback={<span className="fb-preview__docstatus">{t('preview.loading')}</span>}>
              <OfficeViewer data={officeBytes} filename={entry.name} />
            </Suspense>
          </div>
        ) : isInlineOffice && !officeError && shellThumb ? (
          <img className="fb-preview__image" src={shellThumb} alt={entry.name} draggable={false} />
        ) : isInlineOffice && !officeError ? (
          <span className="fb-preview__docstatus">{t('preview.loading')}</span>
        ) : (isLegacyOffice || isInlineOffice) && shellThumb ? (
          <img className="fb-preview__image" src={shellThumb} alt={entry.name} draggable={false} />
        ) : isArchive ? (
          <FileArchive size={52} className="fb-preview__icon" />
        ) : isText && probe?.text != null ? (
          isMarkdown ? (
            <div className="fb-preview__markdown fb-md">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{probe.text}</ReactMarkdown>
            </div>
          ) : highlighted ? (
            <pre className="fb-preview__code">
              <code
                className={`hljs language-${highlighted.language}`}
                dangerouslySetInnerHTML={{ __html: highlighted.html }}
              />
            </pre>
          ) : (
            <pre className="fb-preview__text">{probe.text}</pre>
          )
        ) : isText && probeError ? (
          <div className="fb-preview__fallback">
            <FileText size={40} className="fb-preview__icon" />
            <p>{t('preview.unsupported')}</p>
          </div>
        ) : (
          <div className="fb-preview__fallback">
            {isImage ? <ImageIcon size={40} className="fb-preview__icon" /> : <FileIcon size={40} className="fb-preview__icon" />}
            <p>{isArchive ? t('preview.archiveHint') : t('preview.unsupported')}</p>
          </div>
        )}
      </div>

      <div className="fb-preview__meta">
        <strong className="fb-preview__name" title={entry.name}>
          {entry.name}
        </strong>
        <dl className="fb-preview__dl">
          <dt>{t('preview.size')}</dt>
          <dd className="fb-data">{entry.isDirectory ? '—' : formatBytes(entry.size)}</dd>
          <dt>{t('preview.modified')}</dt>
          <dd className="fb-data">{formatDate(entry.modifiedMs)}</dd>
          {isImage && probe?.width && probe.height ? (
            <>
              <dt>{t('preview.dimensions')}</dt>
              <dd className="fb-data">
                {probe.width} × {probe.height}
              </dd>
            </>
          ) : null}
          <dt>{t('preview.path')}</dt>
          <dd className="fb-preview__path">{entry.path}</dd>
        </dl>
        {entry.isDirectory && (
          <div className="fb-preview__actions">
            {folderSize?.loading ? (
              <span>{t('status.calculating')}</span>
            ) : folderSize?.text ? (
              <span className="fb-data">{folderSize.text}</span>
            ) : (
              <button type="button" className="fb-linkbtn" onClick={() => void calculateFolderSize(entry)}>
                {t('status.calculateSize')}
              </button>
            )}
          </div>
        )}
        {!entry.isDirectory && (
          <div className="fb-preview__actions">
            <button
              type="button"
              className="fb-linkbtn"
              onClick={() => void fbApi.openPath(entry.path).catch(() => {})}
            >
              <ExternalLink size={13} />
              {t('preview.openDefault')}
            </button>
          </div>
        )}
        {probe?.truncated && <p className="fb-preview__hint">{t('preview.truncated')}</p>}
      </div>
    </aside>
  );
}
