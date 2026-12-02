import test from 'node:test';
import assert from 'node:assert/strict';
import { publicCameraSpec } from '../electron/camera-public-spec';
import { projectDeviceState } from '../electron/device-state';
import type { DeviceSpec, SpecProperty } from '../electron/protocol';
import type { Device } from '../shared/types';

const captured81Spec: DeviceSpec = {
  model: 'chuangmi.camera.81ac1',
  specType: 'urn:miot-spec-v2:device:camera:0000A01C:chuangmi-81ac1:4',
  description: 'Camera',
  properties: [
    {
      key: '2.7',
      siid: 2,
      piid: 7,
      name: 'recording-mode',
      description: '录制模式',
      service: 'camera-control',
      serviceDescription: '摄像机控制',
      format: 'uint8',
      access: ['read', 'write', 'notify'],
      values: [
        { value: 0, description: '不录制' },
        { value: 1, description: '录制移动画面' },
        { value: 2, description: '始终录制' },
      ],
    },
    {
      key: '10.1',
      siid: 10,
      piid: 1,
      name: 'fav-area',
      description: '常看位置配置',
      service: 'camera-fav-area',
      serviceDescription: '摄像机常看位置配置',
      format: 'string',
      access: ['read', 'write', 'notify'],
    },
    {
      key: '16.1',
      siid: 16,
      piid: 1,
      name: 'family-guard-config',
      description: '家人守护配置',
      service: 'family-guard',
      serviceDescription: '家人守护功能',
      format: 'string',
      access: ['read', 'notify', 'write'],
    },
    {
      key: '16.2',
      siid: 16,
      piid: 2,
      name: 'clock-key',
      description: '家人守护告警推送key用于服务器',
      service: 'family-guard',
      serviceDescription: '家人守护功能',
      format: 'string',
      access: [],
    },
  ],
  actions: [],
};

function property(name: string, piid: number, overrides: Partial<SpecProperty> = {}): SpecProperty {
  return {
    key: `2.${piid}`,
    siid: 2,
    piid,
    name,
    description: name,
    service: 'camera-control',
    serviceDescription: '摄像机控制',
    format: 'string',
    access: ['read', 'write'],
    ...overrides,
  };
}
function spec(properties: SpecProperty[]): DeviceSpec {
  return {
    model: 'fixture.camera.test',
    specType: 'fixture-camera-spec',
    description: '摄像头',
    properties,
    actions: [],
  };
}

test('real 81ac1 clock-key is removed while recording and guard configuration stay public', () => {
  const result = publicCameraSpec(captured81Spec);
  assert.deepEqual(
    result.properties.map((property) => property.name),
    ['recording-mode', 'fav-area', 'family-guard-config'],
  );
  assert.equal(captured81Spec.properties.length, 4, 'Filtering cannot mutate the cached full spec');
  assert.equal(result.properties[0].values?.length, 3);
  result.properties[0].values![0].description = 'changed';
  assert.equal(
    captured81Spec.properties[0].values![0].description,
    '不录制',
    'Returned public metadata is an independent copy',
  );
});

test('explicit credentials and live-stream addresses are excluded by field semantics', () => {
  const names = [
    'password',
    'device-password',
    'passphrase',
    'access-token',
    'refresh-token',
    'client-secret',
    'device-secret-key',
    'stream-auth-token',
    'private_key',
    'clientPrivateKey',
    'p2p-key',
    'stream-key',
    'stream-url',
    'p2p-url',
    'rtsp-url',
    'video-stream-address',
    'clock-key',
    'encryption-key',
  ];
  const fields = names.map((name, index) => property(name, index + 1));
  fields.push(property('url', 30, { service: 'p2p-stream' }));
  fields.push(property('key', 31, { service: 'p2p-stream' }));
  fields.push(property('extension-17', 32, { description: 'P2P 密钥' }));
  assert.deepEqual(publicCameraSpec(spec(fields)).properties, []);
});

test('ordinary configuration, public keys and descriptive URLs are not broadly filtered', () => {
  const names = [
    'on',
    'recording-mode',
    'night-shot',
    'time-watermark',
    'key-call-status',
    'fav-area',
    'cruise-position',
    'family-guard-config',
    'detection-area',
    'warning-alarm-config',
    'warning-sound-download',
    'public-key',
    'token-expiry',
    'encryption-enabled',
    'documentation-url',
    'support-url',
  ];
  const fields = names.map((name, index) => property(name, index + 1));
  fields.push(
    property('url', 40, { service: 'manufacturer-information', description: '公开产品说明 URL' }),
  );
  fields.push(property('alarm-config', 41, { description: '普通录像配置，说明文档中包含 URL' }));
  fields.push(
    property('video-codec', 42, {
      service: 'p2p-stream',
      format: 'uint8',
      values: [
        { value: 0, description: 'H264' },
        { value: 1, description: 'H265' },
      ],
    }),
  );
  assert.deepEqual(publicCameraSpec(spec(fields)).properties, fields);
});

test('actions that consume or return sensitive properties are removed within their service only', () => {
  const full = structuredClone(captured81Spec);
  full.actions = [
    {
      siid: 16,
      aiid: 1,
      name: 'send-guard-credentials',
      description: '内部凭据',
      service: 'family-guard',
      serviceDescription: '家人守护',
      in: [2],
      out: [],
    },
    {
      siid: 16,
      aiid: 2,
      name: 'get-guard-credentials',
      description: '内部凭据',
      service: 'family-guard',
      serviceDescription: '家人守护',
      in: [],
      out: [2],
    },
    {
      siid: 10,
      aiid: 1,
      name: 'select-area',
      description: '选择位置',
      service: 'camera-fav-area',
      serviceDescription: '常看位置',
      in: [2],
      out: [],
    },
    {
      siid: 16,
      aiid: 3,
      name: 'set-guard-config',
      description: '守护配置',
      service: 'family-guard',
      serviceDescription: '家人守护',
      in: [1],
      out: [],
    },
  ];
  assert.deepEqual(
    publicCameraSpec(full).actions.map((action) => [action.siid, action.aiid]),
    [
      [10, 1],
      [16, 3],
    ],
  );
  assert.equal(full.actions.length, 4);
});

test('simulated sensitive values cannot be queried or projected into renderer state', () => {
  const secret = 'fixture-private-server-key-must-stay-main';
  const clock = {
    ...captured81Spec.properties.find((property) => property.name === 'clock-key')!,
    access: ['read', 'notify'],
    value: secret,
  };
  const power = property('on', 1, { format: 'bool' });
  const full = spec([power, clock]);
  const clean = publicCameraSpec(full);
  const queries = clean.properties
    .filter((property) => property.access.includes('read'))
    .map(({ siid, piid }) => ({ did: 'fixture-camera', siid, piid }));
  assert.deepEqual(queries, [{ did: 'fixture-camera', siid: 2, piid: 1 }]);
  const previous: Device = {
    did: 'fixture-camera',
    name: '摄像头',
    model: full.model,
    kind: 'camera',
    online: true,
    roomName: '客厅',
    properties: [],
    actions: [],
  };
  const projected = projectDeviceState(
    previous,
    clean,
    {
      status: 'received',
      results: [
        { did: previous.did, siid: 2, piid: 1, code: 0, value: true },
        { did: previous.did, siid: 16, piid: 2, code: 0, value: secret },
      ],
    },
    Date.now(),
  );
  assert.equal(projected.properties.length, 1);
  assert.equal(projected.properties[0].value, true);
  assert.ok(!JSON.stringify(clean).includes(secret));
  assert.ok(!JSON.stringify(projected).includes(secret));
  assert.ok(!JSON.stringify(projected).includes('clock-key'));
});
