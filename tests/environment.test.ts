import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dedicatedTemperatureSensors,
  environmentMetric,
  environmentReadings,
  environmentSeries,
  environmentValue,
  ENVIRONMENT_GAP_MS,
  isAirMonitor,
} from '../shared/environment';
import { collectSamples } from '../shared/analytics';
import type { Device, HistoryPoint, PropertyView } from '../shared/types';

const now = 1_800_000_000_000;

test('mp5 unitless MIOT properties retain PM2.5 and raw dust without accepting alarms or arbitrary unitless properties', () => {
  const pm = property('pm2.5-density', 18, '', { format: 'uint16', range: [0, 1000, 1] });
  const dust = property('pm10-density', 1, '', { format: 'uint8', key: '2.2', range: [0, 100, 1] });
  const purifier = device('purifier', 'xiaomi.airp.mp5', [pm, dust], { kind: 'purifier' });
  assert.deepEqual(
    environmentReadings([purifier], now).map((r) => [r.key, r.value]),
    [
      ['pm2.5', 18],
      ['dust', 1],
    ],
  );
  assert.equal(environmentMetric({ ...purifier, model: 'unknown.airp.test' }, pm), null);
  assert.equal(environmentMetric(purifier, { ...pm, unit: 'ppm' }), null);
  assert.equal(environmentMetric(purifier, { ...dust, name: 'particle-abnormal-on' }), null);
  assert.equal(environmentMetric(purifier, { ...dust, access: ['write'] }), null);
  assert.deepEqual(
    environmentReadings([{ ...purifier, properties: [{ ...dust, value: 101 }] }], now),
    [],
  );
  assert.equal(environmentReadings([{ ...purifier, online: false }], now)[0].stale, true);
});
function property(
  name: string,
  value: number,
  unit: string,
  extra: Partial<PropertyView> = {},
): PropertyView {
  return {
    key: '2.1',
    siid: 2,
    piid: 1,
    name,
    description: name,
    format: 'float',
    access: ['read'],
    value,
    unit,
    status: 'ok',
    updatedAt: now,
    ...extra,
  };
}
function device(
  did: string,
  model: string,
  properties: PropertyView[],
  extra: Partial<Device> = {},
): Device {
  return {
    did,
    model,
    name: did,
    roomName: did,
    kind: 'sensor',
    online: true,
    properties,
    actions: [],
    ...extra,
  };
}
function point(did: string, at: number, value: number, key = 'temperature'): HistoryPoint {
  return { did, at, value, key, source: 'cloud' };
}

test('both dedicated thermometers remain independent from air-monitor temperature', () => {
  const a = device('bedroom', 'miaomiaoce.sensor_ht.t2', [
    property('temperature', 25.1, 'celsius'),
    property('relative-humidity', 48, 'percentage'),
  ]);
  const b = device('balcony', 'lumi.weather.v1', [
    property('temperature', 24.9, 'celsius'),
    property('relative-humidity', 50, 'percentage'),
  ]);
  const monitor = device('monitor', 'shuse.airm.ss006', [
    property('temperature', 26, 'celsius'),
    property('co2-density', 650, 'ppm'),
  ]);
  assert.equal(isAirMonitor(monitor), true);
  assert.deepEqual(
    dedicatedTemperatureSensors([a, monitor, b]).map((d) => d.did),
    ['bedroom', 'balcony'],
  );
  assert.deepEqual(
    environmentReadings([a, b], now).map((p) => [p.device.did, p.key, p.value]),
    [
      ['bedroom', 'temperature', 25.1],
      ['bedroom', 'humidity', 48],
      ['balcony', 'temperature', 24.9],
      ['balcony', 'humidity', 50],
    ],
  );
});

test('published shuse ss006 CO2, HCHO and TVOC names produce canonical real samples', () => {
  const monitor = device('monitor', 'shuse.airm.ss006', [
    property('co2-density', 650, 'ppm', { key: '2.1029', piid: 1029 }),
    property('hcho-density', 0.02, 'mg/m3', { key: '2.1030', piid: 1030 }),
    property('tvoc-density', 0.12, 'mg/m3', { key: '2.1031', piid: 1031 }),
  ]);
  assert.deepEqual(
    collectSamples([monitor], now).map((p) => [p.key, p.value]),
    [
      ['co2', 650],
      ['formaldehyde', 0.02],
      ['tvoc', 0.12],
    ],
  );
});

test('purifier PM2.5 and air-monitor units use explicit conversions without guessing', () => {
  const purifier = device('purifier', 'zhimi.airp.mb4', [], { kind: 'purifier' });
  const pm = property('pm2.5-density', 0.012, 'mg/m³');
  assert.equal(environmentMetric(purifier, pm), 'pm2.5');
  assert.equal(environmentValue(pm, 'pm2.5'), 12);
  assert.equal(environmentValue(property('tvoc-density', 140, 'µg/m³'), 'tvoc'), 0.14);
  assert.equal(environmentValue(property('temperature', 77, 'fahrenheit'), 'temperature'), 25);
  assert.ok(
    Math.abs(environmentValue(property('relative-humidity', 0.56, 'ratio'), 'humidity')! - 56) <
      1e-9,
  );
  assert.equal(environmentMetric(purifier, property('pm2.5-density', 12, 'none')), null);
  assert.equal(environmentValue(property('pm2.5-density', 1e308, 'mg/m3'), 'pm2.5'), null);
  assert.equal(
    environmentValue(property('co2-density', 9000, 'ppm', { range: [0, 8000, 1] }), 'co2'),
    null,
  );
});

test('targets, thresholds, malformed units and control booleans are not environmental measurements', () => {
  const sensor = device('sensor', 'lumi.weather.v1', []);
  for (const p of [
    property('target-temperature', 25, 'celsius'),
    property('temperature-threshold', 30, 'celsius'),
    property('co2-density-upper-limit', 1000, 'ppm'),
    property('hcho-density', 20, 'none'),
    property('temperature', 20, 'celsius', { format: 'bool' }),
    property('temperature', 20, 'celsius', { access: ['write'] }),
  ])
    assert.equal(environmentMetric(sensor, p), null);
  assert.equal(
    environmentMetric({ ...sensor, kind: 'climate' }, property('temperature', 25, 'celsius')),
    null,
  );
});

test('stale and offline cached values stay visible with original times but never become new samples', () => {
  const old = now - ENVIRONMENT_GAP_MS - 1;
  const sensor = device(
    'sensor',
    'lumi.weather.v1',
    [property('temperature', 20, 'celsius', { status: 'stale', updatedAt: old })],
    { online: false },
  );
  const readings = environmentReadings([sensor], now);
  assert.equal(readings[0].value, 20);
  assert.equal(readings[0].at, old);
  assert.equal(readings[0].stale, true);
  assert.deepEqual(collectSamples([sensor], now), []);
});

test('invalid, future, untimed and unavailable values are never shown as readings', () => {
  const p = property('temperature', 25, 'celsius');
  const sensor = device('sensor', 'lumi.weather.v1', [
    { ...p, value: NaN },
    { ...p, value: 200 },
    { ...p, updatedAt: now + 1 },
    { ...p, updatedAt: undefined },
    { ...p, status: 'unavailable' },
  ]);
  assert.deepEqual(environmentReadings([sensor], now), []);
});

test('latest actual property wins without averaging duplicate properties', () => {
  const sensor = device('sensor', 'lumi.weather.v1', [
    property('temperature', 21, 'celsius', { updatedAt: now - 1000 }),
    property('temperature', 23, 'celsius', { updatedAt: now, piid: 2 }),
  ]);
  assert.equal(environmentReadings([sensor], now).length, 1);
  assert.equal(environmentReadings([sensor], now)[0].value, 23);
});

test('multi-device curves share real times and split gaps without extending into missing time', () => {
  const a = device('a', 'lumi.weather.v1', [property('temperature', 24, 'celsius')]);
  const b = device('b', 'lumi.weather.v1', [property('temperature', 25, 'celsius')]);
  const history = [
    point('a', now - 600_000, 24),
    point('a', now - 300_000, 24.5),
    point('a', now - 3_600_000, 23),
    point('b', now - 60_000, 25),
  ];
  const original = JSON.stringify(history);
  const series = environmentSeries([a, b], history, 'temperature', now - 86_400_000, now);
  assert.equal(series.length, 2);
  assert.deepEqual(
    series[0].segments.map((segment) => segment.length),
    [1, 2],
  );
  assert.equal(series[0].points.at(-1)!.at, now - 300_000);
  assert.equal(series[1].segments[0].length, 1);
  assert.equal(JSON.stringify(history), original);
});

test('curves drop conflicting, future, foreign, out-of-range and out-of-window records', () => {
  const a = device('a', 'lumi.weather.v1', [property('relative-humidity', 50, 'percentage')]);
  const history = [
    point('a', now - 100, 50, 'humidity'),
    point('a', now - 100, 51, 'humidity'),
    point('a', now + 1, 60, 'humidity'),
    point('foreign', now - 10, 50, 'humidity'),
    point('a', now - 1000, 55, 'humidity'),
    point('a', now - 10, 101, 'humidity'),
    point('a', now - 1, 0, 'humidity'),
  ];
  assert.deepEqual(
    environmentSeries([a], history, 'humidity', now - 500, now)[0].points.map((p) => p.value),
    [0],
  );
  assert.deepEqual(environmentSeries([a], history, 'temperature', now - 500, now), []);
});
