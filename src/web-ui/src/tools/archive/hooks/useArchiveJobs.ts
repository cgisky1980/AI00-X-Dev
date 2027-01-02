import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveAPI } from '@/infrastructure/api';
import type {
  ArchiveConflictPolicy,
  ArchiveFormat,
} from '@/infrastructure/api/service-api/ArchiveAPI';
import { useNotification } from '@/shared/notification-system';
import { basenamePath, dirnameAbsolutePath, joinPath } from '@/shared/utils/pathUtils';
import { archiveStem, defaultArchiveDestination } from '../utils';
import type { ArchiveTaskState, CompressDialogRequest, CompressOptions } from '../types';

interface UseArchiveJobsOptions {
  onCompleted?: () => void;
}

interface PendingExtract {
  archivePath: string;
  destination: string;
  conflict: ArchiveConflictPolicy;
  entries?: string[];
}

export interface ArchivePasswordPrompt extends PendingExtract {
  invalid: boolean;
}

export function useArchiveJobs({ onCompleted }: UseArchiveJobsOptions = {}) {
  const { t } = useTranslation('panels/files');
  const notification = useNotification();
  const [task, setTask] = useState<ArchiveTaskState | null>(null);
  const [compressRequest, setCompressRequest] = useState<CompressDialogRequest | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<ArchivePasswordPrompt | null>(null);

  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;
  const tRef = useRef(t);
  tRef.current = t;
  const notificationRef = useRef(notification);
  notificationRef.current = notification;
  const pendingRef = useRef<Map<string, PendingExtract>>(new Map());
  const passwordCacheRef = useRef<Map<string, string>>(new Map());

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
        pendingRef.current.delete(event.jobId);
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
        const pending = pendingRef.current.get(event.jobId);
        pendingRef.current.delete(event.jobId);
        if (event.cancelled) {
          setTask((prev) => (prev && prev.jobId === event.jobId ? null : prev));
          notify.info(translate('archive.notifications.cancelled'));
          return;
        }
        if (
          (event.code === 'password_required' || event.code === 'invalid_password') &&
          pending
        ) {
          if (event.code === 'invalid_password') {
            passwordCacheRef.current.delete(pending.archivePath);
          }
          setTask((prev) => (prev && prev.jobId === event.jobId ? null : prev));
          setPasswordPrompt({ ...pending, invalid: event.code === 'invalid_password' });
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
    async (
      archivePath: string,
      destination: string,
      conflict: ArchiveConflictPolicy = 'rename',
      password?: string,
      entries?: string[]
    ) => {
      const effectivePassword = password ?? passwordCacheRef.current.get(archivePath);
      try {
        const { jobId } = await archiveAPI.extract({
          archivePath,
          destination,
          conflict,
          ...(effectivePassword ? { password: effectivePassword } : {}),
          ...(entries && entries.length > 0 ? { entries } : {}),
        });
        pendingRef.current.set(jobId, { archivePath, destination, conflict, entries });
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
          ...(options.password ? { password: options.password } : {}),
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

  const extractWithPolicy = useCallback(
    (
      archivePath: string,
      destination: string,
      conflict: ArchiveConflictPolicy,
      entries?: string[]
    ) => {
      void startExtract(archivePath, destination, conflict, undefined, entries);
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

  const submitPassword = useCallback(
    (password: string) => {
      const prompt = passwordPrompt;
      setPasswordPrompt(null);
      if (!prompt || !password) {
        return;
      }
      passwordCacheRef.current.set(prompt.archivePath, password);
      void startExtract(prompt.archivePath, prompt.destination, prompt.conflict, password, prompt.entries);
    },
    [passwordPrompt, startExtract]
  );

  const cancelPassword = useCallback(() => {
    setPasswordPrompt(null);
  }, []);

  return {
    task,
    compressRequest,
    passwordPrompt,
    extractHere,
    extractToFolder,
    extractWithPolicy,
    extractTo,
    compressQuick,
    openCompressDialog,
    closeCompressDialog,
    confirmCompress,
    cancelTask,
    dismissTask,
    submitPassword,
    cancelPassword,
  };
}
