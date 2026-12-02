/* 按自然日计算时间窗口。 */
export function energyChartRange(days: number, now: number) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - Math.max(1, days) + 1);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return { start: start.getTime(), end: end.getTime() };
}

export function energyChartTicks(days: number, start: number, end: number): number[] {
  if (days === 1) {
    return [0, 4, 8, 12, 16, 20]
      .map((hour) => {
        const at = new Date(start);
        at.setHours(hour);
        return at.getTime();
      })
      .concat(end);
  }
  const step = Math.max(1, Math.ceil(days / 8));
  const ticks: number[] = [];
  for (let index = 0; index < days; index += step) {
    const at = new Date(start);
    at.setDate(at.getDate() + index);
    ticks.push(at.getTime());
  }
  if (days > 7) {
    if (end - ticks.at(-1)! < (end - start) / 12) ticks.pop();
  }
  return [...ticks, end];
}

export function energyChartScale(values: number[]) {
  const highest = values.reduce((max, value) => Math.max(max, value), 0);
  const rawStep = (highest || 1) / 5;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].find((value) => value * magnitude >= rawStep)! * magnitude;
  const max = Math.ceil((highest || 1) / step) * step;
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, index) => index * step);
  return {
    max,
    ticks,
    digits: Math.max(
      0,
      Math.min(4, -Math.floor(Math.log10(step)) + (String(step / magnitude).includes('.') ? 1 : 0)),
    ),
  };
}
