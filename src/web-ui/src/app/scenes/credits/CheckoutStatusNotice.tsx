import React from 'react';
import { Button } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import type { WaffoCheckoutStatus } from '@/infrastructure/api/service-api/BillingApi';
import type { PendingWaffoCheckout } from './useWaffoCheckout';

interface CheckoutStatusNoticeProps {
  pending: PendingWaffoCheckout;
  status: WaffoCheckoutStatus | null;
  checking: boolean;
  onRefresh: () => void;
  onDismiss: () => void;
}

/** 购买流程状态条：等待支付 / 已到账 / 已关闭，带手动刷新与关闭。 */
export const CheckoutStatusNotice: React.FC<CheckoutStatusNoticeProps> = ({
  pending,
  status,
  checking,
  onRefresh,
  onDismiss,
}) => {
  const { t } = useI18n('scenes/credits');
  const paid = !!status?.paid;
  const closed = !!status && (status.status === 'cancelled' || status.status === 'refunded');
  const testMode = pending.testMode || !!status?.testMode;
  let description = testMode ? t('purchase.status.testWaiting') : t('purchase.status.waiting');
  if (paid) {
    if (testMode) {
      description =
        status?.sandboxCredits != null && status.sandboxExpiresAt
          ? t('purchase.status.testPaidCredits', {
              credits: status.sandboxCredits.toLocaleString('en-US'),
              date: status.sandboxExpiresAt.slice(0, 10),
            })
          : t('purchase.status.testPaid');
    } else {
      description = t('purchase.status.paid');
    }
  } else if (closed) {
    description = testMode ? t('purchase.status.testClosed') : t('purchase.status.closed');
  }

  return (
    <div
      className={[
        'ai00-x-credits-purchase-status',
        paid && 'ai00-x-credits-purchase-status--paid',
      ]
        .filter(Boolean)
        .join(' ')}
      role="status"
    >
      <div className="ai00-x-credits-purchase-status__info">
        <div className="ai00-x-credits-purchase-status__head">
          <strong>{pending.itemLabel}</strong>
          {testMode && (
            <span className="ai00-x-credits-purchase-status__badge">
              {t('purchase.status.betaBadge')}
            </span>
          )}
          <span className="ai00-x-credits-purchase-status__order ds-data">
            {pending.orderNo}
          </span>
        </div>
        <p className="ai00-x-credits-purchase-status__desc">{description}</p>
      </div>
      <div className="ai00-x-credits-purchase-status__actions">
        {!paid && !closed && (
          <Button variant="secondary" size="small" isLoading={checking} onClick={onRefresh}>
            {t('purchase.status.refresh')}
          </Button>
        )}
        <Button variant="ghost" size="small" onClick={onDismiss}>
          {paid || closed ? t('purchase.status.done') : t('purchase.status.later')}
        </Button>
      </div>
    </div>
  );
};
