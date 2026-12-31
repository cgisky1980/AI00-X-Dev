import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Select, type SelectOption } from '@/component-library';
import { notificationService } from '@/shared/notification-system';
import { createLogger } from '@/shared/utils/logger';
import { configManager } from '../services/ConfigManager';
import { ConfigPageRow } from './common';

const log = createLogger('LocalGgufContextConfig');

interface Options {
  context?: number | null;
  expertMb?: number | null;
  mtp?: boolean;
  kvmem?: boolean;
  ngram?: boolean;
}

interface GgufContextRow {
  custom?: Options | null;
  moe: boolean;
  recurrent: boolean;
  hasMtp: boolean;
  running: boolean;
  plan: {
    gpu: boolean;
    budgetMb: number;
    asrMb: number;
    ttsMb: number;
    learned: boolean;
    expertMb: number;
    mode: 'plain' | 'mtp' | 'kvmem';
    testing: boolean;
  };
  ggufPath: string;
  display: string;
  trainedContext: number;
  autoContext: number;
  manualContext?: number | null;
  effectiveContext: number;
  kvBytesPerToken: number;
  kvBytes: number;
  weightBytes: number;
  estimatedVramBytes: number;
  totalVramBytes?: number | null;
  overrideRaw?: string | null;
  autoBudgetPercent: number;
  auxEngineReserveBytes: number;
  overBudget: boolean;
}

const CONTEXT_LADDER = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];

const formatTokens = (tokens: number): string => {
  if (tokens >= 1048576) {
    const m = tokens / 1048576;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1024) return `${Math.round(tokens / 1024)}K`;
  return String(tokens);
};

const formatBytes = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export const LocalGgufContextConfig: React.FC<{path?: string}> = ({path}) => {
  const { t } = useTranslation('settings/ai-model');
  const [rows, setRows] = useState<GgufContextRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<GgufContextRow[]>('gguf_context_infos');
      setRows(path ? list.filter(row => row.ggufPath.replaceAll('\\', '/') === path.replaceAll('\\', '/')) : list);
    } catch (error) {
      log.warn('Failed to load local GGUF context infos', error);
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSelect = useCallback(
    async (row: GgufContextRow, selected: Options | null) => {
      setSavingKey(row.ggufPath);
      try {
        const stored = await configManager.getConfig<Record<string, string | Options>>('ai.local_gguf_context');
        const next: Record<string, string | Options> = { ...(stored ?? {}) };
        if (!selected) {
          delete next[row.ggufPath];
        } else {
          next[row.ggufPath] = selected;
        }
        await configManager.setConfig('ai.local_gguf_context', next);
        await refresh();
        notificationService.success(t('localGgufContext.saved'));
      } catch (error) {
        log.error('Failed to save local GGUF context override', error);
        notificationService.error(
          t('localGgufContext.saveFailed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        await refresh();
      } finally {
        setSavingKey(null);
      }
    },
    [refresh, t],
  );

  if (loading) {
    return (
      <ConfigPageRow label={t('localGgufContext.loading')} align="center">
        <span />
      </ConfigPageRow>
    );
  }

  if (rows.length === 0) {
    return (
      <ConfigPageRow
        label={t('localGgufContext.empty.label')}
        description={t('localGgufContext.empty.description')}
        align="center"
      >
        <span />
      </ConfigPageRow>
    );
  }

  return (
    <>
      {rows.map((row) => {
        const options: SelectOption[] = [
          {
            value: 'auto',
            label: t('localGgufContext.autoOption', { value: formatTokens(row.autoContext) }),
          },
        ];
        for (const tokens of CONTEXT_LADDER) {
          if (tokens > row.trainedContext) break;
          options.push({ value: String(tokens), label: formatTokens(tokens) });
        }
        if (row.manualContext != null) {
          const manualValue = String(row.manualContext);
          if (!options.some((option) => String(option.value) === manualValue)) {
            options.push({ value: manualValue, label: formatTokens(row.manualContext) });
          }
        }
        const custom = row.custom;
        const save = (patch: Options | null) => void handleSelect(row, patch && {...custom, ...patch});
        const label = (key: string) => t(`localGgufContext.${key}`);
        const flags = (['mtp','kvmem','ngram'] as const).filter(key => !row.recurrent && (key !== 'mtp' || row.hasMtp));
        const expertValues = Array.from(new Set([0,512,1024,2048,4096,8192,12288,16384,24576,32768,49152,65536,custom?.expertMb ?? 0])).filter(n => n <= row.weightBytes / 1048576);
        const meta = t('localGgufContext.modelMeta', {
          trained: formatTokens(row.trainedContext),
          auto: formatTokens(row.autoContext),
          effective: formatTokens(row.effectiveContext),
          vram: formatBytes(row.estimatedVramBytes),
          kv: formatBytes(row.kvBytes),
        });
        const plan = row.plan;
        const description = [
          label(row.running ? 'running' : 'preview'), plan.gpu ? 'GPU' : 'CPU', meta,
          label(plan.learned ? 'learned' : 'estimate'),
          !custom && plan.gpu && !row.recurrent && (
            plan.mode === 'plain'
              ? label('baseline')
              : t(plan.testing ? 'localGgufContext.testing' : 'localGgufContext.selected', {
                  mode: plan.mode === 'mtp' ? 'MTP' : 'KVMem',
                })
          ),
          t('localGgufContext.reserve', {asr: plan.asrMb, tts: plan.ttsMb, budget: plan.budgetMb}),
          row.moe && `${label('expert')} ${plan.expertMb} MiB`,
          row.overBudget && label('overBudget'),
        ].filter(Boolean).join(' · ');
        return (
          <React.Fragment key={row.ggufPath}>
            <ConfigPageRow label={row.display} description={description} align="center">
              <Select value={custom ? 'custom' : 'auto'} size="small" disabled={!!savingKey}
                options={['auto','custom'].map(value => ({value,label:label(value)}))}
                onChange={v => save(v === 'auto' ? null : {})} />
            </ConfigPageRow>
            {custom && <>
              <ConfigPageRow label={label('context')}>
                <Select value={String(custom.context ?? 'auto')} options={options} size="small" disabled={!!savingKey}
                  onChange={v => save({context:v === 'auto' ? null : Number(v)})} />
              </ConfigPageRow>
              {row.moe && <ConfigPageRow label={label('expert')}>
                <Select size="small" disabled={!!savingKey} value={String(custom.expertMb ?? 'auto')}
                  options={[{value:'auto',label:label('auto')},...expertValues.map(n => ({value:String(n),label:`${n} MiB`}))]}
                  onChange={v => save({expertMb:v === 'auto' ? null : Number(v)})} />
              </ConfigPageRow>}
              {flags.map(key => <ConfigPageRow key={key} label={{mtp:'MTP',kvmem:'KVMem',ngram:'N-gram'}[key]}>
                <Select size="small" disabled={!!savingKey} value={custom[key] ? 'on' : 'off'}
                  options={['off','on'].map(value => ({value,label:label(value)}))}
                  onChange={v => save({...(v === 'on' ? key === 'mtp' ? {ngram:false,kvmem:false} : {mtp:false} : {}),[key]:v === 'on'})} />
              </ConfigPageRow>)}
            </>}
          </React.Fragment>
        );
      })}
    </>
  );
};

export default LocalGgufContextConfig;
