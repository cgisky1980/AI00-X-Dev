/**
 * Waffo 生产收银台购买流程 Hook。
 *
 * 流程：确认 → 服务端创建订单（仅传 sku + currency）→ 打开托管收银台 →
 * 轮询服务端订单状态直至 webhook 确认到账。到账后触发 onPaid 刷新余额/套餐。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { confirmDialog, toastSuccess, toastWarning } from '@/component-library';
import { systemAPI } from '@/infrastructure/api';
import { useI18n } from '@/infrastructure/i18n';
import {
  createWaffoCheckout,
  getWaffoCheckoutStatus,
  type WaffoCheckoutCurrency,
  type WaffoCheckoutStatus,
} from '@/infrastructure/api/service-api/BillingApi';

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
}

const POLL_INTERVAL_MS = 3000;
const WAFFO_CHECKOUT_HOST = 'pancake.waffo.ai';

export function useWaffoCheckout(onPaid: () => void | Promise<void>) {
  const { t } = useI18n('scenes/credits');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingWaffoCheckout | null>(null);
  const [status, setStatus] = useState<WaffoCheckoutStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paidOrderRef = useRef<string | null>(null);
  const onPaidRef = useRef(onPaid);
  onPaidRef.current = onPaid;

  const refreshStatus = useCallback(
    async (orderNo: string, silent = false) => {
      if (!silent) setChecking(true);
      try {
        const next = await getWaffoCheckoutStatus(orderNo);
        setStatus(next);
        if (next.paid) {
          if (paidOrderRef.current !== orderNo) {
            paidOrderRef.current = orderNo;
            toastSuccess(t('purchase.paidTitle'), { description: t('purchase.paidDesc') });
            await onPaidRef.current();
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
      void refreshStatus(pending.orderNo, true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [pending, status?.paid, status?.status, refreshStatus]);

  const startCheckout = useCallback(
    async (offer: WaffoPurchaseOffer) => {
      if (busyKey) return;
      const confirmed = await confirmDialog({
        title: t('purchase.confirm.title'),
        message: offer.confirmMessage,
        type: 'info',
        confirmText: t('purchase.confirm.pay'),
        cancelText: t('purchase.confirm.cancel'),
      });
      if (!confirmed) return;
      setBusyKey(offer.key);
      setError(null);
      try {
        const session = await createWaffoCheckout(offer.sku, offer.currency);
        const link = new URL(session.checkoutUrl);
        if (link.protocol !== 'https:' || link.hostname !== WAFFO_CHECKOUT_HOST) {
          throw new Error('invalid checkout origin');
        }
        paidOrderRef.current = null;
        setStatus(null);
        setPending({ ...offer, orderNo: session.orderNo, checkoutUrl: session.checkoutUrl });
        try {
          await systemAPI.openExternal(link.href);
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
    [busyKey, t]
  );

  const refreshCurrent = useCallback(async () => {
    if (!pending) return;
    await refreshStatus(pending.orderNo, false);
  }, [pending, refreshStatus]);

  const dismiss = useCallback(() => {
    setPending(null);
    setStatus(null);
    setError(null);
  }, []);

  return {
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
