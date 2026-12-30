/**
 * OrdersView — 订单与退款页（积分中心页签）。
 *
 * - 充值订单：展示本人订单（Waffo 生产订单与人工订单），已支付订单可用于申请退款
 * - 申请退款：提交退款原因，可关联已支付订单（服务端只做校验与人工审核）
 * - 我的退款申请：展示处理状态与管理员说明
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  Skeleton,
  Tag,
  Textarea,
  toastSuccess,
  toastWarning,
  type SelectOption,
} from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { getMemberProfile } from '@/infrastructure/account/api';
import {
  listMyRechargeOrders,
  listMyRefundRequests,
  submitRefundRequest,
  type BillingApiError,
  type MyRefundRequest,
  type RechargeOrder,
} from '@/infrastructure/api/service-api/BillingApi';
import {
  formatMoney,
  orderCurrency,
  parseProdOrderMeta,
} from './creditsPurchase';
import './OrdersView.scss';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type TagColor = 'blue' | 'green' | 'red' | 'yellow' | 'purple' | 'gray';

const ORDER_STATUS_META: Record<string, { key: string; color: TagColor }> = {
  pending: { key: 'orders.status.pending', color: 'yellow' },
  paid: { key: 'orders.status.paid', color: 'green' },
  cancelled: { key: 'orders.status.cancelled', color: 'gray' },
  refunded: { key: 'orders.status.refunded', color: 'blue' },
  failed: { key: 'orders.status.failed', color: 'red' },
};

const REFUND_STATUS_META: Record<string, { key: string; color: TagColor }> = {
  pending: { key: 'orders.refundStatus.pending', color: 'yellow' },
  processing: { key: 'orders.refundStatus.processing', color: 'blue' },
  approved: { key: 'orders.refundStatus.approved', color: 'green' },
  rejected: { key: 'orders.refundStatus.rejected', color: 'red' },
  completed: { key: 'orders.refundStatus.completed', color: 'green' },
  refunded: { key: 'orders.refundStatus.refunded', color: 'green' },
};

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').slice(0, 16);
}

function orderProductLabel(order: RechargeOrder, t: Translate): string {
  const meta = parseProdOrderMeta(order.remark);
  if (meta?.sku) {
    const label = t(`orders.products.${meta.sku}`, { defaultValue: '' });
    if (label) return label;
    return meta.sku;
  }
  if (order.payment_method === 'manual') return t('orders.products.manual');
  if (order.payment_method === 'waffo') return t('orders.products.waffo');
  return t('orders.products.other');
}

function refundErrorText(code: number | undefined, t: Translate): string {
  switch (code) {
    case 4000:
      return t('orders.refund.errorReason');
    case 4001:
      return t('orders.refund.errorOrder');
    case 4002:
      return t('orders.refund.errorNotEligible');
    case 4003:
      return t('orders.refund.errorMember');
    case 4004:
      return t('orders.refund.errorPending');
    case 401:
      return t('orders.refund.errorAuth');
    default:
      return t('orders.refund.errorDefault');
  }
}

const OrdersView: React.FC = () => {
  const { t } = useI18n('scenes/credits');
  const [orders, setOrders] = useState<RechargeOrder[]>([]);
  const [refunds, setRefunds] = useState<MyRefundRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [orderNo, setOrderNo] = useState('');
  const [contact, setContact] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    const [ordersResult, refundsResult, profileResult] = await Promise.allSettled([
      listMyRechargeOrders(100, 0),
      listMyRefundRequests(),
      getMemberProfile(),
    ]);
    let failed = 0;
    if (ordersResult.status === 'fulfilled') {
      setOrders(ordersResult.value.items ?? []);
    } else {
      failed += 1;
    }
    if (refundsResult.status === 'fulfilled') {
      setRefunds(refundsResult.value.items ?? []);
    } else {
      failed += 1;
    }
    if (profileResult.status === 'fulfilled') {
      const email = profileResult.value.member?.email?.trim() ?? '';
      if (email) setContact(prev => (prev.trim() ? prev : email));
    }
    setLoadFailed(failed === 2);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const paidOrders = useMemo(() => orders.filter(order => order.status === 'paid'), [orders]);

  const orderOptions = useMemo<SelectOption[]>(() => {
    const list: SelectOption[] = [
      { label: t('orders.refund.noOrder'), value: '' },
      ...paidOrders.map(order => {
        const currency = orderCurrency(order.remark);
        const totalCredits = order.credits + order.bonus_credits;
        return {
          value: order.order_no,
          label: `${order.order_no} · ${orderProductLabel(order, t)} · ${formatMoney(
            order.amount_cents,
            currency
          )} · ${totalCredits.toLocaleString('en-US')} ${t('orders.creditsUnit')}`,
        };
      }),
    ];
    return list;
  }, [paidOrders, t]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedReason = reason.trim();
    const trimmedContact = contact.trim();
    if (trimmedReason.length < 4 || trimmedReason.length > 1000) {
      setFormError(t('orders.refund.errorReason'));
      return;
    }
    if (trimmedContact.length > 200) {
      setFormError(t('orders.refund.errorContact'));
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      await submitRefundRequest({
        order_no: orderNo || undefined,
        reason: trimmedReason,
        contact: trimmedContact || undefined,
      });
      toastSuccess(t('orders.refund.success'));
      setReason('');
      setOrderNo('');
      await load();
    } catch (error) {
      const code = (error as BillingApiError | null)?.code;
      const message = refundErrorText(code, t);
      setFormError(message);
      toastWarning(message);
    } finally {
      setSubmitting(false);
    }
  };

  const initialLoading = loading && orders.length === 0 && refunds.length === 0;

  return (
    <div className="ai00-x-credits-orders">
      {initialLoading ? (
        <>
          <Skeleton style={{ height: 'var(--size-gap-12)' }} />
          <Skeleton style={{ height: 'var(--size-gap-12)' }} />
        </>
      ) : (
        <>
          {loadFailed && (
            <p className="ai00-x-credits-orders__error" role="alert">
              {t('orders.loadFailed')}{' '}
              <Button variant="secondary" size="small" onClick={() => void load()}>
                {t('orders.retry')}
              </Button>
            </p>
          )}

          <section className="ai00-x-credits-orders__card">
            <header className="ai00-x-credits-orders__head">
              <div className="ai00-x-credits-orders__head-text">
                <h4>{t('orders.ordersTitle')}</h4>
                <p className="ai00-x-credits-orders__note">{t('orders.ordersNote')}</p>
              </div>
              <Button
                variant="secondary"
                size="small"
                isLoading={loading}
                onClick={() => void load()}
              >
                <RefreshCw size={14} aria-hidden />
                {t('orders.refresh')}
              </Button>
            </header>

            {orders.length === 0 ? (
              <p className="ai00-x-credits-orders__empty">{t('orders.emptyOrders')}</p>
            ) : (
              <div className="ai00-x-credits-orders__table-wrap">
                <table className="ai00-x-credits-orders__table">
                  <thead>
                    <tr>
                      <th>{t('orders.col.orderNo')}</th>
                      <th>{t('orders.col.product')}</th>
                      <th>{t('orders.col.amount')}</th>
                      <th>{t('orders.col.credits')}</th>
                      <th>{t('orders.col.status')}</th>
                      <th>{t('orders.col.time')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map(order => {
                      const currency = orderCurrency(order.remark);
                      const statusMeta = ORDER_STATUS_META[order.status] ?? {
                        key: '',
                        color: 'gray' as TagColor,
                      };
                      const totalCredits = order.credits + order.bonus_credits;
                      return (
                        <tr key={order.id}>
                          <td className="ds-data">{order.order_no}</td>
                          <td>{orderProductLabel(order, t)}</td>
                          <td className="ds-data">{formatMoney(order.amount_cents, currency)}</td>
                          <td className="ds-data">
                            {totalCredits.toLocaleString('en-US')}
                          </td>
                          <td>
                            <Tag color={statusMeta.color} size="small">
                              {statusMeta.key ? t(statusMeta.key) : order.status}
                            </Tag>
                          </td>
                          <td className="ds-data">{fmtDateTime(order.created_at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="ai00-x-credits-orders__card">
            <header className="ai00-x-credits-orders__head">
              <div className="ai00-x-credits-orders__head-text">
                <h4>{t('orders.refund.title')}</h4>
                <p className="ai00-x-credits-orders__note">{t('orders.refund.note')}</p>
              </div>
            </header>
            <form className="ai00-x-credits-orders__form" onSubmit={handleSubmit} noValidate>
              <Select
                label={t('orders.refund.orderLabel')}
                placeholder={t('orders.refund.noOrder')}
                options={orderOptions}
                value={orderNo}
                onChange={value => setOrderNo(typeof value === 'string' ? value : '')}
                disabled={submitting}
                searchable
              />
              <Input
                label={t('orders.refund.contactLabel')}
                type="email"
                autoComplete="email"
                value={contact}
                onChange={event => setContact(event.target.value)}
                placeholder={t('orders.refund.contactPlaceholder')}
                maxLength={200}
                disabled={submitting}
              />
              <Textarea
                label={t('orders.refund.reasonLabel')}
                value={reason}
                onChange={event => {
                  setReason(event.target.value);
                  if (formError) setFormError('');
                }}
                placeholder={t('orders.refund.reasonPlaceholder')}
                rows={4}
                maxLength={1000}
                showCount
                disabled={submitting}
              />
              {formError && (
                <p className="ai00-x-credits-orders__form-error" role="alert">
                  {formError}
                </p>
              )}
              <div className="ai00-x-credits-orders__form-actions">
                <Button
                  variant="primary"
                  type="submit"
                  isLoading={submitting}
                  disabled={submitting || reason.trim().length < 4}
                >
                  {submitting ? t('orders.refund.submitting') : t('orders.refund.submit')}
                </Button>
              </div>
            </form>
          </section>

          <section className="ai00-x-credits-orders__card">
            <header className="ai00-x-credits-orders__head">
              <div className="ai00-x-credits-orders__head-text">
                <h4>{t('orders.refundTitle')}</h4>
                <p className="ai00-x-credits-orders__note">{t('orders.refundNote')}</p>
              </div>
            </header>
            {refunds.length === 0 ? (
              <p className="ai00-x-credits-orders__empty">{t('orders.emptyRefunds')}</p>
            ) : (
              <div className="ai00-x-credits-orders__table-wrap">
                <table className="ai00-x-credits-orders__table">
                  <thead>
                    <tr>
                      <th>{t('orders.refundCol.orderNo')}</th>
                      <th>{t('orders.refundCol.reason')}</th>
                      <th>{t('orders.refundCol.status')}</th>
                      <th>{t('orders.refundCol.note')}</th>
                      <th>{t('orders.refundCol.time')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {refunds.map(item => {
                      const statusMeta = REFUND_STATUS_META[item.status] ?? {
                        key: '',
                        color: 'gray' as TagColor,
                      };
                      return (
                        <tr key={item.id}>
                          <td className="ds-data">{item.order_no || t('orders.none')}</td>
                          <td className="ai00-x-credits-orders__wrap">{item.reason}</td>
                          <td>
                            <Tag color={statusMeta.color} size="small">
                              {statusMeta.key ? t(statusMeta.key) : item.status}
                            </Tag>
                          </td>
                          <td className="ai00-x-credits-orders__wrap">
                            {item.admin_note || t('orders.none')}
                          </td>
                          <td className="ds-data">{fmtDateTime(item.created_at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};

export default OrdersView;
