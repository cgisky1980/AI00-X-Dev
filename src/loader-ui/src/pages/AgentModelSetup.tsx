import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Button } from '@ai00-x/design-system';
import { useI18n } from '@/lib/i18n';

type Model = {
  key: string;
  display: string;
  size_bytes: number;
  available: boolean;
  version: number;
  installed_version?: number;
  install?: { running: boolean; progress: number; error?: string };
};
type Hardware = {
  ram: number; freeRam: number; gpu?: string; vram?: number; freeVram?: number;
  disk?: number; engine: boolean;
};
type Setup = { hardware: Hardware; models: Model[]; current?: string };
const gib = 2 ** 30;
const size = (n?: number) => n == null ? '—' : (n / gib).toFixed(1) + ' GiB';
const installed = (m: Model) => (m.installed_version ?? 0) >= m.version;
const fits = (m: Model, h: Hardware) => m.available && h.engine &&
  (installed(m) || h.disk == null || h.disk >= m.size_bytes + gib / 2);

export function recommendation(models: Model[], h: Hardware) {
  const candidates = models.filter(m => fits(m, h)).sort((a,b) => b.size_bytes - a.size_bytes);
  const budget = h.freeVram != null ? h.freeVram * 0.72 : Math.min(h.freeRam * 0.45, 3 * gib);
  return candidates.find(m => m.size_bytes + gib / 2 <= budget &&
    h.ram >= m.size_bytes * 1.5 + 3 * gib)?.key;
}

export function AgentModelSetup({ done }: { done: () => void }) {
  const { t } = useI18n();
  const [setup, setSetup] = useState<Setup>();
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');

  async function install(model: Model, automatic: boolean, cancelled = () => false) {
    setBusy(true);
    setProgress(0);
    setError('');
    try {
      if (!installed(model)) {
        await invoke('install_local_model', { id: model.key, version: model.version });
        while (!cancelled()) {
          await new Promise(resolve => setTimeout(resolve, 650));
          const catalog = await invoke<Model[]>('local_model_catalog', { refresh: false });
          const item = catalog.find(m => m.key === model.key);
          if (!item || item.install?.error) throw Error(item?.install?.error || 'Missing model');
          if (installed(item)) break;
          if (!item.install?.running) throw Error('Install interrupted');
          setProgress(item.install.progress);
        }
      }
      if (cancelled()) return;
      if (!automatic) await invoke('select_agent_model', { id: model.key });
      done();
    } catch (e) {
      if (cancelled()) return;
      console.warn('[agent-model]', String(e));
      setError(automatic ? t('agentDeferred') : t('agentFailed'));
      if (automatic) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (!cancelled()) done();
      } else setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void invoke<Setup | null>('agent_model_setup').then(data => {
      if (cancelled) return;
      if (!data || !data.models.length) return done();
      const current = data.models.find(m => m.key === data.current);
      if (current && (installed(current) || !fits(current, data.hardware))) return done();
      setSetup(data);
      select(current?.key ?? recommendation(data.models, data.hardware) ?? '');
      if (current) void install(current, true, () => cancelled);
    }).catch(e => {
      console.warn('[agent-model]', String(e));
      if (!cancelled) done();
    });
    return () => { cancelled = true; };
  }, []);

  if (!setup) return <div role="status" className="grid h-full place-items-center">{t('agentDetect')}</div>;
  const { models, hardware: h } = setup;
  const recommended = recommendation(models, h);
  const choice = models.find(m => m.key === selected);
  return <section className="mx-auto flex h-full max-w-xl flex-col gap-3 overflow-auto p-8 text-sm">
    <h1 className="text-xl font-semibold">{t(setup.current ? 'agentUpdating' : 'agentChoose')}</h1>
    <p>{t('agentHint')}</p>
    <div className="rounded-lg bg-[var(--color-bg-sunken)] p-3 text-xs">
      <p>{h.gpu || t('agentCpu')} · {t('agentVram')} {size(h.freeVram)} / {size(h.vram)}</p>
      <p>{t('agentRam')} {size(h.ram)} · {t('agentDisk')} {size(h.disk)}</p>
    </div>
    {!h.engine && <p role="alert">{t('agentEngineMissing')}</p>}
    {h.engine && !recommended && !setup.current && <p role="status">{t('agentLimited')}</p>}
    {!setup.current && <fieldset disabled={busy} className="flex flex-col gap-2">
      {models.map(m => <label key={m.key} className="flex cursor-pointer items-center gap-3 rounded-lg bg-[var(--color-bg-card)] p-3">
        <input type="radio" name="agent-model" className="accent-[var(--color-accent-500)]"
          checked={selected === m.key} disabled={!fits(m,h)} onChange={() => select(m.key)} />
        <span className="flex-1 font-medium">{m.display}</span>
        {m.key === recommended && <strong>{t('agentRecommended')}</strong>}
        <span className="font-mono text-xs tabular-nums">{installed(m) ? t('agentInstalled') :
          h.engine && !fits(m,h) ? t('agentNoSpace') : size(m.size_bytes)}</span>
      </label>)}
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    {busy && <div role="status">
      <p>{choice?.display} · {t('agentDownloading')} {progress}%</p>
      <progress className="w-full" max={100} value={progress} />
    </div>}
    {!busy && <div className="mt-auto flex justify-end gap-2">
      <Button variant="ghost" onClick={() => {
        setBusy(true);
        void invoke('select_agent_model', { id: null }).catch(console.warn).finally(done);
      }}>{t('agentSkip')}</Button>
      <Button variant="primary" disabled={!choice || !fits(choice,h)}
        onClick={() => choice && void install(choice,false)}>
        {t(choice && installed(choice) ? 'agentUse' : 'agentDownload')}
      </Button>
    </div>}
  </section>;
}
