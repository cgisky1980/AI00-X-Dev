import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Input, Select, Button } from '@/component-library';
import type { ArchiveConflictPolicy, ArchiveFormat } from '@/infrastructure/api/service-api/ArchiveAPI';
import { basenamePath, dirnameAbsolutePath, joinPath } from '@/shared/utils/pathUtils';
import {
  ARCHIVE_FORMAT_EXTENSION,
  archiveStem,
  isSingleFileFormat,
  stripArchiveExtension,
  supportsPassword,
} from '../utils';
import type { CompressOptions } from '../types';
import './ArchiveCompressDialog.scss';

interface ArchiveCompressDialogProps {
  isOpen: boolean;
  paths: string[];
  isDirectory: boolean;
  defaultFormat?: ArchiveFormat;
  onClose: () => void;
  onConfirm: (options: CompressOptions) => void;
}

function resolveInitialFormat(
  defaultFormat: ArchiveFormat | undefined,
  allowSingleFile: boolean
): ArchiveFormat {
  if (
    defaultFormat &&
    defaultFormat !== 'rar' &&
    (allowSingleFile || !isSingleFileFormat(defaultFormat))
  ) {
    return defaultFormat;
  }
  return 'zip';
}

export const ArchiveCompressDialog: React.FC<ArchiveCompressDialogProps> = ({
  isOpen,
  paths,
  isDirectory,
  defaultFormat,
  onClose,
  onConfirm,
}) => {
  const { t } = useTranslation('panels/files');
  const allowSingleFile = paths.length === 1 && !isDirectory;
  const parentDir = useMemo(() => (paths[0] ? dirnameAbsolutePath(paths[0]) : ''), [paths]);
  const initialStem = useMemo(() => {
    if (paths.length !== 1 || !paths[0]) {
      return 'archive';
    }
    return archiveStem(paths[0]) || 'archive';
  }, [paths]);

  const [format, setFormat] = useState<ArchiveFormat>(() =>
    resolveInitialFormat(defaultFormat, allowSingleFile)
  );
  const [fileName, setFileName] = useState('');
  const [level, setLevel] = useState('6');
  const [conflict, setConflict] = useState<ArchiveConflictPolicy>('rename');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const nextFormat = resolveInitialFormat(defaultFormat, allowSingleFile);
    setFormat(nextFormat);
    setFileName(`${initialStem}${ARCHIVE_FORMAT_EXTENSION[nextFormat]}`);
    setLevel('6');
    setConflict('rename');
    setPassword('');
    setError(null);
  }, [isOpen, defaultFormat, allowSingleFile, initialStem]);

  const formatOptions = useMemo(() => {
    const options = [
      { value: 'zip', label: t('archive.compress.formatZip') },
      { value: '7z', label: t('archive.compress.format7z') },
      { value: 'tar_gz', label: t('archive.compress.formatTarGz') },
      { value: 'tar_bz2', label: t('archive.compress.formatTarBz2') },
      { value: 'tar_xz', label: t('archive.compress.formatTarXz') },
      { value: 'tar_zst', label: t('archive.compress.formatTarZst') },
      { value: 'tar', label: t('archive.compress.formatTar') },
    ];
    if (allowSingleFile) {
      options.push(
        { value: 'gz', label: t('archive.compress.formatGz') },
        { value: 'bz2', label: t('archive.compress.formatBz2') },
        { value: 'xz', label: t('archive.compress.formatXz') },
        { value: 'zst', label: t('archive.compress.formatZst') }
      );
    }
    return options;
  }, [allowSingleFile, t]);

  const levelOptions = useMemo(
    () => [
      { value: '0', label: t('archive.compress.levelStore') },
      { value: '1', label: t('archive.compress.levelFast') },
      { value: '6', label: t('archive.compress.levelNormal') },
      { value: '9', label: t('archive.compress.levelMax') },
    ],
    [t]
  );

  const conflictOptions = useMemo(
    () => [
      { value: 'rename', label: t('archive.compress.conflictRename') },
      { value: 'overwrite', label: t('archive.compress.conflictOverwrite') },
      { value: 'skip', label: t('archive.compress.conflictSkip') },
    ],
    [t]
  );

  const handleFormatChange = (value: string | number | (string | number)[]) => {
    const next = String(value) as ArchiveFormat;
    setFormat(next);
    setFileName((prev) => {
      const stem = stripArchiveExtension(prev) || initialStem;
      return `${stem}${ARCHIVE_FORMAT_EXTENSION[next]}`;
    });
  };

  const handleConfirm = () => {
    const trimmed = fileName.trim();
    if (!trimmed) {
      setError(t('archive.compress.nameRequired'));
      return;
    }
    // eslint-disable-next-line no-control-regex -- Windows 文件名规则禁止 ASCII 控制字符
    if (!/^[^<>:"/\\|?*\x00-\x1F]+$/.test(trimmed) || trimmed === '.' || trimmed === '..') {
      setError(t('archive.compress.invalidName'));
      return;
    }
    const destination = parentDir ? joinPath(parentDir, trimmed) : trimmed;
    onConfirm({
      format,
      destination,
      compressionLevel: format === 'tar' ? undefined : Number(level),
      conflict,
      ...(supportsPassword(format) && password ? { password } : {}),
    });
  };

  const sourceSummary =
    paths.length === 1
      ? basenamePath(paths[0])
      : t('archive.compress.multiSources', { count: paths.length });

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('archive.compress.title')} size="small">
      <div className="archive-compress-dialog">
        <div className="archive-compress-dialog__body">
          <p className="archive-compress-dialog__sources" title={paths.join('\n')}>
            {sourceSummary}
          </p>

          <div className="archive-compress-dialog__field">
            <label className="archive-compress-dialog__label">{t('archive.compress.format')}</label>
            <Select
              options={formatOptions}
              value={format}
              onChange={handleFormatChange}
              size="small"
            />
          </div>

          <div className="archive-compress-dialog__field">
            <label className="archive-compress-dialog__label">{t('archive.compress.fileName')}</label>
            <Input
              value={fileName}
              onChange={(event) => {
                setFileName(event.target.value);
                if (error) {
                  setError(null);
                }
              }}
              error={Boolean(error)}
              errorMessage={error ?? undefined}
              inputSize="small"
            />
          </div>

          {parentDir && (
            <div className="archive-compress-dialog__field">
              <label className="archive-compress-dialog__label">
                {t('archive.compress.location')}
              </label>
              <div className="archive-compress-dialog__path" title={parentDir}>
                {parentDir}
              </div>
            </div>
          )}

          {format !== 'tar' && (
            <div className="archive-compress-dialog__field">
              <label className="archive-compress-dialog__label">
                {t('archive.compress.level')}
              </label>
              <Select
                options={levelOptions}
                value={level}
                onChange={(value) => setLevel(String(value))}
                size="small"
              />
            </div>
          )}

          {supportsPassword(format) && (
            <div className="archive-compress-dialog__field">
              <label className="archive-compress-dialog__label">
                {t('archive.compress.password')}
              </label>
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={t('archive.compress.passwordPlaceholder')}
                autoComplete="new-password"
                inputSize="small"
              />
            </div>
          )}

          <div className="archive-compress-dialog__field">
            <label className="archive-compress-dialog__label">
              {t('archive.compress.conflict')}
            </label>
            <Select
              options={conflictOptions}
              value={conflict}
              onChange={(value) => setConflict(String(value) as ArchiveConflictPolicy)}
              size="small"
            />
          </div>
        </div>

        <div className="archive-compress-dialog__actions">
          <Button variant="secondary" size="small" onClick={onClose}>
            {t('archive.compress.cancel')}
          </Button>
          <Button variant="primary" size="small" onClick={handleConfirm}>
            {t('archive.compress.confirm')}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
