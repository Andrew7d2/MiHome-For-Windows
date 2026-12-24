import { UserVisibleError } from './errors';
import { meterIntervals, retention } from './analytics';
import type { DailyEnergyPoint, HistoryPoint } from './types';

export type TariffMode = 'flat' | 'time-of-use' | 'tiered' | 'tiered-time-of-use';
export interface ElectricityTariff {
  mode: TariffMode;
  /* 当地时间分钟数；下一时段开始即结束。 */
  periods: { startMinute: number; price: number }[];
  /* 组合计费时为分时单价附加费。 */
  tiers: { upTo: number | null; price: number }[];
  tierCycle: 'month' | 'year';
  /* 仅补充指定周期首条记录前的用电。 */
  openingUsage?: { scope: string; cycle: string; kwh: number };
}

export const TARIFF_LABELS: Record<TariffMode, string> = {
  flat: '单一电价',
  'time-of-use': '分时电价',
  tiered: '阶梯电价',
  'tiered-time-of-use': '阶梯 + 分时',
};

export function defaultTariff(mode: TariffMode, price = 0.56): ElectricityTariff {
  const base = Number.isFinite(price) && price >= 0 && price <= 100 ? price : 0.56;
  return {
    mode,
    periods: [
      { startMinute: 0, price: base },
      { startMinute: 8 * 60, price: base },
      { startMinute: 22 * 60, price: base },
    ],
    tiers: [
      { upTo: 180, price: mode === 'tiered-time-of-use' ? 0 : base },
      { upTo: 350, price: mode === 'tiered-time-of-use' ? 0 : base },
      { upTo: null, price: mode === 'tiered-time-of-use' ? 0 : base },
    ],
    tierCycle: 'month',
  };
}

export function validateElectricityTariff(raw: unknown): ElectricityTariff {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new UserVisibleError('计费方式无效');
  const r = raw as Record<string, unknown>;
  if (typeof r.mode !== 'string' || !Object.hasOwn(TARIFF_LABELS, r.mode))
    throw new UserVisibleError('计费方式无效');
  if (r.tierCycle !== 'month' && r.tierCycle !== 'year')
    throw new UserVisibleError('阶梯计费周期无效');
  if (!Array.isArray(r.periods) || !r.periods.length || r.periods.length > 24)
    throw new UserVisibleError('分时时段应为 1 到 24 段');
  let lastMinute = -1;
  const validPrice = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
  const periods = r.periods.map((item: unknown, index: number) => {
    if (!item || typeof item !== 'object') throw new UserVisibleError('分时时段无效');
    const p = item as Record<string, unknown>;
    if (
      typeof p.startMinute !== 'number' ||
      !Number.isInteger(p.startMinute) ||
      p.startMinute < 0 ||
      p.startMinute >= 1440 ||
      p.startMinute <= lastMinute ||
      (index === 0 && p.startMinute !== 0) ||
      !validPrice(p.price)
    )
      throw new UserVisibleError('分时时段需从 00:00 开始，时间依次递增，单价在 0 到 100 元之间');
    lastMinute = p.startMinute;
    return { startMinute: p.startMinute, price: p.price };
  });
  if (!Array.isArray(r.tiers) || !r.tiers.length || r.tiers.length > 8)
    throw new UserVisibleError('阶梯电价应为 1 到 8 档');
  let lastLimit = 0;
  const tiers = r.tiers.map((item: unknown, index: number) => {
    if (!item || typeof item !== 'object') throw new UserVisibleError('阶梯电价无效');
    const p = item as Record<string, unknown>;
    const final = index === (r.tiers as unknown[]).length - 1;
    if (
      !validPrice(p.price) ||
      (final
        ? p.upTo !== null
        : typeof p.upTo !== 'number' ||
          !Number.isFinite(p.upTo) ||
          p.upTo <= lastLimit ||
          p.upTo > 1_000_000_000)
    )
      throw new UserVisibleError(
        '阶梯上限需依次递增，最后一档不限量，单价或加价在 0 到 100 元之间',
      );
    if (!final) lastLimit = p.upTo as number;
    return { upTo: final ? null : (p.upTo as number), price: p.price };
  });
  let openingUsage: ElectricityTariff['openingUsage'];
  if (r.openingUsage !== undefined) {
    const value = r.openingUsage;
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new UserVisibleError('周期已用电量补充无效');
    const initial = value as Record<string, unknown>;
    const cyclePattern =
      r.tierCycle === 'year' ? /^(20|21)\d{2}$/ : /^(20|21)\d{2}-(0[1-9]|1[0-2])$/;
    if (
      typeof initial.scope !== 'string' ||
      !initial.scope ||
      initial.scope.length > 500 ||
      /[\x00-\x1f\x7f]/.test(initial.scope) ||
      typeof initial.cycle !== 'string' ||
      !cyclePattern.test(initial.cycle) ||
      typeof initial.kwh !== 'number' ||
      !Number.isFinite(initial.kwh) ||
      initial.kwh < 0 ||
      initial.kwh > 1_000_000_000
    )
      throw new UserVisibleError('请填写有效计费周期和不小于 0 的此前未记录用电量');
    openingUsage = { scope: initial.scope, cycle: initial.cycle, kwh: initial.kwh };
  }
  return {
    mode: r.mode as TariffMode,
    periods,
    tiers,
    tierCycle: r.tierCycle,
    ...(openingUsage ? { openingUsage } : {}),
  };
}

export function tariffCycleKey(at: number, cycle: ElectricityTariff['tierCycle']): string {
  const date = new Date(at);
  return `${date.getFullYear()}${cycle === 'month' ? `-${String(date.getMonth() + 1).padStart(2, '0')}` : ''}`;
}

export function tariffDescription(price: number, tariff?: ElectricityTariff): string {
  if (!tariff || tariff.mode === 'flat') return `按 ${price} 元/度估算`;
  return `${TARIFF_LABELS[tariff.mode]}估算${tariff.mode.includes('tiered') ? ` · 按${tariff.tierCycle === 'year' ? '年' : '月'}累计已知用电` : ''}`;
}

export function tariffCaveat(tariff?: ElectricityTariff): string {
  const time = tariff?.mode === 'time-of-use' || tariff?.mode === 'tiered-time-of-use';
  const tiers = tariff?.mode === 'tiered' || tariff?.mode === 'tiered-time-of-use';
  return [
    time
      ? '连续电量采样在各自覆盖时段内均匀分配；只有日总量的部分按全天分时均价估算，无法还原真实峰谷用电。'
      : '',
    tiers
      ? '阶梯按当前家庭所有已知设备在计费周期内合计，再按当日用电占比分摊；缺少家庭总表或周期记录时可能低估档位。'
      : '',
    tiers && tariff?.openingUsage?.kwh
      ? '填写的前期补充量只对匹配的家庭和计费周期生效，不加入用电与电费合计。'
      : '',
  ]
    .filter(Boolean)
    .join('');
}

interface Interval {
  start: number;
  end: number;
  kwh: number;
}

const startOfDay = (at: number) => {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const nextDay = (at: number) => {
  const d = new Date(startOfDay(at));
  d.setDate(d.getDate() + 1);
  return d.getTime();
};

/* 沿用本地电量的重置、缺口和三次采样规则。 */
function sampledIntervals(history: HistoryPoint[], now: number): Map<string, Interval[]> {
  const meters = new Map<string, Map<string, HistoryPoint[]>>();
  for (const p of retention(history, now)) {
    if (!p.key.startsWith('energy-cumulative:kwh:') || p.value < 0) continue;
    const counters = meters.get(p.did) ?? new Map<string, HistoryPoint[]>();
    const points = counters.get(p.key) ?? [];
    points.push(p);
    counters.set(p.key, points);
    meters.set(p.did, counters);
  }
  const selected = new Map<string, Interval[]>();
  for (const [did, counters] of meters) {
    const alternatives = [...counters.values()].map(meterIntervals);
    alternatives.sort(
      (a, b) =>
        b.reduce((s, p) => s + p.end - p.start, 0) - a.reduce((s, p) => s + p.end - p.start, 0),
    );
    selected.set(did, alternatives[0] ?? []);
  }
  return selected;
}

/* 仅在实际采样区间内分配增量。 */
function timeCost(interval: Interval, periods: ElectricityTariff['periods']): number {
  let at = interval.start;
  let weighted = 0;
  while (at < interval.end) {
    const d = new Date(at);
    const minute = d.getHours() * 60 + d.getMinutes();
    const index = periods.reduce((found, p, i) => (p.startMinute <= minute ? i : found), 0);
    const next = periods[index + 1];
    const boundary = new Date(at);
    if (next) boundary.setHours(Math.floor(next.startMinute / 60), next.startMinute % 60, 0, 0);
    else {
      boundary.setDate(boundary.getDate() + 1);
      boundary.setHours(0, 0, 0, 0);
    }
    const end = Math.min(interval.end, boundary.getTime());

    if (end <= at) return interval.kwh * periods[index].price;
    weighted += (end - at) * periods[index].price;
    at = end;
  }
  return (interval.kwh * weighted) / (interval.end - interval.start);
}

function tierCharge(kwh: number, used: number, tiers: ElectricityTariff['tiers']): number {
  let remaining = kwh;
  let total = 0;
  for (const tier of tiers) {
    const amount = Math.min(remaining, Math.max(0, (tier.upTo ?? Infinity) - used));
    total += amount * tier.price;
    remaining -= amount;
    used += amount;
    if (remaining <= 0) break;
  }
  return total;
}

export interface PricedEnergyPoint extends DailyEnergyPoint {
  cost: number | null;

  timedKwh: number;
}

/* 输入须按设备和日期合并。 */
export function priceEnergy(
  points: DailyEnergyPoint[],
  price: number,
  tariff?: ElectricityTariff,
  history: HistoryPoint[] = [],
  now = Date.now(),
  scope = '',
): PricedEnergyPoint[] {
  const mode = tariff?.mode ?? 'flat';
  const timed = mode === 'time-of-use' || mode === 'tiered-time-of-use';
  const tiered = mode === 'tiered' || mode === 'tiered-time-of-use';
  const sampled = timed ? sampledIntervals(history, now) : new Map<string, Interval[]>();
  const rows = points.map((p): PricedEnergyPoint => {
    if (!timed)
      return {
        ...p,
        timedKwh: 0,
        cost: Number.isFinite(price) && price >= 0 ? p.kwh * price : null,
      };
    const start = startOfDay(p.at);
    const end = nextDay(p.at);
    // 跨午夜采样不归入单日。
    const samples = (sampled.get(p.did) ?? []).filter(
      (s) => s.start >= start && s.end < end && startOfDay(s.end) === start,
    );
    let timedKwh = samples.reduce((sum, s) => sum + s.kwh, 0);
    // 同日电量只计一个来源。
    if (timedKwh > p.kwh + 1e-8) timedKwh = 0;
    const knownCost =
      timedKwh > 0 ? samples.reduce((sum, s) => sum + timeCost(s, tariff!.periods), 0) : 0;
    const average = timeCost({ start, end, kwh: 1 }, tariff!.periods);
    return { ...p, timedKwh, cost: knownCost + Math.max(0, p.kwh - timedKwh) * average };
  });
  if (!tiered) return rows;
  const cycles = new Map<string, Map<number, PricedEnergyPoint[]>>();
  for (const row of rows) {
    const cycle = tariffCycleKey(row.at, tariff!.tierCycle);
    const days = cycles.get(cycle) ?? new Map<number, PricedEnergyPoint[]>();
    const day = startOfDay(row.at);
    const entries = days.get(day) ?? [];
    entries.push(row);
    days.set(day, entries);
    cycles.set(cycle, days);
  }
  for (const [cycle, days] of cycles) {
    let used =
      tariff!.openingUsage?.scope === scope && tariff!.openingUsage?.cycle === cycle
        ? tariff!.openingUsage.kwh
        : 0;
    for (const [, entries] of [...days.entries()].sort(([a], [b]) => a - b)) {
      const kwh = entries.reduce((sum, p) => sum + p.kwh, 0);
      const charge = tierCharge(kwh, used, tariff!.tiers);
      for (const row of entries) {
        const allocated = kwh > 0 ? (charge * row.kwh) / kwh : 0;
        row.cost = (mode === 'tiered-time-of-use' ? (row.cost ?? 0) : 0) + allocated;
      }
      used += kwh;
    }
  }
  return rows;
}
