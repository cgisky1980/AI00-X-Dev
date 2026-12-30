/**
 * RechargeView — 积分包页（锚定页）。
 *
 * 积分包 = 永久积分：立即到账、永久有效；会员 = 会员积分（31 天内有效）+ 每日签到有奖。
 * 档位数据全部来自 GET /recharge/specs。
 * 支付在客户端内发起：只向服务端传 sku + currency，托管收银台由 Waffo 提供。
 * 纪律：积分只以积分数字展示，严禁出现任何"积分↔人民币换算率"。
 */

import React, { useEffect } from 'react';
import { Gift, Sparkles } from 'lucide-react';
import { Skeleton } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { useCreditsStore } from './creditsStore';
import type { RechargeSpec } from '@/infrastructure/api/service-api/BillingApi';
import {
  CREDIT_PACK_PURCHASE,
  billingCurrency,
  formatMoney,
  offerPriceCents,
} from './creditsPurchase';
import { useWaffoCheckout } from './useWaffoCheckout';
import { CheckoutStatusNotice } from './CheckoutStatusNotice';

const RechargeView: React.FC = () => {
  const { t, currentLanguage } = useI18n('scenes/credits');
  const { specs, loadingSpecs, loadSpecs, loadSummary } = useCreditsStore();
  const currency = billingCurrency(currentLanguage);
  const {
    betaBuild,
    busyKey,
    pending,
    status,
    checking,
    error,
    startCheckout,
    refreshCurrent,
    dismiss,
  } = useWaffoCheckout(loadSummary);

  useEffect(() => {
    loadSpecs();
  }, [loadSpecs]);

  const handlePickSpec = async (spec: RechargeSpec) => {
    const pack = CREDIT_PACK_PURCHASE[spec.credits];
    if (!pack) return;
    const totalCredits = spec.credits + (spec.bonus_credits || 0);
    const priceCents = offerPriceCents(spec.price_cents, pack.usdCents, currency);
    const bonusPart =
      spec.bonus_credits > 0
        ? t('purchase.creditsBonus', {
            credits: spec.bonus_credits.toLocaleString('en-US'),
          })
        : '';
    await startCheckout({
      key: pack.sku,
      sku: pack.sku,
      currency,
      itemLabel: `${totalCredits.toLocaleString('en-US')} ${t('recharge.creditsUnit')}`,
      confirmMessage: t('purchase.creditsConfirm', {
        credits: totalCredits.toLocaleString('en-US'),
        bonus: bonusPart,
        price: formatMoney(priceCents, currency),
      }),
    });
  };

  return (
    <div className="ai00-x-credits-recharge">
      <p className="ai00-x-credits-recharge__lead">
        {t('recharge.leadPrefix')}
        <strong>{t('recharge.leadStrong')}</strong>
        {t('recharge.leadSuffix')}
      </p>

      {betaBuild && (
        <p className="ai00-x-credits-purchase-beta" role="note">
          {t('purchase.betaNotice')}
        </p>
      )}

      {/* 档位九宫格 */}
      <section className="ai00-x-credits-recharge__grid" aria-label={t('recharge.gridAria')}>
        {loadingSpecs && specs.length === 0
          ? Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} style={{ height: 'var(--size-gap-12)' }} />
            ))
          : specs.map(spec => {
              const hasBonus = spec.bonus_credits > 0;
              const pack = CREDIT_PACK_PURCHASE[spec.credits];
              const priceCents = pack
                ? offerPriceCents(spec.price_cents, pack.usdCents, currency)
                : spec.price_cents;
              return (
                <button
                  key={spec.id}
                  type="button"
                  className="ai00-x-credits-recharge__card ds-hover-glow"
                  disabled={!pack || busyKey !== null}
                  aria-busy={busyKey === pack?.sku}
                  onClick={() => void handlePickSpec(spec)}
                >
                  <span className="ai00-x-credits-recharge__instant">{t('recharge.instant')}</span>
                  {hasBonus && (
                    <span className="ai00-x-credits-recharge__bonus">
                      <Gift size={12} aria-hidden />
                      {t('recharge.bonus', { credits: spec.bonus_credits })}
                    </span>
                  )}
                  <span className="ai00-x-credits-recharge__credits ds-data">
                    {(spec.credits + (spec.bonus_credits || 0)).toLocaleString('en-US')}
                  </span>
                  <span className="ai00-x-credits-recharge__credits-unit">
                    <Sparkles size={12} aria-hidden />
                    {t('recharge.creditsUnit')}
                  </span>
                  <span className="ai00-x-credits-recharge__price ds-data">
                    {formatMoney(priceCents, currency)}
                  </span>
                </button>
              );
            })}
      </section>

      {!loadingSpecs && specs.length === 0 && (
        <p className="ai00-x-credits-recharge__empty">{t('recharge.empty')}</p>
      )}

      {error && (
        <p className="ai00-x-credits-purchase-error" role="alert">
          {error}
        </p>
      )}

      {pending && (
        <CheckoutStatusNotice
          pending={pending}
          status={status}
          checking={checking}
          onRefresh={() => void refreshCurrent()}
          onDismiss={dismiss}
        />
      )}
    </div>
  );
};

export default RechargeView;
