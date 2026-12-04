import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  classifyDevice,
  collectSamples,
  retention,
  summarizeEnergy,
  MAX_METER_GAP_MS,
} from '../shared/analytics';
import type { Device, HistoryPoint, PropertyView } from '../shared/types';

const now = new Date('2026-10-14T12:00:00Z').getTime();
const day = 86_400_000;
const prop = (
  name: string,
  value: unknown,
  unit: string,
  extra: Partial<PropertyView> = {},
): PropertyView => ({
  key: '2.1',
  siid: 2,
  piid: 1,
  name,
  description: name,
  format: 'float',
  access: ['read'],
  status: 'ok',
  updatedAt: now,
  value,
  unit,
  ...extra,
});
const device = (properties: PropertyView[], extra: Partial<Device> = {}): Device => ({
  did: 'plug-a',
  name: '插座',
  model: 'cuco.plug.v3',
  online: true,
  roomName: '书房',
  kind: 'plug',
  properties,
  actions: [],
  ...extra,
});
const counter = (
  minutes: number,
  value: number,
  did = 'plug-a',
  key = 'energy-cumulative:kwh:2.1',
): HistoryPoint => ({ at: now - minutes * 60_000, did, key, value, source: 'local' });

test('classification recognizes model and service categories without granting controls', () => {
  assert.equal(classifyDevice('zhimi.airp.mb4'), 'purifier');
  assert.equal(classifyDevice('lumi.acpartner.mcn02'), 'climate');
  assert.equal(classifyDevice('mibx2.washer.t19'), 'washer');
  assert.equal(classifyDevice('chuangmi.camera.ipc019'), 'camera');
  assert.equal(classifyDevice('unknown.device', ['ip-camera', 'speaker']), 'camera');
  assert.equal(classifyDevice('unknown.device', ['temperature-humidity-sensor']), 'sensor');
  assert.equal(classifyDevice('cgllc.airmonitor.s1'), 'sensor');
  assert.equal(classifyDevice('unknown.product'), 'other');
});

test('source eligibility excludes climate temperatures and purifier humidity, retaining actual air-monitor readings', () => {
  const readings = collectSamples(
    [
      device([prop('temperature', 25, 'celsius')], { kind: 'climate' }),
      device([prop('relative-humidity', 52, 'percentage')], { did: 'purifier', kind: 'purifier' }),
      device(
        [
          prop('temperature', 77, 'fahrenheit'),
          prop('relative-humidity', 0.6, 'ratio', { piid: 2 }),
        ],
        { did: 'meter', kind: 'sensor', model: 'lumi.sensor_ht.agl01' },
      ),
      device([prop('pm2.5-density', 12, 'ug/m3')], { did: 'airp', kind: 'purifier' }),
      device(
        [
          prop('carbon-dioxide-density', 620, 'ppm'),
          prop('tvoc-density', 140, 'ug/m3', { piid: 2 }),
          prop('temperature', 24, 'celsius', { piid: 3 }),
        ],
        { did: 'monitor', kind: 'sensor', model: 'cgllc.airmonitor.s1' },
      ),
    ],
    now,
  );
  assert.deepEqual(
    readings.map((p) => [p.did, p.key, p.value]),
    [
      ['meter', 'temperature', 25],
      ['meter', 'humidity', 60],
      ['airp', 'pm2.5', 12],
      ['monitor', 'co2', 620],
      ['monitor', 'tvoc', 0.14],
    ],
  );
});

test('only real successful bounded numeric reads are collected, normalized with identity', () => {
  assert.deepEqual(
    collectSamples(
      [
        device([
          prop('electric-energy', 12_500, 'watt-hour'),
          prop('power', 0.04, 'kilowatt', { piid: 2 }),
          prop('electric-energy', 8, 'none', { piid: 3 }),
          prop('power', 30, 'watt', { status: 'stale', piid: 4 }),
          prop('power', true, 'watt', { piid: 5 }),
          prop('power', 30, 'watt', { updatedAt: now - MAX_METER_GAP_MS - 1, piid: 6 }),
          prop('power', Infinity, 'watt', { piid: 7 }),
          prop('power', 10, 'watt', { updatedAt: undefined, piid: 8 }),
        ]),
      ],
      now,
    ),
    [
      { at: now, did: 'plug-a', key: 'energy-cumulative:kwh:2.1', value: 12.5, source: 'local' },
      { at: now, did: 'plug-a', key: 'power', value: 40, source: 'local' },
    ],
  );
  assert.deepEqual(
    collectSamples([device([prop('power', 20, 'watt')], { online: false })], now),
    [],
  );
});

test('retention uses separate energy/environment lifetimes and removes conflicting/future data', () => {
  const history: HistoryPoint[] = [
    { ...counter(0, 3), at: now - 399 * day },
    { ...counter(0, 2), at: now - 401 * day },
    { ...counter(0, 22, 'sensor', 'temperature'), at: now - 34 * day },
    { ...counter(0, 20, 'sensor', 'temperature'), at: now - 36 * day },
    counter(-1, 4),
    counter(0, 4),
    counter(0, 5),
  ];
  const original = JSON.stringify(history);
  assert.equal(retention(history, now).length, 2);
  assert.equal(JSON.stringify(history), original);
});

test('standby watts are collected only with a fresh explicit standby state', () => {
  const power = prop('power', 1.2, 'watt');
  const status = prop('status', 2, 'none', {
    piid: 2,
    values: [{ value: 2, description: 'Standby' }],
  });
  const samples = (properties: (typeof power)[]) =>
    collectSamples([device(properties)], now).filter((point) => point.key === 'power-standby');
  assert.equal(samples([power]).length, 0);
  assert.equal(samples([power, { ...status, updatedAt: now - 6000 }]).length, 0);
  assert.equal(samples([power, { ...status, status: 'stale' }]).length, 0);
  assert.equal(samples([power, status])[0].value, 1.2);
});

test('one cumulative reading or isolated pair never becomes today consumption or zero', () => {
  const a = device([]);
  assert.equal(summarizeEnergy([counter(0, 250)], [a], { days: 1, price: 0.6, now }).kwh, null);
  assert.equal(
    summarizeEnergy([counter(5, 249), counter(0, 250)], [a], { days: 1, price: 0.6, now }).kwh,
    null,
  );
  assert.equal(summarizeEnergy([], [a], { days: 1, price: 0.6, now }).cost, null);
});

test('three contiguous meter observations produce measured interval difference and partial cost', () => {
  const summary = summarizeEnergy(
    [counter(10, 100), counter(5, 100.4), counter(0, 100.7)],
    [device([])],
    { days: 1, price: 0.6, now },
  );
  assert.ok(Math.abs(summary.kwh! - 0.7) < 1e-9);
  assert.ok(Math.abs(summary.cost! - 0.42) < 1e-9);
  assert.equal(summary.devices[0].observedMs, 10 * 60_000);
  assert.equal(summary.devices[0].intervals, 2);
  assert.equal(summary.partial, true);
  assert.equal(summary.daily.length, 1);
});

test('reset and outage gaps are not bridged; separate stable runs remain partial', () => {
  const summary = summarizeEnergy(
    [
      counter(120, 90),
      counter(115, 91),
      counter(110, 92),
      counter(20, 150),
      counter(15, 151),
      counter(10, 152),
      counter(5, 1),
      counter(0, 2),
    ],
    [device([])],
    { days: 1, price: 1, now },
  );
  assert.equal(summary.kwh, 4);
  assert.equal(summary.devices[0].observedMs, 20 * 60_000);
  assert.equal(summary.devices[0].intervals, 4);
});

test('missing devices retain null and alternate meters are never summed twice', () => {
  const summary = summarizeEnergy(
    [
      counter(10, 10),
      counter(5, 11),
      counter(0, 12),
      counter(10, 50, 'plug-a', 'energy-cumulative:kwh:3.1'),
      counter(5, 51, 'plug-a', 'energy-cumulative:kwh:3.1'),
      counter(0, 52, 'plug-a', 'energy-cumulative:kwh:3.1'),
    ],
    [device([]), device([], { did: 'plug-b' })],
    { days: 1, price: -1, now },
  );
  assert.equal(summary.kwh, 2);
  assert.equal(summary.cost, null);
  assert.equal(summary.devices[1].kwh, null);
});

test('verified unchanged meter intervals can truthfully be zero', () => {
  const summary = summarizeEnergy([counter(10, 90), counter(5, 90), counter(0, 90)], [device([])], {
    days: 1,
    price: 0.6,
    now,
  });
  assert.equal(summary.kwh, 0);
  assert.equal(summary.cost, 0);
  assert.equal(summary.partial, true);
});
