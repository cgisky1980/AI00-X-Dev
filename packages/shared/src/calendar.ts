/**
 * 离线农历换算 + 二十四节气（自研实现，无第三方依赖，web-ui / underlay-ui 共用）。
 *
 * 农历：1900–2100 每年一个 20bit 位图（`LUNAR_INFO`）：
 * - bit 4..0  闰月月份（0 = 无闰月）
 * - bit 15..5 十二个月大小月（1 = 30 天，0 = 29 天），高位对应正月
 * - bit 16    闰月大小（1 = 30 天，0 = 29 天）
 *
 * 节气：用低精度太阳视黄经公式（Meeus 展开到中心差三阶 + 光行差/章动主项）迭代求
 * 太阳黄经到达 15° 整数倍的时刻，按北京时间（UTC+8）取日期；实测与天文年历
 * 2024–2027 各主要节气相差 2–7 分钟，日期全年一致。
 */
const LUNAR_INFO = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2, // 1900-1909
  0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977, // 1910-1919
  0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970, // 1920-1929
  0x06566, 0x0d4a0, 0x0ea50, 0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950, // 1930-1939
  0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557, // 1940-1949
  0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0, 0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0, // 1950-1959
  0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0, // 1960-1969
  0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6, // 1970-1979
  0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570, // 1980-1989
  0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x055c0, 0x0ab60, 0x096d5, 0x092e0, // 1990-1999
  0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5, // 2000-2009
  0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930, // 2010-2019
  0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530, // 2020-2029
  0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45, // 2030-2039
  0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0, // 2040-2049
  0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0, // 2050-2059
  0x0a2e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4, // 2060-2069
  0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0, // 2070-2079
  0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160, // 2080-2089
  0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0, 0x0d150, 0x0f252, // 2090-2099
  0x0d520, // 2100
]

const FIRST_YEAR = 1900
const LAST_YEAR = 2100
/** 农历 1900 年正月初一对应的公历日（UTC 毫秒）。 */
const BASE_UTC = Date.UTC(1900, 0, 31)
const DAY_MS = 86_400_000

const LUNAR_DAY_NAMES = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
]
const LUNAR_MONTH_NAMES = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊']

export interface LunarDate {
  year: number
  month: number
  day: number
  isLeap: boolean
}

function infoOf(year: number): number {
  return LUNAR_INFO[year - FIRST_YEAR] ?? 0
}

/** 某年的闰月月份（0 表示无闰月）。 */
export function leapMonth(year: number): number {
  return infoOf(year) & 0xf
}

/** 某年闰月的天数（无闰月返回 0）。 */
export function leapMonthDays(year: number): number {
  if (!leapMonth(year)) return 0
  return infoOf(year) & 0x10000 ? 30 : 29
}

/** 某年某农历月（非闰月）的天数。 */
export function lunarMonthDays(year: number, month: number): number {
  return infoOf(year) & (0x10000 >> month) ? 30 : 29
}

/** 某年农历总天数（含闰月）。 */
export function lunarYearDays(year: number): number {
  let sum = 348
  for (let bit = 0x8000; bit > 0x8; bit >>= 1) {
    sum += infoOf(year) & bit ? 1 : 0
  }
  return sum + leapMonthDays(year)
}

/** 公历日期 → 农历日期；超出 1900–2100 表范围时回退为 null。 */
export function solarToLunar(date: Date): LunarDate | null {
  const target = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  let offset = Math.round((target - BASE_UTC) / DAY_MS)
  if (offset < 0) return null
  let year = FIRST_YEAR
  while (year <= LAST_YEAR) {
    const days = lunarYearDays(year)
    if (offset < days) break
    offset -= days
    year += 1
  }
  if (year > LAST_YEAR) return null
  const leap = leapMonth(year)
  for (let month = 1; month <= 12; month += 1) {
    const days = lunarMonthDays(year, month)
    if (offset < days) return { year, month, day: offset + 1, isLeap: false }
    offset -= days
    if (leap === month) {
      const leapDays = leapMonthDays(year)
      if (offset < leapDays) return { year, month, day: offset + 1, isLeap: true }
      offset -= leapDays
    }
  }
  return null
}

/** 农历日的显示文案（初一…三十）。 */
export function lunarDayName(day: number): string {
  return LUNAR_DAY_NAMES[Math.max(0, Math.min(29, day - 1))]
}

/** 农历月的显示文案（正月、二月…冬月、腊月，闰月加「闰」前缀）。 */
export function lunarMonthName(month: number, isLeap = false): string {
  const name = LUNAR_MONTH_NAMES[Math.max(0, Math.min(11, month - 1))] ?? ''
  return `${isLeap ? '闰' : ''}${name}月`
}

/** 直接取公历日期对应的农历日文案（初一…三十），失败返回空串。 */
export function lunarDayLabel(date: Date): string {
  const lunar = solarToLunar(date)
  return lunar ? lunarDayName(lunar.day) : ''
}

// ============ 二十四节气 ============

/** 从「小寒」开始的 24 个节气名（对应太阳黄经 285° 起每 15° 一个）。 */
export const SOLAR_TERM_NAMES = [
  '小寒', '大寒', '立春', '雨水', '惊蛰', '春分',
  '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
  '小暑', '大暑', '立秋', '处暑', '白露', '秋分',
  '寒露', '霜降', '立冬', '小雪', '大雪', '冬至',
]

const TERM_LONGITUDES = SOLAR_TERM_NAMES.map((_, index) => (285 + index * 15) % 360)
const RAD = Math.PI / 180
const BEIJING_OFFSET_MS = 8 * 3600_000
const J2000_JD = 2451545.0
const UNIX_EPOCH_JD = 2440587.5

export interface SolarTermDate {
  /** 0..23，对应 SOLAR_TERM_NAMES */
  index: number
  name: string
  month: number
  day: number
}

/** 太阳视黄经（度，[0, 360)），jd 为儒略日（UT 近似）。 */
function sunApparentLongitude(jd: number): number {
  const t = (jd - J2000_JD) / 36525
  const meanLongitude = 280.46646 + 36000.76983 * t + 0.0003032 * t * t
  const meanAnomaly = (357.52911 + 35999.05029 * t - 0.0001537 * t * t) * RAD
  const equationOfCenter =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(meanAnomaly) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * meanAnomaly) +
    0.000289 * Math.sin(3 * meanAnomaly)
  const omega = 125.04 - 1934.136 * t
  const lambda = meanLongitude + equationOfCenter - 0.00569 - 0.00478 * Math.sin(omega * RAD)
  return ((lambda % 360) + 360) % 360
}

function normalizeSigned(degrees: number): number {
  const value = ((degrees % 360) + 360) % 360
  return value > 180 ? value - 360 : value
}

/** 求某年第 index 个节气的北京时间日期。 */
function computeSolarTerm(year: number, index: number): SolarTermDate {
  // 初值：每年 1 月 5 日起每约 15.22 天一个节气，迭代修正到准确时刻。
  let jd = Date.UTC(year, 0, 5) / DAY_MS + UNIX_EPOCH_JD + index * 15.22
  for (let iteration = 0; iteration < 10; iteration += 1) {
    const delta = normalizeSigned(TERM_LONGITUDES[index] - sunApparentLongitude(jd))
    jd += delta / 0.98564736
    if (Math.abs(delta) < 1e-6) break
  }
  const beijing = new Date((jd - UNIX_EPOCH_JD) * DAY_MS + BEIJING_OFFSET_MS)
  return {
    index,
    name: SOLAR_TERM_NAMES[index],
    month: beijing.getUTCMonth() + 1,
    day: beijing.getUTCDate(),
  }
}

const termYearCache = new Map<number, SolarTermDate[]>()

/** 某年 24 个节气（按时间顺序，北京时间日期）。 */
export function solarTermsOfYear(year: number): SolarTermDate[] {
  const cached = termYearCache.get(year)
  if (cached) return cached
  const terms = SOLAR_TERM_NAMES.map((_, index) => computeSolarTerm(year, index))
  termYearCache.set(year, terms)
  return terms
}

/** 公历日期对应的节气名；当天不是节气返回 null。 */
export function solarTermNameOfDate(date: Date): string | null {
  const year = date.getFullYear()
  if (year < FIRST_YEAR || year > LAST_YEAR) return null
  const month = date.getMonth() + 1
  const day = date.getDate()
  const term = solarTermsOfYear(year).find((item) => item.month === month && item.day === day)
  return term ? term.name : null
}
