import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveSavedCameraPosition,
  restoreSavedCameraPosition,
} from '../electron/camera-position';
import type {
  DeviceSpec,
  MijiaClient,
  PropertyQuery,
  PropertyResult,
  PropertyValue,
} from '../electron/protocol';

test('saved camera default uses its actual saved id, never calibration or a hardcoded zero', () => {
  assert.equal(
    resolveSavedCameraPosition(
      JSON.stringify([
        { idx: 4, name: '门口', pos: '[10,20]' },
        { idx: 7, name: '默认位置', pos: '[83,66]' },
      ]),
    ),
    7,
  );
  assert.equal(
    resolveSavedCameraPosition(JSON.stringify([{ idx: 12, name: '客厅', pos: '[23,34]' }])),
    12,
  );
  assert.equal(
    resolveSavedCameraPosition(JSON.stringify([{ idx: 2 }, { idx: 9, isDefault: true }])),
    9,
  );
});

test('missing, ambiguous and malformed camera positions are refused instead of moving arbitrarily', () => {
  for (const input of [
    '',
    'not-json',
    '[]',
    '{}',
    '[1]',
    JSON.stringify([{ idx: 1 }, { idx: 2 }]),
    JSON.stringify([{ idx: 3, name: '默认位置' }, { idx: 3 }]),
    JSON.stringify([
      { idx: 1, isDefault: true },
      { idx: 2, isDefault: true },
    ]),
    JSON.stringify([{ idx: '7' }]),
    JSON.stringify([{ idx: 65 }]),
    JSON.stringify([{ idx: -1 }]),
    JSON.stringify([{ idx: 1.2 }]),
    ' '.repeat(65537),
  ])
    assert.throws(() => resolveSavedCameraPosition(input));
});

function fixture() {
  const power = {
    key: '2.1',
    siid: 2,
    piid: 1,
    name: 'on',
    description: '电源',
    service: 'camera-control',
    serviceDescription: '摄像机控制',
    format: 'bool',
    access: ['read', 'write'],
  };
  const saved = {
    key: '9.1',
    siid: 9,
    piid: 1,
    name: 'fav-area',
    description: '保存位置',
    service: 'camera-fav-area',
    serviceDescription: '常看位置',
    format: 'string',
    access: ['read'],
  };
  const active = {
    key: '9.2',
    siid: 9,
    piid: 2,
    name: 'active-fav-area',
    description: '激活保存位置',
    service: 'camera-fav-area',
    serviceDescription: '常看位置',
    format: 'uint8',
    access: ['write'],
    range: [0, 64, 1],
  };
  const spec: DeviceSpec = {
    model: 'isa.camera.cw501d',
    description: '摄像头',
    specType: 'fixture',
    properties: [power, saved, active],
    actions: [],
  };
  const writes: unknown[][] = [];
  let preset: PropertyValue = JSON.stringify([{ idx: 11, name: '默认位置' }]),
    valid = true,
    online = true,
    model = spec.model;
  let afterRead: () => void = () => {};
  const client = {
    listHomes: async () => [{ id: 'home-2' }],
    listDevices: async () => [
      {
        did: 'camera-1',
        homeId: 'home-2',
        model,
        online,
        name: '摄像头',
        shared: false,
        roomName: '客厅',
      },
    ],
    getSpec: async () => structuredClone(spec),
    readProperties: async (queries: PropertyQuery[]): Promise<PropertyResult[]> => {
      afterRead();
      return queries.map((q) => ({ ...q, code: 0, value: q.siid === 9 ? preset : true }));
    },
    writeScheduledProperty: async (...args: unknown[]) => {
      const boundary = args[3] as { beforeWrite: () => void };
      boundary.beforeWrite();
      writes.push(args.slice(0, 3));
      return { code: 0 };
    },
  } as unknown as MijiaClient;
  const controller = new AbortController();
  const run = () =>
    restoreSavedCameraPosition(client, 'camera-1', 'home-2', {
      signal: controller.signal,
      assertCurrent: () => {
        if (!valid || controller.signal.aborted) throw Error('观看已取消。');
      },
    });
  return {
    run,
    writes,
    controller,
    spec,
    client,
    invalid: () => {
      valid = false;
    },
    preset: (value: PropertyValue) => {
      preset = value;
    },
    afterRead: (fn: () => void) => {
      afterRead = fn;
    },
    offline: () => {
      online = false;
    },
    model: (value: string) => {
      model = value;
    },
  };
}

test('saved camera return reads an authorized camera and sends only the resolved activation property once', async () => {
  const f = fixture();
  await f.run();
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].slice(0, 2), [{ did: 'camera-1', siid: 9, piid: 2 }, 11]);
});

test('saved camera return rejects missing presets, changed scope, unsupported properties and offline cameras without a write', async () => {
  for (const kind of ['presets', 'scope', 'abort', 'unsupported', 'offline', 'model'] as const) {
    const f = fixture();
    if (kind === 'presets') f.preset('[]');
    if (kind === 'scope') f.afterRead(f.invalid);
    if (kind === 'abort') f.afterRead(() => f.controller.abort());
    if (kind === 'unsupported')
      f.spec.properties = f.spec.properties.filter((p) => p.name !== 'active-fav-area');
    if (kind === 'offline') f.offline();
    if (kind === 'model') f.model('yeelink.light.demo');
    await assert.rejects(f.run(), Error, kind);
    assert.deepEqual(f.writes, [], kind);
  }
});
