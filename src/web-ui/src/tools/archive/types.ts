import type {
  ArchiveConflictPolicy,
  ArchiveCreateOutcome,
  ArchiveExtractOutcome,
  ArchiveFormat,
  ArchiveProgressEvent,
} from '@/infrastructure/api/service-api/ArchiveAPI';

export type ArchiveOperation = 'extract' | 'create';

export interface ArchiveTaskState {
  jobId: string;
  operation: ArchiveOperation;
  title: string;
  status: 'running' | 'done' | 'error';
  progress: ArchiveProgressEvent | null;
  extractOutcome?: ArchiveExtractOutcome;
  createOutcome?: ArchiveCreateOutcome;
  errorMessage?: string;
}

export interface CompressDialogRequest {
  paths: string[];
  isDirectory: boolean;
  defaultFormat?: ArchiveFormat;
}

export interface CompressOptions {
  format: ArchiveFormat;
  destination: string;
  compressionLevel?: number;
  conflict: ArchiveConflictPolicy;
  password?: string;
}
