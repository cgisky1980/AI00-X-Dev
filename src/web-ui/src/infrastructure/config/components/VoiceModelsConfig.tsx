import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Download, RefreshCw } from 'lucide-react';
import { useInteractionStore } from '@/tools/vrm/store/interactionStore';
import {
  ConfigPageLayout,
  ConfigPageContent,
  ConfigPageHeader,
  ConfigPageSection,
  ConfigPageRow,
} from './common';
import { VoiceEngineStatusSection } from './VoiceConfig';
import './VoiceConfig.scss';

interface TtsEngineStatus {
  engine: string;
  mili_installed: boolean;
  qwen_installed: boolean;
}

interface ModelUpdateInfo {
  component: string;
  name: string;
  key: string;
  url: string;
  size: number;
  download_url: string;
  available_hosts: Record<string, string>;
  local_hash?: string | null;
  remote_hash: string;
  needs_update: boolean;
}

interface CheckResult {
  has_update: boolean;
  updates: ModelUpdateInfo[];
}

interface DownloadTask {
  task_id: string;
  status: string;
  progress: number;
  total: number;
  error?: string | null;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function TtsEngineSection() {
  const { t } = useTranslation('settings/voice');
  const reloadSpeakers = useInteractionStore((s) => s.reloadSpeakers);
  const [status, setStatus] = useState<TtsEngineStatus | null>(null);
  const [switching, setSwitching] = useState(false);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [updates, setUpdates] = useState<ModelUpdateInfo[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; percent: number; current: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await invoke<TtsEngineStatus>('get_tts_engine_status'));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const checkQwenModels = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      const result = await invoke<CheckResult>('check_tts_optional_updates');
      setUpdates(result.updates);
      return result.updates;
    } catch (e) {
      setUpdates(null);
      setError(errorText(e));
      return null;
    } finally {
      setChecking(false);
    }
  }, []);

  const switchEngine = useCallback(async (engine: 'mili' | 'qwen') => {
    setSwitching(true);
    setError(null);
    setMessage(null);
    try {
      await invoke('set_tts_engine', { engine });
      await loadStatus();
      await reloadSpeakers();
      setMessage(t('ttsEngine.switchedTo', { engine }));
    } catch (e) {
      setError(errorText(e));
      await loadStatus();
    } finally {
      setSwitching(false);
    }
  }, [loadStatus, reloadSpeakers, t]);

  const handleSelectQwen = useCallback(async () => {
    setMessage(null);
    setError(null);
    const missing = await checkQwenModels();
    if (missing === null) return;
    if (missing.length === 0) {
      await switchEngine('qwen');
    }
  }, [checkQwenModels, switchEngine]);

  const downloadAndEnableQwen = useCallback(async () => {
    setDownloading(true);
    setMessage(null);
    setError(null);
    try {
      const list = updates ?? (await checkQwenModels());
      if (!list || list.length === 0) {
        await switchEngine('qwen');
        return;
      }
      const totalBytes = list.reduce((sum, item) => sum + item.size, 0);
      let doneBytes = 0;
      for (const item of list) {
        const taskId = await invoke<string>('download_model', { modelInfo: item });
        let task: DownloadTask | null = null;
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          try {
            task = await invoke<DownloadTask | null>('get_download_progress', { taskId });
          } catch {
            break;
          }
          if (!task || ['Completed', 'Failed', 'Paused'].includes(task.status)) break;
          const currentDone = doneBytes + (task.total > 0 ? Math.min(task.progress, task.total) : 0);
          setProgress({
            done: currentDone,
            total: totalBytes,
            percent: totalBytes > 0 ? Math.min(99, Math.round((currentDone / totalBytes) * 100)) : 0,
            current: item.name,
          });
        }
        if (!task || task.status !== 'Completed') {
          throw new Error(`${item.name}: ${task?.error || task?.status || 'download failed'}`);
        }
        doneBytes += item.size;
      }
      setUpdates([]);
      setProgress({ done: totalBytes, total: totalBytes, percent: 100, current: '' });
      await switchEngine('qwen');
      setMessage(t('ttsEngine.downloadDone'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  }, [checkQwenModels, switchEngine, t, updates]);

  const active = status?.engine === 'qwen' ? 'qwen' : 'mili';
  const busy = switching || downloading || checking;
  const missingCount = updates?.length ?? 0;
  const missingMb = Math.ceil((updates?.reduce((sum, item) => sum + item.size, 0) ?? 0) / 1048576);

  return (
    <ConfigPageSection
      title={t('ttsEngine.title')}
      description={t('ttsEngine.description')}
      extra={
        <button
          type="button"
          className="ai00-x-voice-config__refresh-btn"
          onClick={() => void loadStatus()}
          disabled={busy}
          title={t('ttsEngine.refresh', { defaultValue: '刷新状态' })}
        >
          <RefreshCw size={14} className={busy ? 'is-spinning' : ''} />
        </button>
      }
    >
      <ConfigPageRow
        label={t('ttsEngine.miliName')}
        description={t('ttsEngine.miliDesc')}
        align="center"
      >
        <div className="ai00-x-voice-config__engine-row">
          <span className={`ai00-x-voice-config__status ${status?.mili_installed ? 'is-running' : 'is-stopped'}`}>
            {status?.mili_installed ? t('ttsEngine.installed') : t('ttsEngine.notInstalled')}
          </span>
          {active === 'mili' ? (
            <span className="ai00-x-voice-config__status is-running">{t('ttsEngine.active')}</span>
          ) : (
            <button
              type="button"
              className="ai00-x-voice-config__refresh-btn"
              onClick={() => void switchEngine('mili')}
              disabled={busy}
              title={t('ttsEngine.useEngine')}
            >
              {t('ttsEngine.useEngine')}
            </button>
          )}
        </div>
      </ConfigPageRow>

      <ConfigPageRow
        label={t('ttsEngine.qwenName')}
        description={t('ttsEngine.qwenDesc')}
        align="center"
      >
        <div className="ai00-x-voice-config__engine-row">
          <span className={`ai00-x-voice-config__status ${status?.qwen_installed ? 'is-running' : 'is-stopped'}`}>
            {status?.qwen_installed ? t('ttsEngine.installed') : t('ttsEngine.notInstalled')}
          </span>
          {active === 'qwen' ? (
            <span className="ai00-x-voice-config__status is-running">{t('ttsEngine.active')}</span>
          ) : (
            <button
              type="button"
              className="ai00-x-voice-config__refresh-btn"
              onClick={() => void handleSelectQwen()}
              disabled={busy}
              title={t('ttsEngine.selectQwen')}
            >
              {checking ? t('ttsEngine.checking') : t('ttsEngine.selectQwen')}
            </button>
          )}
        </div>
      </ConfigPageRow>

      {missingCount > 0 && (
        <ConfigPageRow
          label={t('ttsEngine.missingModels', { count: missingCount, mb: missingMb })}
          align="center"
        >
          <button
            type="button"
            className="ai00-x-voice-config__refresh-btn"
            onClick={() => void downloadAndEnableQwen()}
            disabled={busy}
            title={t('ttsEngine.downloadAndEnable')}
          >
            <Download size={14} />
            <span>{t('ttsEngine.downloadAndEnable')}</span>
          </button>
        </ConfigPageRow>
      )}

      {downloading && progress && (
        <ConfigPageRow
          label={t('ttsEngine.downloading', {
            name: progress.current,
            percent: progress.percent,
          })}
          align="center"
        >
          <span className="ai00-x-voice-config__status">
            {progress.percent}% · {Math.floor(progress.done / 1048576)}/{Math.ceil(progress.total / 1048576)} MB
          </span>
        </ConfigPageRow>
      )}

      {switching && (
        <ConfigPageRow label={t('ttsEngine.switching')} align="center">
          <RefreshCw size={14} className="is-spinning" />
        </ConfigPageRow>
      )}

      {message && (
        <ConfigPageRow label={t('ttsEngine.message')} align="center">
          <span className="ai00-x-voice-config__status is-running">{message}</span>
        </ConfigPageRow>
      )}
      {error && (
        <ConfigPageRow label={t('ttsEngine.error')} align="center">
          <span className="ai00-x-voice-config__error-text">{error}</span>
        </ConfigPageRow>
      )}
    </ConfigPageSection>
  );
}

const VoiceModelsConfig: React.FC = () => {
  const { t } = useTranslation('settings/voice');

  return (
    <ConfigPageLayout>
      <ConfigPageHeader
        title={t('voiceModels.title', { defaultValue: 'Voice Models' })}
        subtitle={t('voiceModels.subtitle', { defaultValue: 'ASR and TTS engine management' })}
      />
      <ConfigPageContent>
        <TtsEngineSection />
        <VoiceEngineStatusSection />
      </ConfigPageContent>
    </ConfigPageLayout>
  );
};

export default VoiceModelsConfig;
