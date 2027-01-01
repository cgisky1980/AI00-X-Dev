import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, AudioLines, Check, CheckCircle2, Download, Mic, RefreshCw, Sparkles } from 'lucide-react';
import { useInteractionStore } from '@/tools/vrm/store/interactionStore';
import {
  ConfigPageLayout,
  ConfigPageContent,
  ConfigPageHeader,
  ConfigPageSection,
} from './common';
import { VoiceEngineStatusSection } from './VoiceConfig';
import './VoiceConfig.scss';
import './VoiceModelsConfig.scss';

interface AsrEngineStatus {
  engine: string;
  tinyasr_installed: boolean;
  packs: string[];
  qwen_installed: boolean;
}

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

function AsrEngineSection() {
  const { t } = useTranslation('settings/voice');
  const [status, setStatus] = useState<AsrEngineStatus | null>(null);
  const [switching, setSwitching] = useState(false);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [updates, setUpdates] = useState<ModelUpdateInfo[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; percent: number; current: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const active = status?.engine === 'qwen' ? 'qwen' : 'tinyasr';
  const packs = status?.packs ?? [];
  const packLabel = (pack: string) => {
    if (pack === 'zh') return t('asrEngine.packZh');
    if (pack === 'en-es-it-pt') return t('asrEngine.packEn');
    return pack;
  };

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await invoke<AsrEngineStatus>('get_asr_engine_status'));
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
      const result = await invoke<CheckResult>('check_asr_optional_updates');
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

  const switchEngine = useCallback(async (engine: 'tinyasr' | 'qwen') => {
    setSwitching(true);
    setError(null);
    setMessage(null);
    try {
      await invoke('set_asr_engine', { engine });
      await loadStatus();
      setMessage(t('asrEngine.switchedTo', {
        engine: engine === 'qwen' ? t('asrEngine.qwenName') : t('asrEngine.tinyName'),
      }));
    } catch (e) {
      setError(errorText(e));
      await loadStatus();
    } finally {
      setSwitching(false);
    }
  }, [loadStatus, t]);

  const handleSelectQwen = useCallback(async () => {
    if (active === 'qwen') return;
    setMessage(null);
    setError(null);
    const missing = await checkQwenModels();
    if (missing === null) return;
    if (missing.length === 0) {
      await switchEngine('qwen');
    }
  }, [active, checkQwenModels, switchEngine]);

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
      setProgress({ done: 0, total: totalBytes, percent: 0, current: list[0]?.name ?? '' });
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
      setProgress({ done: totalBytes, total: totalBytes, percent: 100, current: '' });
      setUpdates([]);
      await switchEngine('qwen');
      setMessage(t('asrEngine.downloadDone'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  }, [checkQwenModels, switchEngine, t, updates]);

  const busy = switching || downloading || checking;
  const missingCount = updates?.length ?? 0;
  const missingMb = Math.ceil((updates?.reduce((sum, item) => sum + item.size, 0) ?? 0) / 1048576);

  const engineTags = (items: Array<{ key: string; label: string }>, installed?: boolean) => (
    <span className="ai00-x-tts-engine__tags">
      {items.map((item) => (
        <span key={item.key} className="ai00-x-tts-engine__tag">{item.label}</span>
      ))}
      {installed !== undefined && (
        <span className={`ai00-x-tts-engine__tag ai00-x-tts-engine__tag--status ${installed ? 'is-installed' : ''}`}>
          <span className="ai00-x-tts-engine__dot" aria-hidden="true" />
          {installed ? t('asrEngine.installed') : t('asrEngine.notInstalled')}
        </span>
      )}
    </span>
  );

  return (
    <ConfigPageSection
      title={t('asrEngine.title')}
      description={t('asrEngine.description')}
      extra={
        <button
          type="button"
          className="ai00-x-voice-config__refresh-btn"
          onClick={() => void loadStatus()}
          disabled={busy}
          title={t('asrEngine.refresh')}
        >
          <RefreshCw size={14} className={busy ? 'is-spinning' : ''} />
        </button>
      }
    >
      <div className="ai00-x-tts-engine">
        <div className={`ai00-x-tts-engine__card ${active === 'tinyasr' ? 'is-active' : ''}`}>
          <button
            type="button"
            className="ai00-x-tts-engine__main"
            onClick={() => void switchEngine('tinyasr')}
            disabled={busy || active === 'tinyasr'}
            aria-pressed={active === 'tinyasr'}
          >
            <span className="ai00-x-tts-engine__head">
              <span className="ai00-x-tts-engine__icon" aria-hidden="true">
                <Mic size={16} />
              </span>
              <span className="ai00-x-tts-engine__name">{t('asrEngine.tinyName')}</span>
              <span className="ai00-x-tts-engine__badge">{t('asrEngine.defaultBadge')}</span>
              {active === 'tinyasr' && (
                <span className="ai00-x-tts-engine__active">
                  <Check size={12} />
                  {t('asrEngine.active')}
                </span>
              )}
            </span>
            <span className="ai00-x-tts-engine__desc">{t('asrEngine.tinyDesc')}</span>
            {engineTags(
              [
                { key: 'cpu', label: t('asrEngine.tagCpu') },
                { key: 'lang', label: t('asrEngine.tagLanguages') },
                { key: 'size', label: t('asrEngine.tagSize') },
              ],
              status?.tinyasr_installed ?? false,
            )}
          </button>
          <div className="ai00-x-tts-engine__footer">
            {active !== 'tinyasr' && (
              <button
                type="button"
                className="ai00-x-tts-engine__btn is-primary"
                onClick={() => void switchEngine('tinyasr')}
                disabled={busy}
              >
                <span>{t('asrEngine.enableTinyasr')}</span>
              </button>
            )}
            <span className="ai00-x-tts-engine__missing">
              {packs.length > 0
                ? t('asrEngine.installedPacks', { packs: packs.map(packLabel).join(' · ') })
                : t('asrEngine.noPacks')}
            </span>
          </div>
        </div>

        <div className={`ai00-x-tts-engine__card ${active === 'qwen' ? 'is-active' : ''}`}>
          <button
            type="button"
            className="ai00-x-tts-engine__main"
            onClick={() => void handleSelectQwen()}
            disabled={busy || active === 'qwen'}
            aria-pressed={active === 'qwen'}
          >
            <span className="ai00-x-tts-engine__head">
              <span className="ai00-x-tts-engine__icon" aria-hidden="true">
                <Sparkles size={16} />
              </span>
              <span className="ai00-x-tts-engine__name">{t('asrEngine.qwenName')}</span>
              <span className="ai00-x-tts-engine__badge">{t('asrEngine.optionalBadge')}</span>
              {active === 'qwen' && (
                <span className="ai00-x-tts-engine__active">
                  <Check size={12} />
                  {t('asrEngine.active')}
                </span>
              )}
            </span>
            <span className="ai00-x-tts-engine__desc">{t('asrEngine.qwenDesc')}</span>
            {engineTags(
              [
                { key: 'gpu', label: t('asrEngine.qwenTagGpu') },
                { key: 'lang', label: t('asrEngine.qwenTagLanguages') },
                { key: 'size', label: t('asrEngine.qwenTagSize') },
              ],
              status?.qwen_installed ?? false,
            )}
          </button>

          {active !== 'qwen' && (
            <div className="ai00-x-tts-engine__footer">
              {downloading ? (
                <div className="ai00-x-tts-engine__progress">
                  <div className="ai00-x-tts-engine__progress-meta">
                    <span className="ai00-x-tts-engine__progress-name">
                      {progress?.current
                        ? t('asrEngine.downloading', { name: progress.current })
                        : t('asrEngine.downloadingIdle')}
                    </span>
                    <span>{progress?.percent ?? 0}%</span>
                  </div>
                  <div className="ai00-x-tts-engine__progress-track">
                    <div
                      className="ai00-x-tts-engine__progress-fill"
                      style={{ width: `${progress?.percent ?? 0}%` }}
                    />
                  </div>
                  {progress && progress.total > 0 && (
                    <span className="ai00-x-tts-engine__progress-bytes">
                      {t('asrEngine.progressBytes', {
                        done: Math.floor(progress.done / 1048576),
                        total: Math.ceil(progress.total / 1048576),
                      })}
                    </span>
                  )}
                </div>
              ) : updates && missingCount > 0 ? (
                <>
                  <span className="ai00-x-tts-engine__missing">
                    {t('asrEngine.missingModels', { count: missingCount, mb: missingMb })}
                  </span>
                  <button
                    type="button"
                    className="ai00-x-tts-engine__btn is-primary"
                    onClick={() => void downloadAndEnableQwen()}
                    disabled={busy}
                  >
                    <Download size={14} />
                    <span>{t('asrEngine.downloadAndEnable')}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="ai00-x-tts-engine__btn"
                  onClick={() => void (updates ? switchEngine('qwen') : handleSelectQwen())}
                  disabled={busy}
                >
                  {checking && <RefreshCw size={14} className="is-spinning" />}
                  <span>
                    {checking
                      ? t('asrEngine.checking')
                      : updates
                        ? t('asrEngine.enableQwen')
                        : t('asrEngine.selectQwen')}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="ai00-x-tts-engine__notice is-info">
          <span>{t('asrEngine.extraLanguages')}</span>
        </div>
        {switching && (
          <div className="ai00-x-tts-engine__notice is-info">
            <RefreshCw size={14} className="is-spinning" />
            <span>{t('asrEngine.switching')}</span>
          </div>
        )}
        {message && (
          <div className="ai00-x-tts-engine__notice is-success">
            <CheckCircle2 size={14} />
            <span>{message}</span>
          </div>
        )}
        {error && (
          <div className="ai00-x-tts-engine__notice is-error">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </ConfigPageSection>
  );
}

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

  const active = status?.engine === 'qwen' ? 'qwen' : 'mili';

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
      setMessage(t('ttsEngine.switchedTo', {
        engine: engine === 'qwen' ? t('ttsEngine.qwenName') : t('ttsEngine.miliName'),
      }));
    } catch (e) {
      setError(errorText(e));
      await loadStatus();
    } finally {
      setSwitching(false);
    }
  }, [loadStatus, reloadSpeakers, t]);

  const handleSelectQwen = useCallback(async () => {
    if (active === 'qwen') return;
    setMessage(null);
    setError(null);
    const missing = await checkQwenModels();
    if (missing === null) return;
    if (missing.length === 0) {
      await switchEngine('qwen');
    }
  }, [active, checkQwenModels, switchEngine]);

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
      setProgress({ done: 0, total: totalBytes, percent: 0, current: list[0]?.name ?? '' });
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
      setProgress({ done: totalBytes, total: totalBytes, percent: 100, current: '' });
      setUpdates([]);
      await switchEngine('qwen');
      setMessage(t('ttsEngine.downloadDone'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  }, [checkQwenModels, switchEngine, t, updates]);

  const busy = switching || downloading || checking;
  const missingCount = updates?.length ?? 0;
  const missingMb = Math.ceil((updates?.reduce((sum, item) => sum + item.size, 0) ?? 0) / 1048576);

  const engineTags = (items: Array<{ key: string; label: string }>, installed?: boolean) => (
    <span className="ai00-x-tts-engine__tags">
      {items.map((item) => (
        <span key={item.key} className="ai00-x-tts-engine__tag">{item.label}</span>
      ))}
      {installed !== undefined && (
        <span className={`ai00-x-tts-engine__tag ai00-x-tts-engine__tag--status ${installed ? 'is-installed' : ''}`}>
          <span className="ai00-x-tts-engine__dot" aria-hidden="true" />
          {installed ? t('ttsEngine.installed') : t('ttsEngine.notInstalled')}
        </span>
      )}
    </span>
  );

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
          title={t('ttsEngine.refresh')}
        >
          <RefreshCw size={14} className={busy ? 'is-spinning' : ''} />
        </button>
      }
    >
      <div className="ai00-x-tts-engine">
        <div className={`ai00-x-tts-engine__card ${active === 'mili' ? 'is-active' : ''}`}>
          <button
            type="button"
            className="ai00-x-tts-engine__main"
            onClick={() => void switchEngine('mili')}
            disabled={busy || active === 'mili'}
            aria-pressed={active === 'mili'}
          >
            <span className="ai00-x-tts-engine__head">
              <span className="ai00-x-tts-engine__icon" aria-hidden="true">
                <AudioLines size={16} />
              </span>
              <span className="ai00-x-tts-engine__name">{t('ttsEngine.miliName')}</span>
              <span className="ai00-x-tts-engine__badge">{t('ttsEngine.defaultBadge')}</span>
              {active === 'mili' && (
                <span className="ai00-x-tts-engine__active">
                  <Check size={12} />
                  {t('ttsEngine.active')}
                </span>
              )}
            </span>
            <span className="ai00-x-tts-engine__desc">{t('ttsEngine.miliDesc')}</span>
            {engineTags(
              [
                { key: 'cpu', label: t('ttsEngine.miliTagCpu') },
                { key: 'lang', label: t('ttsEngine.miliTagBilingual') },
                { key: 'voices', label: t('ttsEngine.miliTagVoices') },
                { key: 'size', label: t('ttsEngine.miliTagSize') },
              ],
              status?.mili_installed ?? false,
            )}
          </button>
          {active !== 'mili' && (
            <div className="ai00-x-tts-engine__footer">
              <button
                type="button"
                className="ai00-x-tts-engine__btn is-primary"
                onClick={() => void switchEngine('mili')}
                disabled={busy}
              >
                <span>{t('ttsEngine.enableMili')}</span>
              </button>
            </div>
          )}
        </div>

        <div className={`ai00-x-tts-engine__card ${active === 'qwen' ? 'is-active' : ''}`}>
          <button
            type="button"
            className="ai00-x-tts-engine__main"
            onClick={() => void handleSelectQwen()}
            disabled={busy || active === 'qwen'}
            aria-pressed={active === 'qwen'}
          >
            <span className="ai00-x-tts-engine__head">
              <span className="ai00-x-tts-engine__icon" aria-hidden="true">
                <Sparkles size={16} />
              </span>
              <span className="ai00-x-tts-engine__name">{t('ttsEngine.qwenName')}</span>
              <span className="ai00-x-tts-engine__badge">{t('ttsEngine.optionalBadge')}</span>
              {active === 'qwen' && (
                <span className="ai00-x-tts-engine__active">
                  <Check size={12} />
                  {t('ttsEngine.active')}
                </span>
              )}
            </span>
            <span className="ai00-x-tts-engine__desc">{t('ttsEngine.qwenDesc')}</span>
            {engineTags(
              [
                { key: 'gpu', label: t('ttsEngine.qwenTagGpu') },
                { key: 'lang', label: t('ttsEngine.qwenTagBilingual') },
                { key: 'voices', label: t('ttsEngine.qwenTagVoices') },
                { key: 'size', label: t('ttsEngine.qwenTagSize') },
              ],
              status?.qwen_installed ?? false,
            )}
          </button>

          {active !== 'qwen' && (
            <div className="ai00-x-tts-engine__footer">
              {downloading ? (
                <div className="ai00-x-tts-engine__progress">
                  <div className="ai00-x-tts-engine__progress-meta">
                    <span className="ai00-x-tts-engine__progress-name">
                      {progress?.current
                        ? t('ttsEngine.downloading', { name: progress.current })
                        : t('ttsEngine.downloadingIdle')}
                    </span>
                    <span>{progress?.percent ?? 0}%</span>
                  </div>
                  <div className="ai00-x-tts-engine__progress-track">
                    <div
                      className="ai00-x-tts-engine__progress-fill"
                      style={{ width: `${progress?.percent ?? 0}%` }}
                    />
                  </div>
                  {progress && progress.total > 0 && (
                    <span className="ai00-x-tts-engine__progress-bytes">
                      {t('ttsEngine.progressBytes', {
                        done: Math.floor(progress.done / 1048576),
                        total: Math.ceil(progress.total / 1048576),
                      })}
                    </span>
                  )}
                </div>
              ) : updates && missingCount > 0 ? (
                <>
                  <span className="ai00-x-tts-engine__missing">
                    {t('ttsEngine.missingModels', { count: missingCount, mb: missingMb })}
                  </span>
                  <button
                    type="button"
                    className="ai00-x-tts-engine__btn is-primary"
                    onClick={() => void downloadAndEnableQwen()}
                    disabled={busy}
                  >
                    <Download size={14} />
                    <span>{t('ttsEngine.downloadAndEnable')}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="ai00-x-tts-engine__btn"
                  onClick={() => void (updates ? switchEngine('qwen') : handleSelectQwen())}
                  disabled={busy}
                >
                  {checking && <RefreshCw size={14} className="is-spinning" />}
                  <span>
                    {checking
                      ? t('ttsEngine.checking')
                      : updates
                        ? t('ttsEngine.enableQwen')
                        : t('ttsEngine.selectQwen')}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        {switching && (
          <div className="ai00-x-tts-engine__notice is-info">
            <RefreshCw size={14} className="is-spinning" />
            <span>{t('ttsEngine.switching')}</span>
          </div>
        )}
        {message && (
          <div className="ai00-x-tts-engine__notice is-success">
            <CheckCircle2 size={14} />
            <span>{message}</span>
          </div>
        )}
        {error && (
          <div className="ai00-x-tts-engine__notice is-error">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}
      </div>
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
        <AsrEngineSection />
        <TtsEngineSection />
        <VoiceEngineStatusSection />
      </ConfigPageContent>
    </ConfigPageLayout>
  );
};

export default VoiceModelsConfig;
