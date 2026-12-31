/**
 * 积分中心购买辅助：SKU 映射、币种选择、金额展示与订单元数据解析。
 *
 * 客户端只负责展示与传 `{ sku, currency }`；商品、金额与积分数量均以服务端为准。
 */

import type { WaffoCheckoutCurrency } from '@/infrastructure/api/service-api/BillingApi';
import { getVersionInfo } from '@/shared/utils/version';

/** Beta 构建（版本号带 -beta.N）走 Waffo 测试收银台，不产生真实扣款 */
export function isBetaBuild(): boolean {
  return /-beta\.\d+$/.test(getVersionInfo().version);
}

export interface PurchaseSku {
  sku: string;
  usdCents: number;
}

/** Token Plan 层级 → Waffo 生产 SKU 与美元展示价 */
export const PLAN_PURCHASE: Record<string, PurchaseSku> = {
  basic: { sku: 'standard_token_plan', usdCents: 899 },
  pro: { sku: 'advanced_token_plan', usdCents: 5299 },
  flagship: { sku: 'flagship_token_plan', usdCents: 16999 },
};

/** 积分包积分额度 → Waffo 生产 SKU 与美元展示价 */
export const CREDIT_PACK_PURCHASE: Record<number, PurchaseSku> = {
  90000: { sku: 'basic_credit_pack', usdCents: 1799 },
  285000: { sku: 'advanced_credit_pack', usdCents: 5299 },
  1005000: { sku: 'flagship_credit_pack', usdCents: 16999 },
};

/** 中文使用人民币（CNY），英文使用美元（USD） */
export function billingCurrency(language: string): WaffoCheckoutCurrency {
  return language.toLowerCase().startsWith('en') ? 'USD' : 'CNY';
}

export function offerPriceCents(
  cnyCents: number,
  usdCents: number,
  currency: WaffoCheckoutCurrency
): number {
  return currency === 'USD' ? usdCents : cnyCents;
}

/** 金额展示：分 → 元/美元（整除不带小数，否则两位小数） */
export function formatMoney(cents: number, currency: WaffoCheckoutCurrency): string {
  const amount = cents / 100;
  const text = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return currency === 'USD' ? `$${text}` : `¥${text}`;
}

export interface ProdOrderMeta {
  source?: string;
  sku: string;
  product_id?: string;
  currency?: string;
  plan_tier?: string | null;
  credits?: number;
}

/** 解析 Waffo 订单 remark 中的 ProdOrderMeta（含生产单 waffo_prod 与测试单 waffo_test） */
export function parseProdOrderMeta(remark: string | null | undefined): ProdOrderMeta | null {
  if (!remark) return null;
  try {
    const parsed = JSON.parse(remark) as Partial<ProdOrderMeta> & { source?: string };
    if ((parsed.source !== 'waffo_prod' && parsed.source !== 'waffo_test') || typeof parsed.sku !== 'string') {
      return null;
    }
    return {
      source: parsed.source,
      sku: parsed.sku,
      product_id: typeof parsed.product_id === 'string' ? parsed.product_id : undefined,
      currency: typeof parsed.currency === 'string' ? parsed.currency : undefined,
      plan_tier: typeof parsed.plan_tier === 'string' ? parsed.plan_tier : null,
      credits: typeof parsed.credits === 'number' ? parsed.credits : undefined,
    };
  } catch {
    return null;
  }
}

/** 订单展示币种：优先 Waffo 订单记录的币种，其他订单默认人民币 */
export function orderCurrency(remark: string | null | undefined): WaffoCheckoutCurrency {
  return parseProdOrderMeta(remark)?.currency === 'USD' ? 'USD' : 'CNY';
}
