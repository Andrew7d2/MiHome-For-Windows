import assert from 'node:assert/strict';
import test from 'node:test';
import { energyChartRange, energyChartScale, energyChartTicks } from '../src/lib/energy-chart';

test('energy chart windows use calendar dates and include today through 23:59', () => {
  const now = new Date(2026, 9, 15, 8, 30).getTime();
  const today = energyChartRange(1, now);
  assert.equal(today.start, new Date(2026, 9, 15).getTime());
  assert.equal(today.end, new Date(2026, 9, 15, 23, 59, 59, 999).getTime());
  const week = energyChartRange(7, now);
  assert.equal(week.start, new Date(2026, 9, 9).getTime());
  assert.equal(week.end, today.end);
  const month = energyChartRange(30, new Date(2026, 0, 10, 6).getTime());
  assert.equal(month.start, new Date(2025, 11, 12).getTime());
});

test('weekly axes label each intervening date and daily axes finish at 23:59', () => {
  const now = new Date(2026, 9, 15, 8, 30).getTime();
  const week = energyChartRange(7, now);
  const ticks = energyChartTicks(7, week.start, week.end);
  assert.deepEqual(
    ticks.slice(0, -1).map((at) => new Date(at).getDate()),
    [9, 10, 11, 12, 13, 14, 15],
  );
  assert.equal(ticks.at(-1), week.end);
  const today = energyChartRange(1, now);
  const hours = energyChartTicks(1, today.start, today.end);
  assert.deepEqual(
    hours.slice(0, -1).map((at) => new Date(at).getHours()),
    [0, 4, 8, 12, 16, 20],
  );
  assert.equal(hours.at(-1), today.end);
});

test('energy axes include legible intermediate values for zero and fractional consumption', () => {
  for (const values of [[], [0], [0.001, 0.002], [2, 4.44], [119, 3000]]) {
    const scale = energyChartScale(values);
    assert.ok(Number.isFinite(scale.max) && scale.max > 0);
    assert.ok(scale.max >= Math.max(0, ...values));
    assert.equal(scale.ticks[0], 0);
    assert.equal(scale.ticks.at(-1), scale.max);
    assert.ok(scale.ticks.length >= 4);
    const formatted = scale.ticks.map((value) => value.toFixed(scale.digits));
    assert.equal(new Set(formatted).size, formatted.length);
  }
});
