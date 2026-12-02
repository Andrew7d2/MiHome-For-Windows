import test from 'node:test';
import assert from 'node:assert/strict';
import { miotChoiceLabel, miotLabel } from '../shared/miot-labels';
import { projectDeviceState } from '../electron/device-state';
import type { Device } from '../shared/types';
import type { DeviceSpec } from '../electron/protocol';
import { washerRuntime } from '../shared/washer-state';
import { speakerPlaying } from '../shared/speaker';
import { cameraPropertyView } from '../shared/camera';
import { normalizeSpec } from '../electron/protocol/spec';
import { choiceLabel } from '../shared/property-labels';

const now = 1_800_000_000_000;

test('official Chinese descriptions retain their wording, qualifiers, punctuation and units', () => {
  assert.equal(miotLabel('property', 'temperature', '室内回风温度（℃）'), '室内回风温度（℃）');
  assert.equal(miotLabel('property', 'on', '灯带分区 2 开关'), '灯带分区 2 开关');
  assert.equal(miotLabel('action', 'pause', '暂停洗涤 / Pause'), '暂停洗涤 / Pause');
  assert.equal(miotLabel('service', 'light', '阅读灯'), '阅读灯');
  assert.equal(miotChoiceLabel('mode', '自动（节能优先）'), '自动（节能优先）');
});

test('common public names have fallback labels while unknown device wording remains intact', () => {
  for (const [name, expected] of [
    ['target-humidity', '设定湿度'],
    ['horizontal-swing', '左右摆风'],
    ['battery-voltage', '电池电压'],
    ['electric-current', '电流'],
    ['time-watermark', '时间水印'],
    ['remaining-work-time', '剩余工作时长'],
    ['child-lock', '童锁'],
  ])
    assert.equal(miotLabel('property', name, `Device ${name}`), expected);
  assert.equal(miotLabel('action', 'next-track', 'Next Track'), '下一首');
  assert.equal(miotLabel('action', 'stop-wash', 'Stop Wash'), '停止洗涤');
  assert.equal(miotLabel('service', 'camera-control', 'Camera Control'), '摄像控制');
  assert.equal(miotLabel('property', 'vendor-extra', 'Vendor Extra v2'), 'Vendor Extra v2');
  assert.equal(miotChoiceLabel('vendor-extra', 'D1400'), 'D1400');
  assert.equal(miotChoiceLabel('status', '3'), '3');
});

test('enum fallback is context-aware and never rewrites unknown program or model names', () => {
  assert.equal(miotChoiceLabel('mode', 'Cool', 'air-conditioner'), '制冷');
  assert.equal(miotChoiceLabel('fan-level', 'High'), '高风');
  assert.equal(miotChoiceLabel('detection-sensitivity', 'High'), '高');
  assert.equal(miotChoiceLabel('recording-mode', 'Motion Record'), '录制移动画面');
  assert.equal(miotChoiceLabel('playing-state', 'Playing'), '播放中');
  assert.equal(miotChoiceLabel('status', 'Washing', 'washer'), '洗涤中');
  assert.equal(miotChoiceLabel('mode', 'Dry', 'washer'), 'Dry');
  assert.equal(miotChoiceLabel('mode', 'Cooling', 'dryer'), 'Cooling');
  assert.equal(miotChoiceLabel('mode', 'Custom Pro 3'), 'Custom Pro 3');
  assert.equal(miotChoiceLabel('profile-name', 'High'), 'High');
});

test('spec normalization prefers Chinese descriptions before an English comment at every metadata level', () => {
  const urn = (kind: string, name: string) => `urn:miot-spec-v2:${kind}:${name}:fixture`;
  const raw = {
    description: '设备官方中文名称',
    comment: 'Device comment',
    services: [
      {
        iid: 2,
        type: urn('service', 'light'),
        description: '分区阅读灯',
        comment: 'Light',
        properties: [
          {
            iid: 1,
            type: urn('property', 'mode'),
            description: '场景模式（客厅）',
            comment: 'Mode',
            format: 'uint8',
            access: ['read', 'write'],
            'value-list': [
              { value: 1, description: '低亮夜灯', comment: 'Low' },
              { value: 2, description: 'Auto', comment: '自动（环境感应）' },
            ],
          },
        ],
        actions: [
          {
            iid: 1,
            type: urn('action', 'pause'),
            description: '暂停当前任务',
            comment: 'Pause',
            in: [],
            out: [],
          },
        ],
      },
    ],
  };
  const result = normalizeSpec(raw, 'fixture.device.v1', 'fixture');
  assert.equal(result.description, '设备官方中文名称');
  assert.equal(result.properties[0].serviceDescription, '分区阅读灯');
  assert.equal(result.properties[0].description, '场景模式（客厅）');
  assert.equal(result.actions[0].description, '暂停当前任务');
  assert.deepEqual(result.properties[0].values, [
    { value: 1, description: '低亮夜灯' },
    { value: 2, description: '自动（环境感应）' },
  ]);
  const english = normalizeSpec(
    { comment: 'English comment', description: 'English description', services: [] },
    'fixture.model',
    'fixture',
  );
  assert.equal(english.description, 'English comment');
});

test('rendered choices preserve device Chinese and use the same service-aware fallback as projection', () => {
  const { spec } = fixture('washer', 'mode', 'Mode');
  const property = { ...spec.properties[0], status: 'ok' as const };
  assert.equal(choiceLabel(property, 'Dry'), 'Dry');
  assert.equal(choiceLabel(property, '烘干（低温）'), '烘干（低温）');
  assert.equal(choiceLabel({ ...property, service: 'air-conditioner' }, 'Dry'), '除湿');
  assert.equal(choiceLabel({ ...property, service: 'air-conditioner' }, 'High'), '高风');
});

function fixture(
  service: string,
  name: string,
  description: string,
): { device: Device; spec: DeviceSpec } {
  const spec: DeviceSpec = {
    model: 'fixture.device.v1',
    specType: 'fixture-spec',
    description: 'Fixture',
    properties: [
      {
        key: '2.1',
        siid: 2,
        piid: 1,
        name,
        description,
        service,
        serviceDescription: service,
        format: 'uint8',
        access: ['read', 'write'],
        values: [
          { value: 4, description: 'Washing' },
          { value: 8, description: '已完成（请取衣）' },
        ],
      },
    ],
    actions: [
      {
        siid: 2,
        aiid: 1,
        name: 'pause',
        description: '暂停当前程序',
        service,
        serviceDescription: service,
        in: [],
        out: [],
      },
    ],
  };
  const device: Device = {
    did: 'fixture',
    model: spec.model,
    name: '设备',
    online: true,
    roomName: '卧室',
    kind: 'washer',
    properties: [],
    actions: [],
  };
  return { device, spec };
}

test('device projection localizes presentation only and leaves the source spec unchanged', () => {
  const { device, spec } = fixture('washer', 'status', '设备运行状态');
  const original = structuredClone(spec);
  const result = projectDeviceState(
    device,
    spec,
    { status: 'received', results: [{ did: device.did, siid: 2, piid: 1, code: 0, value: 4 }] },
    now,
  );
  const property = result.properties[0];
  assert.equal(property.description, '设备运行状态');
  assert.equal(property.serviceDescription, '洗衣机');
  assert.deepEqual(property.values, [
    { value: 4, description: '洗涤中' },
    { value: 8, description: '已完成（请取衣）' },
  ]);
  assert.equal(result.actions[0].description, '暂停当前程序');
  assert.equal(result.actions[0].serviceDescription, '洗衣机');
  assert.equal(property.value, 4);
  assert.equal(property.key, '2.1');
  assert.equal(property.name, 'status');
  assert.deepEqual(property.access, ['read', 'write']);
  assert.deepEqual(spec, original);
  assert.equal(washerRuntime({ ...result, kind: 'washer' }, now).running, true);
  result.properties[0].value = 8;
  assert.equal(washerRuntime({ ...result, kind: 'washer' }, now).running, false);
});

test('English metadata projections translate actions and keep speaker and camera enum semantics', () => {
  const { device, spec } = fixture('play-control', 'playing-state', 'Playing State');
  spec.properties[0].values = [
    { value: 9, description: 'Playing' },
    { value: 3, description: 'Paused' },
  ];
  spec.actions[0].description = 'Pause';
  const result = projectDeviceState(
    device,
    spec,
    { status: 'received', results: [{ did: device.did, siid: 2, piid: 1, code: 0, value: 9 }] },
    now,
  );
  assert.equal(result.actions[0].description, '暂停');
  assert.equal(result.properties[0].description, '播放状态');
  assert.equal(speakerPlaying({ ...result, kind: 'speaker' }), true);
  result.properties[0].value = 3;
  assert.equal(speakerPlaying({ ...result, kind: 'speaker' }), false);
  const camera = { ...result, kind: 'camera' as const, model: 'fixture.camera.v1' };
  const property = {
    ...result.properties[0],
    name: 'recording-mode',
    service: 'camera-control',
    values: [
      { value: 0, description: miotChoiceLabel('recording-mode', 'No Record') },
      { value: 7, description: miotChoiceLabel('recording-mode', 'Motion Record') },
    ],
  };
  assert.deepEqual(cameraPropertyView(camera, property).values, [
    { value: 0, description: '不录制' },
    { value: 7, description: '录制移动画面' },
  ]);
});
