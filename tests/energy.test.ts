import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dayStart,
  energyDashboard,
  localDailyEnergy,
  mergeDailyEnergy,
  meterReading,
  reconcileDailyEnergy,
} from '../shared/energy';
import type { DailyEnergyPoint, Device, HistoryPoint, PropertyView } from '../shared/types';
import { cloudDailyEnergy } from '../electron/energy-history';
import { collectSamples, summarizeEnergy } from '../shared/analytics';
import { energySource } from '../electron/protocol/spec';
import {
  MijiaClient,
  normalizeEnergyRecords,
  ProtocolError,
  type DeviceSpec,
  type StatisticsQuery,
} from '../electron/protocol';

const now = new Date(2026, 9, 15, 12).getTime();
const day = 86_400_000;
function property(
  name: string,
  unit: string,
  value: unknown = 20,
  extra: Partial<PropertyView> = {},
): PropertyView {
  return {
    key: '3.1',
    siid: 3,
    piid: 1,
    name,
    description: name,
    format: 'float',
    access: ['read'],
    status: 'ok',
    updatedAt: now,
    unit,
    value,
    ...extra,
  };
}
function device(did = 'plug', properties: PropertyView[] = []): Device {
  return {
    did,
    name: '智能插座',
    roomName: '卧室',
    model: 'cuco.plug.v3',
    kind: 'plug',
    online: true,
    properties,
    actions: [],
  };
}
const point = (
  offset: number,
  kwh: number,
  did = 'plug',
  source: DailyEnergyPoint['source'] = 'cloud',
): DailyEnergyPoint => ({ at: dayStart(now) + offset * day, did, kwh, source });
const spec = (model = 'cuco.plug.v3'): DeviceSpec => ({
  model,
  specType: 'fixture.energy',
  description: '插座',
  properties: [],
  actions: [],
});

test('Xiaomi plug 4 incremental readings never become cumulative usage or local bill estimates', () => {
  const usage = property('power-consumption', 'kWh', 115, { key: '11.1', siid: 11, piid: 1 });
  const power = property('electric-power', 'watt', 115, { key: '11.2', siid: 11, piid: 2 });
  const mode = property('power-consumption-accumulation-way', 'none', false, {
    key: '11.3',
    siid: 11,
    piid: 3,
    format: 'bool',
  });
  const plug = { ...device('plug', [usage, power, mode]), model: 'xiaomi.plug.04' };
  assert.equal(meterReading(usage, plug), null);
  assert.equal(meterReading(power, plug)?.value, 115);
  assert.deepEqual(
    collectSamples([plug], now).map((p) => p.key),
    ['power'],
  );
  const legacy = [0, 1, 2].map((index) => ({
    at: now - (2 - index) * 60000,
    did: 'plug',
    key: 'energy-cumulative:kwh:11.1',
    value: 110 + index,
    source: 'local' as const,
  }));
  assert.equal(summarizeEnergy(legacy, [plug], { days: 1, price: 1, now }).kwh, null);
  assert.equal(energyDashboard([plug], [point(0, 115, 'plug', 'local')], 0.56, now).todayKwh, null);
  const dashboard = energyDashboard([plug], [point(-1, 5.68), point(0, 0.85)], 0.56, now);
  assert.ok(Math.abs(dashboard.monthKwh! - 6.53) < 1e-9);
  assert.equal(
    dashboard.devices[0].readings.some((r) => r.label === '累计用电'),
    false,
  );
  assert.equal(
    energyDashboard(
      [plug],
      [point(0, 5)],
      0.56,
      now,
      {
        mode: 'time-of-use',
        periods: [{ startMinute: 0, price: 0.56 }],
        tiers: [{ upTo: null, price: 0.56 }],
        tierCycle: 'month',
      },
      legacy,
    ).pricedDaily[0].timedKwh,
    0,
  );
  mode.value = true;
  assert.equal(meterReading(usage, plug)?.value, 115);
  mode.status = 'unavailable';
  assert.equal(meterReading(usage, plug), null);
});

test('meter display, sampling and cloud fallback share declared unit multipliers', () => {
  const usage = property('power-consumption', 'kWh', 6530, {
    description: '耗电量，单位：0.001kWh',
  });
  const plug = { ...device('meter', [usage]), model: 'fixture.cumulative-meter' };
  assert.equal(meterReading(usage, plug)?.value, 6.53);
  assert.equal(collectSamples([plug], now)[0].value, 6.53);
  assert.equal(
    energySource(plug.model, [
      { ...usage, service: 'power-consumption', serviceDescription: '功耗参数' },
    ])?.kwhFactor,
    0.001,
  );
  const threshold = property('power', 'watt', 2500, { description: '功率阈值' });
  assert.equal(meterReading(threshold), null);
  assert.deepEqual(collectSamples([device('meter', [threshold])], now), []);
});

test('refresh retains omitted confirmed meters, accepts corrected zero and never replaces cloud with local', () => {
  const previous = [point(0, 2), point(0, 3, 'second'), point(-1, 4)];
  const result = reconcileDailyEnergy(previous, [point(0, 0), point(0, 9, 'second', 'local')], now);
  assert.deepEqual(result, [point(-1, 4), point(0, 0), point(0, 3, 'second')]);
  assert.deepEqual(reconcileDailyEnergy(result, [], now), result);
  assert.deepEqual(reconcileDailyEnergy([point(-402, 2)], [], now), []);
});

test('meter dashboard displays actual power, voltage, current and energy with canonical units', () => {
  assert.equal(meterReading(property('electric-power', 'kilowatt', 0.2))?.value, 200);
  assert.equal(meterReading(property('voltage', 'millivolt', 220000))?.value, 220);
  assert.equal(meterReading(property('electric-current', 'milliampere', 650))?.value, 0.65);
  assert.equal(meterReading(property('electric-energy', 'watt-hour', 1200))?.value, 1.2);
  for (const p of [
    property('overload-protection', 'watt'),
    property('voltage-threshold', 'volt'),
    property('voltage', 'volt', 260, { description: '电压保护阈值' }),
    property('battery-voltage', 'volt'),
    property('current', 'none'),
    property('on', 'none', true, { format: 'bool' }),
    property('power', 'watt', 1, { values: [{ value: 1, description: '开启' }] }),
  ])
    assert.equal(meterReading(p), null, p.name);
  assert.equal(
    meterReading(property('voltage', 'volt', 220, { status: 'unavailable' }))?.value,
    null,
  );
  assert.equal(meterReading(property('voltage', 'volt', 220, { status: 'stale' }))?.stale, true);
});

test('daily merging favors cloud over local, never double counts, and rejects conflicting, future or malformed readings', () => {
  assert.deepEqual(
    mergeDailyEnergy(
      [
        point(0, 0.2, 'plug', 'local'),
        point(0, 1.2),
        point(0, 1.2),
        point(-1, 0),
        point(-2, 2),
        point(-2, 3),
        point(1, 1),
        point(-402, 1),
        { ...point(0, 1), did: 'bad', kwh: NaN },
        { ...point(0, 1), did: 'negative', kwh: -1 },
      ],
      now,
    ),
    [point(-1, 0), point(0, 1.2)],
  );
});

test('today, month and cost use calendar boundaries, exclude other households, and preserve zero', () => {
  const devices = [device()];
  const data = energyDashboard(
    devices,
    [point(0, 0), point(-1, 2), point(-14, 1), point(-15, 8), point(0, 400, 'elsewhere')],
    0.6,
    now,
  );
  assert.equal(data.todayKwh, 0);
  assert.equal(data.todayCost, 0);
  assert.equal(data.monthKwh, 3);
  assert.ok(Math.abs(data.monthCost! - 1.8) < 1e-9);
  assert.equal(data.devices[0].monthCost, data.monthCost);
  assert.equal(data.days.at(-1)?.kwh, 0);
  assert.equal(data.days[0].kwh, null);
  assert.equal(data.monthPartial, true);
  assert.equal(energyDashboard(devices, [], 0.6, now).todayKwh, null);
});

test('seven-day average excludes today and unknown days, marks incomplete measurement coverage', () => {
  const data = energyDashboard(
    [device(), device('plug-b', [property('electric-power', 'watt')])],
    [point(-7, 1), point(-6, 3), point(0, 12)],
    1,
    now,
  );
  assert.equal(data.average, 2);
  assert.equal(data.averageDays, 2);
  assert.equal(data.averagePartial, true);
  assert.equal(data.days.at(-1)?.partial, true);
  const complete = energyDashboard(
    [device()],
    Array.from({ length: 7 }, (_, index) => point(index - 7, index)),
    1,
    now,
  );
  assert.equal(complete.average, 3);
  assert.equal(complete.averagePartial, false);
});

test('local day differences require continuous samples and never bridge midnight, resets or isolated pairs', () => {
  const today = dayStart(now);
  const readings: HistoryPoint[] = [
    { at: today - 10 * 60000, value: 10 },
    { at: today - 5 * 60000, value: 11 },
    { at: today + 5 * 60000, value: 12 },
    { at: today + 10 * 60000, value: 13 },
    { at: today + 15 * 60000, value: 0 },
    { at: today + 20 * 60000, value: 1 },
  ].map((p) => ({ ...p, did: 'plug', key: 'energy-cumulative:kwh:3.1', source: 'local' }));
  const daily = localDailyEnergy(readings, [device()], now);
  assert.equal(daily.length, 2);
  assert.equal(daily.find((p) => p.at === today)?.kwh, 1);
  assert.equal(daily.find((p) => p.at < today)?.kwh, 1);
  assert.equal(energyDashboard([device()], daily, 1, now).todayPartial, true);
  assert.deepEqual(localDailyEnergy(readings.slice(0, 2), [device()], now), []);
});

test('current power sums only fresh successful measurements, while reporting all metering devices', () => {
  const a = device('a', [property('electric-power', 'watt', 42)]);
  const b = device('b', [property('electric-power', 'watt', 500, { status: 'stale' })]);
  const c = { ...device('c', [property('electric-power', 'watt', 100)]), online: false };
  const data = energyDashboard([a, b, c], [], 1, now);
  assert.equal(data.currentPower, 42);
  assert.equal(data.powerDevices, 1);
  assert.equal(data.devices.length, 3);
});

test('known daily-statistic meters stay visible when readings are unavailable without assigning zero consumption', () => {
  const known = { ...device(), model: 'lumi.acpartner.mcn02', online: false };
  const unknown = { ...device('unknown'), model: 'unknown.plug.model' };
  const data = energyDashboard([known, unknown], [], 0.5, now);
  assert.equal(data.devices.length, 1);
  assert.equal(data.devices[0].model, known.model);
  assert.equal(data.devices[0].todayKwh, null);
  assert.equal(data.devices[0].monthCost, null);
});

test('daily cloud normalization rejects conflicting duplicate timestamps and malformed data', () => {
  assert.deepEqual(
    normalizeEnergyRecords(
      [
        { time: 100, value: '[5]' },
        { time: 100, value: '[5]' },
        { time: 101, value: '[6]' },
        { time: 101, value: '[7]' },
        { time: 102, value: '[0]' },
        { time: 103, value: '[-1]' },
      ],
      { key: '3.1', dataType: 'stat_day_v3', kwhFactor: 0.01 },
      100000,
      103000,
    ),
    [
      { at: 100000, kwh: 0.05 },
      { at: 102000, kwh: 0 },
    ],
  );
});

test('daily statistics pagination handles ascending pages without duplicating observations', async () => {
  const client = new MijiaClient({ now: () => now });
  const calls: StatisticsQuery[] = [];
  const from = Math.floor((now - day) / 1000);
  client.getStatistics = async (query) => {
    calls.push(query);
    return calls.length === 1
      ? Array.from({ length: 500 }, (_, index) => ({ time: from + index, value: '[1]' }))
      : [{ time: from + 500, value: '[2]' }];
  };
  const result = await client.getEnergyHistory(device(), spec(), now - day, now);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].time_start, from + 500);
  assert.equal(result.length, 501);
  assert.equal(result.at(-1)?.kwh, 0.02);
  await assert.rejects(client.getEnergyHistory(device(), spec(), now, now + 1), ProtocolError);
  await assert.rejects(
    client.getEnergyHistory(device(), spec(), now - 401 * day, now),
    ProtocolError,
  );
  assert.equal(calls.length, 2);
});

test('daily statistics pagination has a hard bound even if the server repeats full pages', async () => {
  const client = new MijiaClient({ now: () => now });
  let calls = 0;
  const first = Math.floor((now - day) / 1000);
  client.getStatistics = async () => {
    calls++;
    return Array.from({ length: 500 }, (_, index) => ({ time: first + index, value: '[0]' }));
  };
  const rows = await client.getEnergyHistory(device(), spec(), now - day, now);
  assert.equal(calls, 2);
  assert.equal(rows.length, 500);
});

test('cloud daily fetch is cached, bounded in concurrency and does not turn unavailable meters into zero', async () => {
  let active = 0,
    peak = 0,
    calls = 0;
  const fake = {
    accountKey: () => 'account-a',
    async getEnergyHistory(d: Device) {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      if (d.did === 'unavailable') throw new Error('no statistics');
      return [{ at: dayStart(now), kwh: d.did === 'zero' ? 0 : 2 }];
    },
  };
  const client = fake as unknown as MijiaClient;
  const devices = ['a', 'b', 'c', 'd', 'zero', 'unavailable'].map((did) => device(did));
  const specs = new Map(devices.map((d) => [d.did, spec()]));
  const [a, b] = await Promise.all([
    cloudDailyEnergy(client, devices, specs, 40, now),
    cloudDailyEnergy(client, devices, specs, 40, now),
  ]);
  assert.equal(calls, 6);
  assert.equal(peak, 3);
  assert.deepEqual(a, b);
  assert.equal(a.length, 5);
  assert.equal(a.find((p) => p.did === 'zero')?.kwh, 0);
  a[0].kwh = 900;
  assert.ok(
    (await cloudDailyEnergy(client, devices, specs, 40, now + 1)).every((p) => p.kwh !== 900),
  );
  assert.equal(calls, 6);
});

test('account changes discard an in-flight cloud energy result and an all-failed read remains retryable', async () => {
  let account = 'a';
  let finish!: () => void;
  const fake = {
    accountKey: () => account,
    getEnergyHistory: async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      return [{ at: dayStart(now), kwh: 1 }];
    },
  };
  const client = fake as unknown as MijiaClient;
  const pending = cloudDailyEnergy(client, [device()], new Map([['plug', spec()]]), 40, now);
  account = 'b';
  finish();
  assert.deepEqual(await pending, []);
  let calls = 0;
  fake.getEnergyHistory = async () => {
    calls++;
    throw new Error('offline');
  };
  await cloudDailyEnergy(client, [device()], new Map([['plug', spec()]]), 40, now);
  await cloudDailyEnergy(client, [device()], new Map([['plug', spec()]]), 40, now);
  assert.equal(calls, 1);
  await cloudDailyEnergy(client, [device()], new Map([['plug', spec()]]), 40, now + 30_001);
  assert.equal(calls, 2);
});

test('unknown meters and missing units never bill cached local daily energy, cloud reports remain valid', () => {
  for (const properties of [
    [],
    [property('power-consumption', '')],
    [property('electric-power', 'watt')],
  ]) {
    const d = device('plug', properties);
    assert.equal(
      energyDashboard([d], [{ at: now, did: 'plug', kwh: 115, source: 'local' }], 1, now).todayKwh,
      null,
    );
    assert.equal(
      energyDashboard([d], [{ at: now, did: 'plug', kwh: 6.53, source: 'cloud' }], 1, now).todayKwh,
      6.53,
    );
  }
});

test('cloud daily history includes more than sixty meters and caches successful empty responses', async () => {
  let calls = 0;
  const fake = {
    accountKey: () => 'many-devices',
    getEnergyHistory: async () => {
      calls++;
      return [];
    },
  } as unknown as MijiaClient;
  const devices = Array.from({ length: 75 }, (_, i) => device(String(i)));
  const specs = new Map(devices.map((d) => [d.did, spec()]));
  assert.deepEqual(await cloudDailyEnergy(fake, devices, specs, 30, now), []);
  assert.equal(calls, 75);
  await cloudDailyEnergy(fake, devices, specs, 30, now + 1000);
  assert.equal(calls, 75);
  await cloudDailyEnergy(fake, devices, specs, 30, now + 300001);
  assert.equal(calls, 150);
});
