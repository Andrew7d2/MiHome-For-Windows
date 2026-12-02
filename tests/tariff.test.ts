import assert from 'node:assert/strict';
import test from 'node:test';
import { dayStart, energyDashboard } from '../shared/energy';
import { defaultTariff, priceEnergy, validateElectricityTariff } from '../shared/tariff';
import type { ElectricityTariff } from '../shared/tariff';
import type { DailyEnergyPoint, Device, HistoryPoint } from '../shared/types';

const at = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  new Date(year, month - 1, day, hour, minute).getTime();
const now = at(2026, 10, 20, 23, 59);
const point = (day: number, kwh: number, did = 'a', month = 10): DailyEnergyPoint => ({
  at: at(2026, month, day),
  did,
  kwh,
  source: 'cloud',
});
const close = (actual: number | null, expected: number) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const timed: ElectricityTariff = {
  ...defaultTariff('time-of-use'),
  periods: [
    { startMinute: 0, price: 0.2 },
    { startMinute: 480, price: 1 },
    { startMinute: 1320, price: 0.4 },
  ],
};
const tiered: ElectricityTariff = {
  ...defaultTariff('tiered'),
  tiers: [
    { upTo: 10, price: 0.5 },
    { upTo: 20, price: 1 },
    { upTo: null, price: 2 },
  ],
};
const samples: HistoryPoint[] = [
  { at: at(2026, 10, 20, 7, 55), value: 10 },
  { at: at(2026, 10, 20, 8, 5), value: 12 },
  { at: at(2026, 10, 20, 8, 10), value: 13 },
].map((p) => ({ ...p, did: 'a', key: 'energy-cumulative:kwh:3.1', source: 'local' }));

test('legacy single-price bills preserve zero, null for invalid prices and the old multiplication', () => {
  const result = priceEnergy([point(20, 0), point(19, 3)], 0.56, undefined, [], now);
  assert.equal(result[0].cost, 0);
  close(result[1].cost, 1.68);
  assert.equal(priceEnergy([point(20, 1)], NaN, undefined, [], now)[0].cost, null);
  assert.deepEqual(priceEnergy([], 1, timed, [], now), []);
});

test('daily-only time-of-use uses the weighted whole-day rate without claiming sampled time coverage', () => {
  const [row] = priceEnergy([point(20, 24)], 99, timed, [], now);
  close(row.cost, 8 * 0.2 + 14 * 1 + 2 * 0.4);
  assert.equal(row.timedKwh, 0);
});

test('observed increments split at a tariff boundary and a cloud remainder is estimated once', () => {
  const [local] = priceEnergy([{ ...point(20, 3), source: 'local' }], 0, timed, samples, now);
  close(local.cost, 2.2);
  assert.equal(local.timedKwh, 3);
  const [cloud] = priceEnergy([point(20, 5)], 0, timed, samples, now);
  close(cloud.cost, 2.2 + 2 * (16.4 / 24));
  assert.equal(cloud.timedKwh, 3);
  const [corrected] = priceEnergy([point(20, 2)], 0, timed, samples, now);
  assert.equal(corrected.timedKwh, 0);
  close(corrected.cost, 2 * (16.4 / 24));
});

test('isolated pairs, gaps, resets, other devices and midnight pairs cannot create timed consumption', () => {
  const variants = [
    samples.slice(0, 2),
    samples.map((p, i) => (i === 1 ? { ...p, at: p.at + 30 * 60_000 } : p)),
    samples.map((p, i) => (i === 1 ? { ...p, value: 0 } : p)),
    samples.map((p) => ({ ...p, did: 'other' })),
    samples.map((p, i) => ({
      ...p,
      at: at(2026, 10, i === 0 ? 19 : 20, i === 0 ? 23 : 0, i === 0 ? 55 : (i - 1) * 5),
    })),
  ];
  for (const history of variants) {
    const [row] = priceEnergy([point(20, 3)], 0, timed, history, now);

    if (history === variants.at(-1)) {
      assert.equal(row.timedKwh, 1);
      close(row.cost, 0.2 + 2 * (16.4 / 24));
    } else {
      assert.equal(row.timedKwh, 0);
      close(row.cost, 3 * (16.4 / 24));
    }
  }
});

test('tiers aggregate the whole household, split same-day charges fairly, and reset monthly', () => {
  const rows = priceEnergy(
    [point(19, 8), point(20, 4), point(20, 4, 'b'), point(30, 100, 'a', 9)],
    0,
    tiered,
    [],
    now,
  );
  close(rows[0].cost, 4);
  close(rows[1].cost, 3.5);
  close(rows[2].cost, 3.5);
  close(rows[3].cost, 175);
  close(
    rows.slice(0, 3).reduce((sum, p) => sum + p.cost!, 0),
    11,
  );
  const reversed = priceEnergy([...rows.slice(0, 3)].reverse(), 0, tiered, [], now);
  close(reversed[0].cost, 3.5);
});

test('annual tiers carry earlier months and combined tariffs add the tier surcharge to timed charges', () => {
  const annual = { ...tiered, tierCycle: 'year' as const };
  const rows = priceEnergy([point(30, 10, 'a', 9), point(20, 5)], 0, annual, [], now);
  close(rows[0].cost, 5);
  close(rows[1].cost, 5);
  const combined = {
    ...timed,
    mode: 'tiered-time-of-use' as const,
    tiers: [
      { upTo: 2, price: 0 },
      { upTo: null, price: 0.5 },
    ],
  };
  const [row] = priceEnergy([point(20, 3)], 0, combined, samples, now);
  close(row.cost, 2.7);
});

test('a declared opening usage sets only the matching household and cycle tier without inventing energy or billed cost', () => {
  const plan = {
    ...tiered,
    openingUsage: { scope: 'account-a/home-a', cycle: '2026-10', kwh: 12 },
  };
  assert.deepEqual(validateElectricityTariff(plan), plan);
  const rows = priceEnergy([point(20, 3), point(20, 2, 'b')], 0, plan, [], now, 'account-a/home-a');
  close(rows[0].cost, 3);
  close(rows[1].cost, 2);
  assert.equal(
    rows.reduce((sum, p) => sum + p.kwh, 0),
    5,
  );
  close(
    rows.reduce((sum, p) => sum + p.cost!, 0),
    5,
  );
  close(priceEnergy([point(20, 3)], 0, plan, [], now, 'account-a/home-b')[0].cost, 1.5);
  close(priceEnergy([point(20, 3, 'a', 9)], 0, plan, [], now, 'account-a/home-a')[0].cost, 1.5);
  const yearly = {
    ...plan,
    tierCycle: 'year' as const,
    openingUsage: { scope: 'account-a/home-a', cycle: '2026', kwh: 20 },
  };
  close(priceEnergy([point(20, 3)], 0, yearly, [], now, 'account-a/home-a')[0].cost, 6);
});

test('today, device, month and distribution daily sums use one tariff allocation and exclude other homes', () => {
  const devices = ['a', 'b'].map((did): Device => ({
    did,
    name: did,
    roomName: '',
    model: 'cuco.plug.v3',
    kind: 'plug',
    online: true,
    properties: [],
    actions: [],
  }));
  const data = energyDashboard(
    devices,
    [point(19, 8), point(20, 4), point(20, 4, 'b'), point(19, 10000, 'not-this-home')],
    0.56,
    now,
    tiered,
  );
  close(data.todayCost, 7);
  close(data.monthCost, 11);
  close(
    data.devices.reduce((sum, d) => sum + (d.monthCost ?? 0), 0),
    data.monthCost!,
  );
  close(
    data.pricedDaily
      .filter((p) => dayStart(p.at) === dayStart(now))
      .reduce((sum, p) => sum + p.cost!, 0),
    data.todayCost!,
  );
  assert.equal(
    data.pricedDaily.some((p) => p.did === 'not-this-home'),
    false,
  );
});

test('tariff settings reject incomplete schedules, invalid money, unbounded middle tiers and unsafe sizes', () => {
  assert.deepEqual(validateElectricityTariff(timed), timed);
  for (const value of [
    null,
    { ...timed, mode: '__proto__' },
    { ...timed, periods: [{ startMinute: 1, price: 1 }] },
    {
      ...timed,
      periods: [
        { startMinute: 0, price: 1 },
        { startMinute: 0, price: 2 },
      ],
    },
    { ...timed, periods: [{ startMinute: 0, price: NaN }] },
    { ...timed, periods: Array.from({ length: 25 }, (_, i) => ({ startMinute: i, price: 1 })) },
    {
      ...tiered,
      tiers: [
        { upTo: null, price: 1 },
        { upTo: null, price: 2 },
      ],
    },
    {
      ...tiered,
      tiers: [
        { upTo: 10, price: 1 },
        { upTo: 9, price: 1 },
        { upTo: null, price: 1 },
      ],
    },
    { ...tiered, tiers: [{ upTo: 10, price: 1 }] },
    { ...tiered, tiers: [{ upTo: null, price: -1 }] },
    { ...tiered, tierCycle: 'day' },
    { ...tiered, openingUsage: { scope: 'home', cycle: '2026-13', kwh: 0 } },
    { ...tiered, openingUsage: { scope: 'home', cycle: '2026-10', kwh: -1 } },
    { ...tiered, openingUsage: { cycle: '2026-10', kwh: 1 } },
    { ...tiered, tierCycle: 'year', openingUsage: { scope: 'home', cycle: '2026-10', kwh: 1 } },
  ])
    assert.throws(() => validateElectricityTariff(value));
});
