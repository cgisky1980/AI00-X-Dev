import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveAPI } from '@/infrastructure/api';
import type { ArchiveFormat } from '@/infrastructure/api/service-api/ArchiveAPI';
import { useNotification } from '@/shared/notification-system';
import { basenamePath, dirnameAbsolutePath, joinPath } from '@/shared/utils/pathUtils';
import { archiveStem, defaultArchiveDestination } from '../utils';
import type { ArchiveTaskState, CompressDialogRequest, CompressOptions } from '../types';

interface UseArchiveJobsOptions {
  onCompleted?: () => void;
}

export function useArchiveJobs({ onCompleted }: UseArchiveJobsOptions = {}) {
  const { t } = useTranslation('panels/files');
  const notification = useNotification();
  const [task, setTask] = useState<ArchiveTaskState | null>(null);
  const [compressRequest, setCompressRequest] = useState<CompressDialogRequest | null>(null);

  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;
  const tRef = useRef(t);
  tRef.current = t;
  const notificationRef = useRef(notification);
  notificationRef.current = notification;

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlisteners.push(unlisten);
          }
        })
        .catch(() => {
          // 事件订阅失败时任务仍会通过命令返回 jobId，不阻塞入口
        });
    };

    register(
      archiveAPI.onProgress((event) => {
        setTask((prev) =>
          prev && prev.jobId === event.jobId ? { ...prev, progress: event } : prev
        );
      })
    );

    register(
      archiveAPI.onDone((event) => {
        setTask((prev) => {
          if (!prev || prev.jobId !== event.jobId) {
            return prev;
          }
          if (event.operation === 'extract' && event.extract) {
            return { ...prev, status: 'done', extractOutcome: event.extract };
          }
          if (event.operation === 'create' && event.create) {
            return { ...prev, status: 'done', createOutcome: event.create };
          }
          return { ...prev, status: 'done' };
        });
        const translate = tRef.current;
        const notify = notificationRef.current;
        if (event.operation === 'extract' && event.extract) {
          const skipped = event.extract.skippedEntries;
          notify.success(
            skipped > 0
              ? translate('archive.notifications.extractSuccessSkipped', {
                  files: event.extract.extractedFiles,
                  skipped,
                })
              : translate('archive.notifications.extractSuccess', {
                  files: event.extract.extractedFiles,
                })
          );
        } else if (event.operation === 'create' && event.create) {
          notify.success(
            translate('archive.notifications.compressSuccess', {
              path: basenamePath(event.create.archivePath),
            })
          );
        }
        onCompletedRef.current?.();
      })
    );

    register(
      archiveAPI.onError((event) => {
        const translate = tRef.current;
        const notify = notificationRef.current;
        if (event.cancelled) {
          setTask((prev) => (prev && prev.jobId === event.jobId ? null : prev));
          notify.info(translate('archive.notifications.cancelled'));
          return;
        }
        setTask((prev) =>
          prev && prev.jobId === event.jobId
            ? { ...prev, status: 'error', errorMessage: event.message }
            : prev
        );
        notify.error(translate('archive.notifications.failed', { error: event.message }));
      })
    );

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  const startExtract = useCallback(
    async (archivePath: string, destination: string, conflict: 'rename' | 'overwrite' | 'skip' = 'rename') => {
      try {
        const { jobId } = await archiveAPI.extract({ archivePath, destination, conflict });
        setTask({
          jobId,
          operation: 'extract',
          title: t('archive.task.extractTitle', { name: basenamePath(archivePath) }),
          status: 'running',
          progress: null,
        });
      } catch (error) {
        notification.error(t('archive.notifications.startFailed', { error: String(error) }));
      }
    },
    [t, notification]
  );

  const startCompress = useCallback(
    async (paths: string[], options: CompressOptions) => {
      if (paths.length === 0) {
        return;
      }
      try {
        const { jobId } = await archiveAPI.create({
          sources: paths,
          destination: options.destination,
          format: options.format,
          compressionLevel: options.compressionLevel,
          conflict: options.conflict,
        });
        const name =
          paths.length === 1
            ? basenamePath(paths[0])
            : t('archive.task.multiSources', { count: paths.length });
        setTask({
          jobId,
          operation: 'create',
          title: t('archive.task.compressTitle', { name }),
          status: 'running',
          progress: null,
        });
      } catch (error) {
        notification.error(t('archive.notifications.startFailed', { error: String(error) }));
      }
    },
    [t, notification]
  );

  const extractHere = useCallback(
    (archivePath: string) => {
      const destination = dirnameAbsolutePath(archivePath);
      if (!destination) {
        return;
      }
      void startExtract(archivePath, destination, 'rename');
    },
    [startExtract]
  );

  const extractToFolder = useCallback(
    (archivePath: string) => {
      const parent = dirnameAbsolutePath(archivePath);
      const folderName = archiveStem(archivePath) || 'extracted';
      const destination = parent ? joinPath(parent, folderName) : folderName;
      void startExtract(archivePath, destination, 'rename');
    },
    [startExtract]
  );

  const extractTo = useCallback(
    async (archivePath: string) => {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const picked = await open({
          directory: true,
          multiple: false,
          title: t('archive.notifications.pickDestination'),
        });
        if (typeof picked === 'string' && picked) {
          await startExtract(archivePath, picked, 'rename');
        }
      } catch (error) {
        notification.error(t('archive.notifications.startFailed', { error: String(error) }));
      }
    },
    [startExtract, t, notification]
  );

  const compressQuick = useCallback(
    (paths: string[], format: ArchiveFormat) => {
      if (paths.length === 0) {
        return;
      }
      void startCompress(paths, {
        format,
        destination: defaultArchiveDestination(paths, format),
        conflict: 'rename',
      });
    },
    [startCompress]
  );

  const openCompressDialog = useCallback((request: CompressDialogRequest) => {
    setCompressRequest(request);
  }, []);

  const closeCompressDialog = useCallback(() => {
    setCompressRequest(null);
  }, []);

  const confirmCompress = useCallback(
    (options: CompressOptions) => {
      const request = compressRequest;
      setCompressRequest(null);
      if (!request) {
        return;
      }
      void startCompress(request.paths, options);
    },
    [compressRequest, startCompress]
  );

  const cancelTask = useCallback(async () => {
    if (!task || task.status !== 'running') {
      return;
    }
    try {
      await archiveAPI.cancel(task.jobId);
    } catch (error) {
      notification.error(t('archive.notifications.startFailed', { error: String(error) }));
    }
  }, [task, t, notification]);

  const dismissTask = useCallback(() => {
    setTask(null);
  }, []);

  return {
    task,
    compressRequest,
    extractHere,
    extractToFolder,
    extractTo,
    compressQuick,
    openCompressDialog,
    closeCompressDialog,
    confirmCompress,
    cancelTask,
    dismissTask,
  };
}
