/**
 * MembershipView — 会员页（Token Plan）。
 *
 * 会员 = 会员积分（31 天内有效，额度同同价积分包）+ 账期内每日签到有奖（奖励积分）。
 * 即时到账 = 月积分 × 60%（与服务端 PLAN_INSTANT_RATIO 一致）。
 * 购买通过服务端创建 Waffo 生产收银台，客户端只传 SKU 与币种。
 * 纪律：积分只以积分数字展示，严禁折算人民币汇率。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Button, Skeleton } from '@/component-library';
import { useI18n } from '@/infrastructure/i18n';
import { useCreditsStore } from './creditsStore';
import type { PlanDefinition } from '@/infrastructure/api/service-api/BillingApi';
import {
  PLAN_PURCHASE,
  billingCurrency,
  formatMoney,
  offerPriceCents,
} from './creditsPurchase';
import { useWaffoCheckout } from './useWaffoCheckout';
import { CheckoutStatusNotice } from './CheckoutStatusNotice';

/** 与服务端 `backend.rs::PLAN_INSTANT_RATIO` 保持一致。 */
const PLAN_INSTANT_RATIO = 0.6;

/** 免费层每日签到区间（服务端 site_settings 默认值）。 */
const FREE_SIGNIN_MIN = 50;
const FREE_SIGNIN_MAX = 100;

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 已知档位走 i18n；服务端新增的未知档位回退 display_name。 */
function tierDisplayName(plan: PlanDefinition, t: Translate): string {
  return t(`plan.${plan.plan_tier}`, {
    defaultValue: plan.display_name || plan.plan_tier,
  });
}

function fmtNum(value: number): string {
  return value.toLocaleString('en-US');
}

/** 倍率展示：整数不带小数，否则保留一位。 */
function fmtMultiplier(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

const MembershipView: React.FC = () => {
  const { t, currentLanguage } = useI18n('scenes/credits');
  const { summary, plans, loadingPlans, loadPlans, loadSummary } = useCreditsStore();
  const [plansError, setPlansError] = useState(false);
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

  const refreshPlans = useCallback(() => {
    setPlansError(false);
    loadPlans().catch(() => setPlansError(true));
  }, [loadPlans]);

  useEffect(() => {
    refreshPlans();
  }, [refreshPlans]);

  const handleUpgrade = async (plan: PlanDefinition) => {
    const purchase = PLAN_PURCHASE[plan.plan_tier];
    if (!purchase) return;
    const period = plan.period_days && plan.period_days > 0 ? plan.period_days : 31;
    const instant = Math.round(plan.monthly_credits * PLAN_INSTANT_RATIO);
    const price = formatMoney(
      offerPriceCents(plan.price_cents, purchase.usdCents, currency),
      currency
    );
    const name = tierDisplayName(plan, t);
    await startCheckout({
      key: purchase.sku,
      sku: purchase.sku,
      currency,
      itemLabel: `${name} Token Plan`,
      confirmMessage: t('purchase.planConfirm', {
        name,
        credits: fmtNum(instant),
        price,
        days: period,
      }),
    });
  };

  const currentTier = summary?.plan_tier ?? null;

  return (
    <div className="ai00-x-credits-membership">
      <p className="ai00-x-credits-membership__lead">
        {t('membership.leadPrefix')}
        <strong>{t('membership.leadStrong')}</strong>
        {t('membership.leadSuffix')}
      </p>
      <p className="ai00-x-credits-membership__access">
        {t('membership.accessPrefix')}
        <strong>{t('plan.free')}</strong>
        {t('membership.accessFreeSuffix')}
        <strong>{t('plan.membership')}</strong>
        {t('membership.accessMemberSuffix')}
      </p>

      {betaBuild && (
        <p className="ai00-x-credits-purchase-beta" role="note">
          {t('purchase.betaNotice')}
        </p>
      )}

      <section className="ai00-x-credits-plans" aria-label={t('membership.plansAria')}>
        {loadingPlans && plans.length === 0
          ? Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} style={{ height: 'var(--size-gap-14)' }} />
            ))
          : plans.map(plan => {
              const isFree = plan.price_cents <= 0;
              const isCurrent = plan.plan_tier === currentTier;
              const purchase = PLAN_PURCHASE[plan.plan_tier];
              const period = plan.period_days && plan.period_days > 0 ? plan.period_days : 31;
              const instant = Math.round(plan.monthly_credits * PLAN_INSTANT_RATIO);
              const positionKey = `membership.position.${plan.plan_tier}`;
              const positionLevel = t(`${positionKey}.level`, {
                defaultValue: t('membership.position.fallback.level'),
              });
              const positionDetail = t(`${positionKey}.detail`, {
                defaultValue: t('membership.position.fallback.detail'),
              });
              // 签到倍率以免费版为基准：下限/免费下限 与 上限/免费上限 一致时显示单值，否则显示区间。
              const signinMin = plan.signin_daily_min ?? 0;
              const signinMax = plan.signin_daily_max ?? 0;
              const freeRatioMin = signinMin > 0 ? signinMin / FREE_SIGNIN_MIN : 0;
              const freeRatioMax = signinMax > 0 ? signinMax / FREE_SIGNIN_MAX : 0;
              const multiplierText =
                freeRatioMin > 0 && freeRatioMax > 0
                  ? Math.abs(freeRatioMin - freeRatioMax) < 0.05
                    ? fmtMultiplier(freeRatioMin)
                    : `${fmtMultiplier(Math.min(freeRatioMin, freeRatioMax))}–${fmtMultiplier(
                        Math.max(freeRatioMin, freeRatioMax)
                      )}`
                  : '';
              const priceText = isFree
                ? t('membership.free')
                : formatMoney(
                    offerPriceCents(
                      plan.price_cents,
                      purchase?.usdCents ?? plan.price_cents,
                      currency
                    ),
                    currency
                  );

              return (
                <article
                  key={plan.id}
                  className={[
                    'ai00-x-credits-plan-card',
                    isCurrent && 'ai00-x-credits-plan-card--current',
                  ].filter(Boolean).join(' ')}
                  aria-current={isCurrent ? 'true' : undefined}
                >
                  {isCurrent && (
                    <span className="ai00-x-credits-plan-card__ribbon">
                      {t('membership.currentBadge')}
                    </span>
                  )}
                  <h4 className="ai00-x-credits-plan-card__name">
                    {tierDisplayName(plan, t)}
                  </h4>
                  <p className="ai00-x-credits-plan-card__audience">
                    <span className="ai00-x-credits-plan-card__audience-level">
                      {positionLevel}
                    </span>
                    <span className="ai00-x-credits-plan-card__audience-detail">
                      {positionDetail}
                    </span>
                  </p>
                  <div className="ai00-x-credits-plan-card__price ds-data">
                    {priceText}
                    {!isFree && (
                      <span className="ai00-x-credits-plan-card__price-unit">
                        {t('membership.priceUnit', { days: period })}
                      </span>
                    )}
                  </div>

                  {isFree ? (
                    <>
                      <div className="ai00-x-credits-plan-card__instant">
                        <span className="ai00-x-credits-plan-card__instant-value ds-data">
                          {FREE_SIGNIN_MIN}–{FREE_SIGNIN_MAX}
                        </span>
                        <span className="ai00-x-credits-plan-card__instant-note">
                          {t('membership.freeSigninNote')}
                        </span>
                      </div>
                      <div className="ai00-x-credits-plan-card__free-notes">
                        <p className="ai00-x-credits-plan-card__free-note">
                          {t('membership.freeNote')}
                        </p>
                        <p className="ai00-x-credits-plan-card__free-hint">
                          {t('membership.freeHint')}
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="ai00-x-credits-plan-card__instant">
                        <span className="ai00-x-credits-plan-card__instant-value ds-data">
                          {fmtNum(instant)}
                        </span>
                        <span className="ai00-x-credits-plan-card__instant-note">
                          {t('membership.instantNote', { days: period })}
                        </span>
                      </div>
                      <p className="ai00-x-credits-plan-card__perks">
                        <span>{t('membership.perks.allModels')}</span>
                        <span>
                          {multiplierText
                            ? t('membership.perks.signin', { multiplier: multiplierText })
                            : t('membership.perks.signinOnly')}
                        </span>
                      </p>
                    </>
                  )}

                  <div className="ai00-x-credits-plan-card__action">
                    {isFree ? (
                      <Button variant="secondary" size="small" disabled>
                        {isCurrent ? t('membership.current') : t('membership.free')}
                      </Button>
                    ) : isCurrent ? (
                      <Button variant="secondary" size="small" disabled>
                        {t('membership.current')}
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        size="small"
                        isLoading={busyKey === purchase?.sku}
                        disabled={!purchase || busyKey !== null}
                        onClick={() => void handleUpgrade(plan)}
                      >
                        {t('membership.upgrade')}
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
      </section>

      {plansError && plans.length === 0 && (
        <p className="ai00-x-credits-membership__footnote">
          {t('membership.loadFailed')}{' '}
          <Button variant="secondary" size="small" onClick={refreshPlans}>
            {t('membership.retry')}
          </Button>
        </p>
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

      <p className="ai00-x-credits-membership__footnote">{t('membership.footnote')}</p>
    </div>
  );
};

export default MembershipView;
