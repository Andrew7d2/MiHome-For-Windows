import assert from 'node:assert/strict';
import test from 'node:test';
import { headerReading, isRunning, reorderSubset, runningGroup } from '../shared/dashboard';
import { disconnectedSnapshot } from '../shared/demo';
import { orderScope } from '../shared/device-ui';
import type { Device, PropertyView, Snapshot } from '../shared/types';

function property(name: string, value: unknown, extra: Partial<PropertyView> = {}): PropertyView {
  return {
    key: '2.1',
    siid: 2,
    piid: 1,
    name,
    description: name,
    access: ['read'],
    format: 'bool',
    status: 'ok',
    updatedAt: Date.now(),
    value,
    ...extra,
  };
}
function device(did: string, properties: PropertyView[], extra: Partial<Device> = {}): Device {
  return {
    did,
    name: did,
    kind: 'light',
    roomName: '卧室',
    model: 'fixture.light',
    online: true,
    properties,
    actions: [],
    ...extra,
  };
}
function sensor(did: string, temperature: number, humidity: number): Device {
  return device(
    did,
    [
      property('temperature', temperature, { format: 'float', unit: 'celsius' }),
      property('relative-humidity', humidity, {
        key: '2.2',
        piid: 2,
        format: 'float',
        unit: 'percentage',
      }),
    ],
    { kind: 'sensor', model: 'lumi.sensor_ht.agl01' },
  );
}
function snapshot(): Snapshot {
  return {
    ...disconnectedSnapshot(),
    mode: 'live',
    account: { id: 'account-a', name: '昵称' },
    homeId: 'home-a',
    devices: [sensor('a', 23, 41), sensor('b', 26, 62)],
  };
}

test('header temperature and humidity independently select exact property identities', () => {
  const state = snapshot();
  state.settings = {
    ...state.settings,
    environmentSources: {
      [orderScope(state)]: {
        temperature: JSON.stringify(['b', '2.1']),
        humidity: JSON.stringify(['a', '2.2']),
      },
    },
  };
  assert.equal(headerReading(state, 'temperature')?.value, 26);
  assert.equal(headerReading(state, 'humidity')?.value, 41);
  state.devices[1].properties[0].status = 'unavailable';
  assert.equal(
    headerReading(state, 'temperature'),
    undefined,
    'A missing selected source must not silently switch devices',
  );
});

test('header source preferences are isolated by account and household', () => {
  const state = snapshot();
  state.settings = {
    ...state.settings,
    environmentSources: {
      [orderScope(state)]: { temperature: JSON.stringify(['b', '2.1']), humidity: '' },
    },
  };
  assert.equal(headerReading(state, 'temperature')?.value, 26);
  state.homeId = 'home-b';
  assert.equal(headerReading(state, 'temperature')?.value, 23);
  state.homeId = 'home-a';
  state.account = { id: 'account-b', name: '另一个账号' };
  assert.equal(headerReading(state, 'temperature')?.value, 23);
});

test('automatic header source favors a fresh dedicated thermometer, preserving explicit cached source metadata', () => {
  const state = snapshot();
  state.devices[0].online = false;
  assert.equal(headerReading(state, 'temperature')?.device.did, 'b');
  state.settings = {
    ...state.settings,
    environmentSources: {
      [orderScope(state)]: { temperature: JSON.stringify(['a', '2.1']), humidity: '' },
    },
  };
  assert.equal(headerReading(state, 'temperature')?.value, 23);
  assert.equal(headerReading(state, 'temperature')?.stale, true);
  state.devices[0].properties[0].value = NaN;
  assert.equal(headerReading(state, 'temperature'), undefined);
});

test('running device status excludes offline, stale and unknown states', () => {
  assert.equal(isRunning(device('on', [property('on', true)])), true);
  for (const kind of ['washer', 'vacuum', 'curtain', 'speaker'] as const)
    assert.equal(
      isRunning(device('standby', [property('on', true)], { kind })),
      false,
      'Power alone is not an active cycle or playback',
    );
  for (const d of [
    device('off', [property('on', false)]),
    device('unknown', [property('on', undefined, { status: 'unavailable' })]),
    device('cached', [property('on', true, { status: 'stale' })]),
    device('offline', [property('on', true)], { online: false }),
    device('unknown-number', [property('status', 1, { format: 'uint8' })]),
    device('mode', [
      property('mode', 1, { format: 'uint8', values: [{ value: 1, description: '自动' }] }),
    ]),
  ])
    assert.equal(isRunning(d), false, d.did);
});

test('running state recognizes exact binary numeric metadata and operation status enums', () => {
  assert.equal(
    isRunning(device('binary', [property('switch', 1, { format: 'uint8', range: [0, 1, 1] })])),
    true,
  );
  assert.equal(
    isRunning(
      device('unknown-range', [property('switch', 1, { format: 'uint8', range: [0, 100, 1] })]),
    ),
    false,
  );
  const curtain = device(
    'curtain',
    [
      property('motor-status', 2, {
        format: 'uint8',
        values: [
          { value: 0, description: '停止' },
          { value: 2, description: '打开中' },
        ],
      }),
    ],
    { kind: 'curtain' },
  );
  assert.equal(isRunning(curtain), true);
  curtain.properties[0].value = 0;
  assert.equal(isRunning(curtain), false);
});

test('running groups return active category devices and online group includes idle online devices', () => {
  const active = device('active', [property('on', true)]),
    idle = device('idle', [property('on', false)]);
  const offline = device('offline', [property('on', true)], { online: false });
  const climate = device('climate', [property('on', true)], { kind: 'climate' });
  assert.deepEqual(
    runningGroup([active, idle, offline, climate], 'light').map((d) => d.did),
    ['active'],
  );
  assert.deepEqual(
    runningGroup([active, idle, offline, climate], 'online').map((d) => d.did),
    ['active', 'idle', 'climate'],
  );
});

test('room reordering preserves the other rooms slots without mutating source arrays', () => {
  const all = ['room-a-first', 'room-b-first', 'room-a-second', 'room-c-first', 'room-a-third'];
  const original = [...all];
  assert.deepEqual(reorderSubset(all, ['room-a-third', 'room-a-first', 'room-a-second']), [
    'room-a-third',
    'room-b-first',
    'room-a-first',
    'room-c-first',
    'room-a-second',
  ]);
  assert.deepEqual(all, original);
  assert.deepEqual(reorderSubset(all, ['missing']), original);
  assert.deepEqual(reorderSubset(all, ['room-a-first', 'room-a-first']), original);
});
