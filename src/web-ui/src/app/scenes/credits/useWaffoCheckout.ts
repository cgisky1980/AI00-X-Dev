/**
 * Waffo 收银台购买流程 Hook。
 *
 * - 正式版：创建生产订单（只传 sku + currency）→ 打开托管收银台 → 轮询生产订单状态
 * - Beta 版：走 Waffo 测试收银台（不产生真实扣款），轮询测试状态并展示沙箱权益
 *
 * 到账后触发 onPaid 刷新余额/套餐（仅正式版；Beta 测试不改变真实积分）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { confirmDialog, toastSuccess, toastWarning } from '@/component-library';
import { systemAPI } from '@/infrastructure/api';
import { useI18n } from '@/infrastructure/i18n';
import {
  createTestWaffoCheckout,
  createWaffoCheckout,
  getTestWaffoCheckoutStatus,
  getWaffoCheckoutStatus,
  type WaffoCheckoutCurrency,
  type WaffoCheckoutStatus,
  type WaffoTestCheckoutStatus,
} from '@/infrastructure/api/service-api/BillingApi';
import { isBetaBuild } from './creditsPurchase';

export interface WaffoPurchaseOffer {
  key: string;
  sku: string;
  currency: WaffoCheckoutCurrency;
  itemLabel: string;
  confirmMessage: string;
}

export interface PendingWaffoCheckout extends WaffoPurchaseOffer {
  orderNo: string;
  checkoutUrl: string;
  testMode: boolean;
}

const POLL_INTERVAL_MS = 3000;

/** 仅允许打开 Waffo 官方收银台域名（含新版 checkout / 沙箱域名） */
function isAllowedCheckoutUrl(raw: string, allowSandbox: boolean): boolean {
  try {
    const url = new URL(raw);
    const officialHost = url.hostname === 'waffo.ai' || url.hostname.endsWith('.waffo.ai');
    const sandboxHost = url.hostname.includes('sandbox');
    return (
      url.protocol === 'https:' &&
      officialHost &&
      (allowSandbox || !sandboxHost) &&
      url.pathname.includes('/checkout/')
    );
  } catch {
    return false;
  }
}

function normalizeTestStatus(raw: WaffoTestCheckoutStatus): WaffoCheckoutStatus {
  const verified = raw.paymentVerified && !raw.refunded;
  return {
    orderNo: raw.orderNo,
    status: raw.refunded ? 'refunded' : raw.paymentVerified ? 'paid' : 'pending',
    paid: verified,
    credits: raw.sandboxCredits ?? null,
    testMode: true,
    sandboxCredits: raw.sandboxCredits ?? null,
    sandboxExpiresAt: raw.sandboxExpiresAt ?? null,
  };
}

export function useWaffoCheckout(onPaid: () => void | Promise<void>) {
  const { t } = useI18n('scenes/credits');
  const betaBuild = isBetaBuild();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingWaffoCheckout | null>(null);
  const [status, setStatus] = useState<WaffoCheckoutStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paidOrderRef = useRef<string | null>(null);
  const onPaidRef = useRef(onPaid);
  onPaidRef.current = onPaid;

  const refreshStatus = useCallback(
    async (orderNo: string, testMode: boolean, silent = false) => {
      if (!silent) setChecking(true);
      try {
        const next = testMode
          ? normalizeTestStatus(await getTestWaffoCheckoutStatus(orderNo))
          : await getWaffoCheckoutStatus(orderNo);
        setStatus(next);
        if (next.paid) {
          if (paidOrderRef.current !== orderNo) {
            paidOrderRef.current = orderNo;
            if (testMode) {
              toastSuccess(t('purchase.testPaidTitle'), {
                description: t('purchase.testPaidDesc'),
              });
            } else {
              toastSuccess(t('purchase.paidTitle'), { description: t('purchase.paidDesc') });
              await onPaidRef.current();
            }
          }
        }
        setError(null);
        return next;
      } catch {
        if (!silent) {
          const message = t('purchase.statusFailed');
          setError(message);
          toastWarning(message);
        }
        return null;
      } finally {
        if (!silent) setChecking(false);
      }
    },
    [t]
  );

  // 有进行中的订单且未终态时，每 3 秒轮询一次（用户从浏览器返回后自动变为已支付）。
  useEffect(() => {
    if (!pending) return;
    if (status?.paid || status?.status === 'cancelled' || status?.status === 'refunded') return;
    const timer = window.setInterval(() => {
      void refreshStatus(pending.orderNo, pending.testMode, true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [pending, status?.paid, status?.status, refreshStatus]);

  const startCheckout = useCallback(
    async (offer: WaffoPurchaseOffer) => {
      if (busyKey) return;
      const confirmed = await confirmDialog({
        title: betaBuild ? t('purchase.betaConfirmTitle') : t('purchase.confirm.title'),
        message: betaBuild
          ? t('purchase.betaConfirm', { item: offer.itemLabel })
          : offer.confirmMessage,
        type: 'info',
        confirmText: betaBuild ? t('purchase.confirm.testPay') : t('purchase.confirm.pay'),
        cancelText: t('purchase.confirm.cancel'),
      });
      if (!confirmed) return;
      setBusyKey(offer.key);
      setError(null);
      try {
        const session = betaBuild
          ? await createTestWaffoCheckout(offer.currency)
          : await createWaffoCheckout(offer.sku, offer.currency);
        if (!isAllowedCheckoutUrl(session.checkoutUrl, betaBuild)) {
          throw new Error('invalid checkout origin');
        }
        paidOrderRef.current = null;
        setStatus(null);
        setPending({
          ...offer,
          orderNo: session.orderNo,
          checkoutUrl: session.checkoutUrl,
          testMode: betaBuild,
        });
        try {
          await systemAPI.openExternal(session.checkoutUrl);
        } catch {
          const message = t('purchase.openFailed');
          setError(message);
          toastWarning(message);
        }
      } catch {
        const message = t('purchase.checkoutFailed');
        setError(message);
        toastWarning(message);
      } finally {
        setBusyKey(null);
      }
    },
    [betaBuild, busyKey, t]
  );

  const refreshCurrent = useCallback(async () => {
    if (!pending) return;
    await refreshStatus(pending.orderNo, pending.testMode, false);
  }, [pending, refreshStatus]);

  const dismiss = useCallback(() => {
    setPending(null);
    setStatus(null);
    setError(null);
  }, []);

  return {
    betaBuild,
    busyKey,
    pending,
    status,
    checking,
    error,
    startCheckout,
    refreshCurrent,
    dismiss,
  };
}
