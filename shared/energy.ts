import { meterReading, type MeterReading } from './meter';
export { meterReading } from './meter';
import { collectSamples, summarizeEnergy } from './analytics';
import { ENERGY_MODELS } from './energy-sources';
import { priceEnergy, type ElectricityTariff, type PricedEnergyPoint } from './tariff';
import type { DailyEnergyPoint, Device, HistoryPoint } from './types';
import { DAILY_ENERGY_RETENTION_MS } from './history-data';

export const ENERGY_DAY_MS = 86_400_000;
export const dayStart = (at: number): number => {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
/* 同设备同日电量按来源去重。 */
export function mergeDailyEnergy(points: DailyEnergyPoint[], now: number): DailyEnergyPoint[] {
  const selected = new Map<string, DailyEnergyPoint>();
  const conflicts = new Set<string>();
  for (const point of points) {
    if (
      !point ||
      !finite(point.at) ||
      !finite(point.kwh) ||
      point.kwh < 0 ||
      point.kwh > Number.MAX_SAFE_INTEGER ||
      point.at < now - DAILY_ENERGY_RETENTION_MS ||
      point.at > now ||
      typeof point.did !== 'string' ||
      !point.did ||
      !['cloud', 'local'].includes(point.source)
    )
      continue;
    const key = JSON.stringify([point.did, dayStart(point.at)]);
    const old = selected.get(key);
    if (!old || (old.source === 'local' && point.source === 'cloud')) {
      selected.set(key, { ...point });
      conflicts.delete(key);
    } else if (old.source === point.source) {
      if (point.at > old.at) {
        selected.set(key, { ...point });
        conflicts.delete(key);
      } else if (point.at === old.at && point.kwh !== old.kwh) conflicts.add(key);
    }
  }
  return [...selected.entries()]
    .filter(([key]) => !conflicts.has(key))
    .map(([, point]) => point)
    .sort((a, b) => a.at - b.at || a.did.localeCompare(b.did));
}

/* 保留离线电表的已确认历史。 */
export function reconcileDailyEnergy(
  previous: DailyEnergyPoint[],
  incoming: DailyEnergyPoint[],
  now: number,
): DailyEnergyPoint[] {
  const rows = new Map<string, DailyEnergyPoint>();
  for (const point of mergeDailyEnergy(previous, now))
    rows.set(JSON.stringify([point.did, dayStart(point.at)]), point);
  for (const point of mergeDailyEnergy(incoming, now)) {
    const key = JSON.stringify([point.did, dayStart(point.at)]);
    const old = rows.get(key);
    if (
      !old ||
      (point.source === 'cloud' && old.source === 'local') ||
      (old.source === point.source && point.at >= old.at)
    )
      rows.set(key, point);
  }
  return [...rows.values()].sort((a, b) => a.at - b.at || a.did.localeCompare(b.did));
}

/* 缺测与跨午夜区间不估算日用电。 */
export function localDailyEnergy(
  history: HistoryPoint[],
  devices: Device[],
  now = Date.now(),
): DailyEnergyPoint[] {
  const byDevice = new Map(devices.map((device) => [device.did, [] as HistoryPoint[]]));
  for (const point of history)
    if (point && typeof point.key === 'string' && point.key.startsWith('energy-cumulative:'))
      byDevice.get(point.did)?.push(point);
  return devices.flatMap((device) =>
    summarizeEnergy(byDevice.get(device.did) ?? [], [device], {
      days: 400,
      price: 0,
      now,
    }).daily.map((point) => ({
      at: new Date(point.day + 'T00:00:00').getTime(),
      did: device.did,
      kwh: point.kwh,
      source: 'local' as const,
    })),
  );
}

export interface EnergyDay {
  at: number;
  kwh: number | null;
  devices: number;
  partial: boolean;
}

export function energyDashboard(
  devices: Device[],
  points: DailyEnergyPoint[],
  price: number,
  now = Date.now(),
  tariff?: ElectricityTariff,
  history: HistoryPoint[] = [],
  scope = '',
) {
  const byId = new Map(devices.map((device) => [device.did, device]));
  const daily = mergeDailyEnergy(points, now).filter((point) => {
    const device = byId.get(point.did);
    if (!device) return false;
    if (point.source === 'cloud') return true;
    return device.properties.some((p) => meterReading(p, device)?.label === '累计用电');
  });
  const usableHistory = history.filter((point) => {
    const device = byId.get(point.did);
    return (
      device &&
      (!point.key.startsWith('energy-cumulative:kwh:') ||
        device.properties.some(
          (p) =>
            p.key === point.key.slice('energy-cumulative:kwh:'.length) &&
            meterReading(p, device)?.label === '累计用电',
        ))
    );
  });
  const pricedDaily = priceEnergy(daily, price, tariff, usableHistory, now, scope);
  const cost = (rows: PricedEnergyPoint[]) =>
    rows.length && rows.every((point) => point.cost !== null)
      ? rows.reduce((sum, point) => sum + point.cost!, 0)
      : null;
  const meterIds = new Set([
    ...devices
      .filter(
        (device) =>
          Object.hasOwn(ENERGY_MODELS, device.model) ||
          device.properties.some((p) => meterReading(p, device)),
      )
      .map((device) => device.did),
    ...daily.map((point) => point.did),
  ]);
  const today = dayStart(now);
  const month = new Date(now);
  month.setDate(1);
  month.setHours(0, 0, 0, 0);
  const monthStart = month.getTime();
  const bucket = (at: number, rows = daily): EnergyDay => {
    const readings = rows.filter((point) => dayStart(point.at) === at);
    return {
      at,
      kwh: readings.length ? readings.reduce((sum, point) => sum + point.kwh, 0) : null,
      devices: readings.length,
      partial:
        readings.length < meterIds.size || readings.some((point) => point.source === 'local'),
    };
  };
  const days: EnergyDay[] = Array.from({ length: 8 }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() - 7 + index);
    return bucket(date.getTime());
  });
  const knownDays = days.slice(0, 7).filter((day) => day.kwh !== null);
  const average = knownDays.length
    ? knownDays.reduce((sum, day) => sum + day.kwh!, 0) / knownDays.length
    : null;
  const total = (rows: DailyEnergyPoint[]) =>
    rows.length ? rows.reduce((sum, point) => sum + point.kwh, 0) : null;
  const todayPoints = daily.filter((point) => dayStart(point.at) === today);
  const monthPoints = daily.filter((point) => point.at >= monthStart);
  const monthDays = new Set(monthPoints.map((point) => dayStart(point.at))).size;
  const todayKwh = total(todayPoints),
    monthKwh = total(monthPoints);
  const power = collectSamples(devices, now).filter((point) => point.key === 'power');
  const currentPower = power.length ? power.reduce((sum, point) => sum + point.value, 0) : null;
  return {
    days,
    daily,
    pricedDaily,
    average,
    averageDays: knownDays.length,
    averagePartial: knownDays.length < 7 || knownDays.some((day) => day.partial),
    todayKwh,
    monthKwh,
    todayCost: cost(pricedDaily.filter((point) => dayStart(point.at) === today)),
    monthCost: cost(pricedDaily.filter((point) => point.at >= monthStart)),
    todayPartial: bucket(today).partial,
    monthPartial:
      monthDays < new Date(now).getDate() ||
      monthPoints.some((point) => point.source === 'local') ||
      monthPoints.length < new Date(now).getDate() * meterIds.size,
    currentPower,
    powerDevices: power.length,
    devices: devices
      .filter((device) => meterIds.has(device.did))
      .map((device) => {
        const rows = daily.filter((point) => point.did === device.did);
        const todayKwh = total(rows.filter((point) => dayStart(point.at) === today));
        const monthKwh = total(rows.filter((point) => point.at >= monthStart));
        return {
          ...device,
          readings: device.properties
            .map((p) => meterReading(p, device))
            .filter((value): value is MeterReading => value !== null),
          todayKwh,
          monthKwh,
          todayCost: cost(
            pricedDaily.filter((point) => point.did === device.did && dayStart(point.at) === today),
          ),
          monthCost: cost(
            pricedDaily.filter((point) => point.did === device.did && point.at >= monthStart),
          ),
          local: rows.some((point) => point.source === 'local'),
        };
      }),
  };
}
