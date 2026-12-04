import { dayStart, type energyDashboard } from './energy';

export function energyPeriods(
  data: ReturnType<typeof energyDashboard>,
  now: number,
  flatPrice?: number,
) {
  const date = new Date(now);
  const year = date.getFullYear(),
    month = date.getMonth();
  const today = dayStart(now);
  const start = (y: number, m: number, d = 1) => new Date(y, m, d).getTime();
  const monthStart = start(year, month);
  const monthLength = new Date(year, month + 1, 0).getDate();
  const comparisonDays = Math.min(date.getDate() - 1, new Date(year, month, 0).getDate());
  const meterCount = data.devices.length;
  const buckets = new Map<number, typeof data.pricedDaily>();
  for (const row of data.pricedDaily) {
    const day = dayStart(row.at);
    const values = buckets.get(day) ?? [];
    values.push(row);
    buckets.set(day, values);
  }
  const period = (from: number, to: number) => {
    let sum = 0,
      cost = 0,
      observed = 0,
      complete = 0,
      costsKnown = true,
      days = 0;
    const date = new Date(from);
    while (date.getTime() < to) {
      days++;
      const rows = buckets.get(date.getTime());
      if (rows?.length) {
        observed++;
        if (rows.length === meterCount && rows.every((row) => row.source === 'cloud')) complete++;
        for (const row of rows) {
          sum += row.kwh;
          if (row.cost === null) costsKnown = false;
          else cost += row.cost;
        }
      }
      date.setDate(date.getDate() + 1);
    }
    return {
      kwh: observed ? sum : null,
      estimatedCost: observed && costsKnown ? cost : null,
      observed,
      complete,
      days,
      partial: !days || complete < days,
    };
  };
  const monthClosed = period(monthStart, today);
  const forecastKwh =
    monthClosed.days >= 7 && !monthClosed.partial && monthClosed.kwh !== null
      ? (monthClosed.kwh / monthClosed.days) * monthLength
      : null;
  return {
    year,
    months: Array.from({ length: 12 }, (_, index) =>
      period(start(year, index), Math.min(today, start(year, index + 1))),
    ),
    yearToDate: period(start(year, 0), today),
    thisMonth: period(monthStart, start(year, month, comparisonDays + 1)),
    previousMonth: period(start(year, month - 1), start(year, month - 1, comparisonDays + 1)),
    comparisonDays,
    forecastKwh,
    forecastCost: forecastKwh !== null && flatPrice !== undefined ? forecastKwh * flatPrice : null,
    ranking: data.devices
      .filter((device) => device.monthKwh !== null)
      .sort((a, b) => b.monthKwh! - a.monthKwh!),
  };
}
