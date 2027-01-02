/**
 * AssociationModal — 系统文件关联（Windows 打开方式 / 右键菜单 / 默认应用设置）。
 *
 * 只写 HKCU，无需管理员权限；Windows 10/11 不允许静默设为默认，
 * 默认看图程序由用户在系统「默认应用」或「打开方式」里确认。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Button, Modal } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { ImageStudioAPI } from '../services/ImageStudioAPI';
import type { AssociationStatus } from '../types';

export interface AssociationModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AssociationModal: React.FC<AssociationModalProps> = ({ isOpen, onClose }) => {
  const { t } = useI18n('image-studio');
  const [status, setStatus] = useState<AssociationStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    ImageStudioAPI.associationStatus()
      .then((value) => setStatus(value))
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    refresh();
  }, [isOpen, refresh]);

  const run = useCallback(async (action: 'register' | 'unregister') => {
    setBusy(true);
    setError(null);
    try {
      const next =
        action === 'register'
          ? await ImageStudioAPI.registerAssociation()
          : await ImageStudioAPI.unregisterAssociation();
      setStatus(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const openSettings = useCallback(async () => {
    setError(null);
    try {
      await ImageStudioAPI.openDefaultAppsSettings();
    } catch (e) {
      setError(String(e));
    }
  }, []);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('association.title')} size="small">
      <div className="ai00-image-studio__assoc">
        {!status ? (
          <p className="ai00-image-studio__assoc-hint">{t('viewer.loading')}</p>
        ) : !status.supported ? (
          <p className="ai00-image-studio__assoc-hint">{t('association.unsupported')}</p>
        ) : (
          <>
            <p
              className={`ai00-image-studio__assoc-status${
                status.registered ? ' is-on' : ''
              }`}
            >
              {status.registered ? t('association.registered') : t('association.unregistered')}
            </p>
            <p className="ai00-image-studio__assoc-desc">{t('association.desc')}</p>
            <p className="ai00-image-studio__assoc-hint">{t('association.hint')}</p>
            <div className="ai00-image-studio__assoc-actions">
              <Button
                variant="primary"
                size="small"
                disabled={busy || status.registered}
                onClick={() => void run('register')}
              >
                {t('association.register')}
              </Button>
              <Button
                variant="secondary"
                size="small"
                disabled={busy || !status.registered}
                onClick={() => void run('unregister')}
              >
                {t('association.unregister')}
              </Button>
              <Button variant="ghost" size="small" disabled={busy} onClick={() => void openSettings()}>
                {t('association.openSettings')}
              </Button>
            </div>
            <p className="ai00-image-studio__assoc-exts">
              {t('association.extensions', {
                list: status.extensions.map((ext) => `.${ext}`).join(' '),
              })}
            </p>
            {error && <p className="ai00-image-studio__assoc-error">{error}</p>}
          </>
        )}
      </div>
    </Modal>
  );
};
