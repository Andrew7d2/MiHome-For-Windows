import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceListEntry, projectDeviceState } from '../electron/device-state';
import { collectSamples } from '../shared/analytics';
import type { Device } from '../shared/types';
import type { CloudDevice, DeviceSpec } from '../electron/protocol';

const now = 1_800_000_000_000;
const spec: DeviceSpec = {
  model: 'lumi.weather.v1',
  specType: 'fixture-environment',
  description: '温湿度',
  actions: [],
  properties: [
    {
      key: '2.1',
      siid: 2,
      piid: 1,
      name: 'temperature',
      description: '温度',
      service: 'environment',
      serviceDescription: '环境',
      format: 'float',
      unit: 'celsius',
      access: ['read'],
      range: [-40, 100, 0.1],
    },
  ],
};
function previous(): Device {
  return {
    did: 'sensor',
    name: '温湿度计',
    model: spec.model,
    online: true,
    roomName: '卧室',
    kind: 'sensor',
    actions: [],
    properties: [{ ...spec.properties[0], value: 25.1, updatedAt: now - 1000, status: 'ok' }],
    specLoaded: true,
  };
}

test('catalogue refresh retains validated artwork and the prior specification issue', () => {
  const cached = previous();
  cached.icon = 'https://cdn.mi-img.com/device/example.png';
  cached.specIssue = 'unsupported';
  const raw: CloudDevice = {
    did: cached.did,
    name: cached.name,
    model: cached.model,
    online: true,
    roomName: '卧室',
    homeId: 'fixture-home',
    shared: false,
  };
  assert.equal(deviceListEntry(raw, cached).icon, cached.icon);
  assert.equal(deviceListEntry(raw, cached).specIssue, 'unsupported');
  assert.equal(
    deviceListEntry({ ...raw, icon: 'http://cdn.mi.com/device/new.png' }, cached).icon,
    'https://cdn.mi.com/device/new.png',
  );
  assert.equal(
    deviceListEntry({ ...raw, icon: 'https://untrusted.invalid/icon.png' }, cached).icon,
    cached.icon,
  );
  assert.equal(
    deviceListEntry({ ...raw, icon: 'https://untrusted.invalid/icon.png' }).icon,
    undefined,
  );
});

test('offline skipped reads retain only matching actual cached values and their original timestamps as stale', () => {
  const raw: CloudDevice = {
    did: 'sensor',
    name: '温湿度计',
    model: spec.model,
    online: false,
    homeId: 'fixture-home',
    roomName: '卧室',
    shared: false,
  };
  const catalogue = deviceListEntry(raw, previous());
  const projected = projectDeviceState(catalogue, spec, { status: 'skipped' }, now);
  assert.equal(projected.properties[0].value, 25.1);
  assert.equal(projected.properties[0].updatedAt, now - 1000);
  assert.equal(projected.properties[0].status, 'stale');
  assert.equal(projected.online, false);
  assert.deepEqual(collectSamples([projected], now), []);
});

test('skipped reads never invent zero, a successful read status or a new timestamp', () => {
  const device = previous();
  device.properties = [];
  const result = projectDeviceState(device, spec, { status: 'skipped' }, now).properties[0];
  assert.equal(result.status, 'unavailable');
  assert.equal(result.value, undefined);
  assert.equal(result.updatedAt, undefined);
  const untimed = previous();
  untimed.properties[0].updatedAt = undefined;
  const cached = projectDeviceState(untimed, spec, { status: 'skipped' }, now).properties[0];
  assert.equal(cached.value, 25.1);
  assert.equal(cached.status, 'stale');
  assert.equal(cached.updatedAt, undefined);
});

test('changed names, units, invalid values and future timestamps cannot be relabeled as cached measurements', () => {
  for (const change of [
    { name: 'target-temperature' },
    { unit: 'fahrenheit' },
    { value: 200 },
    { updatedAt: now + 1 },
    { status: 'unavailable' as const },
    { format: 'uint16' },
    { piid: 2 },
  ]) {
    const device = previous();
    Object.assign(device.properties[0], change);
    const result = projectDeviceState(device, spec, { status: 'skipped' }, now).properties[0];
    assert.equal(result.status, 'unavailable');
    assert.equal(result.value, undefined);
  }
});

test('received missing values and failed reads preserve the same validated stale cache', () => {
  for (const read of [
    { status: 'failed' as const },
    { status: 'received' as const, results: [] },
  ]) {
    const result = projectDeviceState(previous(), spec, read, now).properties[0];
    assert.equal(result.value, 25.1);
    assert.equal(result.updatedAt, now - 1000);
    assert.equal(result.status, 'stale');
  }
});

test('successful washer state reads observe unchanged working state while remaining-time retains its actual sample time', () => {
  const device = previous();
  device.kind = 'washer';
  device.model = 'mibx2.washer.t19';
  const old = now - 30 * 60_000;
  const washerSpec: DeviceSpec = {
    ...spec,
    model: device.model,
    properties: ['status', 'run-status', 'left-time'].map((name, index) => ({
      ...spec.properties[0],
      key: `2.${index + 1}`,
      piid: index + 1,
      name,
      format: 'uint16',
      unit: name === 'left-time' ? 'minutes' : undefined,
      range: [0, 1440, 1],
    })),
  };
  const result = projectDeviceState(
    device,
    washerSpec,
    {
      status: 'received',
      results: washerSpec.properties.map((p, index) => ({
        did: device.did,
        siid: 2,
        piid: p.piid,
        code: 0,
        value: [3, 6, 92][index],
        updatedAt: old,
      })),
    },
    now,
  );
  assert.deepEqual(
    result.properties.map((p) => [p.status, p.updatedAt]),
    [
      ['ok', now],
      ['ok', now],
      ['stale', old],
    ],
  );
  const failed = projectDeviceState(result, washerSpec, { status: 'failed' }, now + 60_000);
  assert.ok(failed.properties.every((p) => p.status === 'stale'));
  assert.deepEqual(
    failed.properties.map((p) => p.updatedAt),
    [now, now, old],
  );
});
