import { useEffect, useRef, useState } from 'react';
import { AvatarEditor } from 'aa-avatar-editor';
import { createProfileAvatarHost, saveInstalledAvatar, type ProfileAvatarHost } from 'aa-avatar-host';
import type { AvatarSelection } from 'aa-avatar-contracts';
import { AvatarProfileConflictError, commitAvatarProfile, type MemberProfileV1Response } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { LocationPicker } from './LocationPicker';

const openAvatar = createProfileAvatarHost({ baseUrl: import.meta.env.BASE_URL });

export interface AvatarProfileSetupProps {
  profile: MemberProfileV1Response;
  onUpdated: () => void | Promise<void>;
}

export function AvatarProfileSetup({ profile, onUpdated }: AvatarProfileSetupProps) {
  const { t, locale } = useI18n();
  const [host, setHost] = useState<ProfileAvatarHost>();
  const [selection, setSelection] = useState<AvatarSelection>();
  const [nickname, setNickname] = useState(profile.nickname ?? '');
  const [location, setLocation] = useState(profile.location ?? '');
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'error'>('loading');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const saving = useRef(false);
  const saveController = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    setNickname(profile.nickname ?? '');
    setLocation(profile.location ?? '');
  }, [profile.nickname, profile.location, profile.avatarRevision]);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setError('');
    setHost(undefined);
    setSelection(undefined);
    void openAvatar(profile, controller.signal).then(opened => {
      if (controller.signal.aborted) return;
      setHost(opened);
      setSelection(opened.selection);
      setStatus('ready');
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setStatus('error');
      setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      controller.abort();
      saveController.current?.abort();
    };
  }, [profile, retry]);

  const save = async (next: AvatarSelection) => {
    if (!host || saving.current) return;
    saving.current = true;
    const controller = new AbortController();
    saveController.current = controller;
    setStatus('saving');
    setError('');
    try {
      await saveInstalledAvatar(host.source, next, {
        graph: host.graph,
        expectedAvatarRevision: profile.avatarRevision,
        commit: (patch, signal) => commitAvatarProfile({
          ...patch,
          nickname: nickname.trim() || null,
          ...(location !== (profile.location ?? '') && { location: location.trim() || null }),
        }, signal),
        signal: controller.signal,
      });
      setSelection(next);
      setStatus('saved');
      await onUpdated();
    } catch (reason) {
      if (controller.signal.aborted) return;
      setStatus('error');
      setError(reason instanceof AvatarProfileConflictError
        ? t('avatarProfile.conflict', { defaultValue: '资料已在其他窗口更新，请重试。' })
        : reason instanceof Error ? reason.message : String(reason));
    } finally {
      saveController.current = undefined;
      saving.current = false;
    }
  };

  return (
    <div className="aa-avatar-loader-setup flex h-full min-h-0 flex-col gap-2 overflow-hidden px-4 pb-3 pt-1" data-status={status}>
      {status === 'loading' && <p role="status" className="px-1 py-3 text-sm" style={{ color: 'var(--color-text-muted)' }}>{t('avatarProfile.loading')}</p>}
      {status === 'error' && (
        <div role="alert" className="shrink-0 rounded-lg border p-3" style={{ borderColor: 'var(--color-error-border)', backgroundColor: 'var(--color-error-bg)', color: 'var(--color-error)' }}>
          <p className="text-sm font-medium">{t('avatarProfile.unavailable')}</p>
          {error && <p className="mt-1 text-xs">{error}</p>}
          <button type="button" className="mt-2 rounded-md border px-3 py-1.5 text-xs" style={{ borderColor: 'var(--border-base)' }} onClick={() => setRetry(value => value + 1)}>
            {t('retry')}
          </button>
        </div>
      )}
      {host && selection && (
        <AvatarEditor
          profileGender={profile.gender}
          locale={locale}
          value={selection}
          catalog={host.catalog}
          onSave={save}
          previewHeader={(
            <fieldset disabled={status === 'saving'} className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex items-center gap-2">
                <label htmlFor="aa-avatar-loader-nickname" className="shrink-0 text-xs font-medium" style={{ color: 'var(--color-text-muted)' }}>
                  {t('nickname')}
                </label>
                <input
                  id="aa-avatar-loader-nickname"
                  type="text"
                  value={nickname}
                  onChange={event => setNickname(event.target.value)}
                  placeholder={t('nicknamePlaceholder')}
                  maxLength={32}
                  disabled={status === 'saving'}
                  className="min-w-0 flex-1 rounded-sm border px-3 py-1.5 text-sm outline-none focus:border-[var(--color-accent-500)]"
                  style={{ backgroundColor: 'var(--element-bg-base)', borderColor: 'var(--border-base)', color: 'var(--color-text-primary)' }}
                />
              </div>
              <LocationPicker
                value={location}
                onChange={setLocation}
                placeholder={t('locationPlaceholder')}
                dataBaseUrl={`${import.meta.env.BASE_URL}data`}
                inputStyle={{ minWidth: 0, backgroundColor: 'var(--element-bg-base)', borderColor: 'var(--border-base)', color: 'var(--color-text-primary)' }}
              />
            </fieldset>
          )}
          compact
        />
      )}
      {status === 'saving' && <p role="status" className="shrink-0 px-1 py-1 text-xs" style={{ color: 'var(--color-text-muted)' }}>{t('avatarProfile.saving')}</p>}
      {status === 'saved' && <p role="status" className="shrink-0 px-1 py-1 text-xs" style={{ color: 'var(--color-success)' }}>{t('avatarProfile.saved')}</p>}
    </div>
  );
}
