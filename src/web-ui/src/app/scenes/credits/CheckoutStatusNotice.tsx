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
  const description = paid
    ? t('purchase.status.paid')
    : closed
      ? t('purchase.status.closed')
      : t('purchase.status.waiting');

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
