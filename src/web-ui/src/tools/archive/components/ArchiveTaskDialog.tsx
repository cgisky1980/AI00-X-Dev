import React from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button } from '@/component-library';
import { formatBytes } from '../utils';
import type { ArchiveTaskState } from '../types';
import './ArchiveTaskDialog.scss';

interface ArchiveTaskDialogProps {
  task: ArchiveTaskState | null;
  onCancel: () => void;
  onClose: () => void;
}

export const ArchiveTaskDialog: React.FC<ArchiveTaskDialogProps> = ({ task, onCancel, onClose }) => {
  const { t } = useTranslation('panels/files');
  if (!task) {
    return null;
  }

  const running = task.status === 'running';
  const progress = task.progress;
  const totalBytes = progress?.totalBytes ?? 0;
  const processedBytes = progress?.processedBytes ?? 0;
  const totalEntries = progress?.totalEntries ?? 0;
  const processedEntries = progress?.processedEntries ?? 0;
  const determinate = totalBytes > 0;
  const percent = determinate ? Math.min(100, Math.round((processedBytes / totalBytes) * 100)) : 0;
  const phaseLabel =
    task.operation === 'extract' ? t('archive.task.extracting') : t('archive.task.compressing');

  const skipped = task.extractOutcome?.skippedEntries ?? 0;

  return (
    <Modal
      isOpen
      onClose={running ? () => {} : onClose}
      title={task.title}
      size="small"
      showCloseButton={!running}
      closeOnOverlayClick={!running}
    >
      <div className="archive-task-dialog">
        <div className="archive-task-dialog__body">
          {running && (
            <>
              <div className="archive-task-dialog__status">
                <span>{phaseLabel}</span>
                {progress?.currentEntry && (
                  <span className="archive-task-dialog__entry" title={progress.currentEntry}>
                    {progress.currentEntry}
                  </span>
                )}
              </div>
              <div
                className={`archive-task-dialog__track${
                  determinate ? '' : ' archive-task-dialog__track--indeterminate'
                }`}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={determinate ? 100 : undefined}
                aria-valuenow={determinate ? percent : undefined}
              >
                <div
                  className="archive-task-dialog__fill"
                  style={determinate ? { width: `${percent}%` } : undefined}
                />
              </div>
              <div className="archive-task-dialog__stats">
                <span>
                  {determinate
                    ? `${formatBytes(processedBytes)} / ${formatBytes(totalBytes)}`
                    : formatBytes(processedBytes)}
                </span>
                {totalEntries > 0 && (
                  <span>
                    {t('archive.task.entriesProgress', {
                      processed: processedEntries,
                      total: totalEntries,
                    })}
                  </span>
                )}
              </div>
            </>
          )}

          {task.status === 'done' && (
            <div className="archive-task-dialog__result">
              {task.extractOutcome && (
                <>
                  <p className="archive-task-dialog__result-line">
                    {t('archive.task.extractResult', {
                      files: task.extractOutcome.extractedFiles,
                      size: formatBytes(task.extractOutcome.bytesWritten),
                    })}
                  </p>
                  {skipped > 0 && (
                    <p className="archive-task-dialog__result-line">
                      {t('archive.task.skipped', { count: skipped })}
                    </p>
                  )}
                  <p
                    className="archive-task-dialog__result-path"
                    title={task.extractOutcome.destination}
                  >
                    {task.extractOutcome.destination}
                  </p>
                </>
              )}
              {task.createOutcome && (
                <>
                  <p className="archive-task-dialog__result-line">
                    {t('archive.task.createResult', {
                      entries: task.createOutcome.entries,
                      size: formatBytes(task.createOutcome.archiveBytes),
                    })}
                  </p>
                  <p
                    className="archive-task-dialog__result-path"
                    title={task.createOutcome.archivePath}
                  >
                    {task.createOutcome.archivePath}
                  </p>
                </>
              )}
            </div>
          )}

          {task.status === 'error' && (
            <div className="archive-task-dialog__error" role="alert">
              {task.errorMessage ?? t('archive.task.failed')}
            </div>
          )}
        </div>

        <div className="archive-task-dialog__actions">
          {running ? (
            <Button variant="secondary" size="small" onClick={onCancel}>
              {t('archive.task.cancel')}
            </Button>
          ) : (
            <Button variant="primary" size="small" onClick={onClose}>
              {t('archive.task.close')}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
};
