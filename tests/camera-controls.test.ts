import assert from 'node:assert/strict';
import { UserVisibleError } from '../shared/errors';
import test from 'node:test';
import {
  cameraErrorMessage,
  cameraPropertyLabel,
  cameraPropertyView,
  isCameraPrimaryControl,
  isCameraStreamAction,
} from '../shared/camera';
import type { ActionView, Device, PropertyView } from '../shared/types';

const camera: Device = {
  did: 'camera-fixture',
  name: '摄像头',
  model: 'isa.camera.cw501d',
  kind: 'camera',
  online: true,
  roomName: '客厅',
  properties: [],
  actions: [],
};
const property = (siid: number, name = 'on', extra: Partial<PropertyView> = {}): PropertyView => ({
  key: `${siid}.1`,
  siid,
  piid: 1,
  name,
  description: '开关',
  format: 'bool',
  access: ['read', 'write'],
  status: 'ok',
  value: false,
  ...extra,
});

test('camera switches have distinct service and lens labels, including older cached metadata', () => {
  for (const [siid, label] of [
    [2, '摄像开关'],
    [3, '指示灯'],
    [19, '球机镜头开关'],
    [20, '枪机镜头开关'],
    [21, '补光灯'],
  ] as const) {
    const p = property(siid);
    assert.equal(cameraPropertyLabel(camera, p), label);
    assert.equal(isCameraPrimaryControl(camera, p), true);
  }
  const unknown = { ...camera, model: 'unknown.camera.new' };
  assert.equal(
    cameraPropertyLabel(unknown, property(8, 'on', { service: 'indicator-light' })),
    '指示灯',
  );
  assert.equal(
    cameraPropertyLabel(camera, property(14, 'human-detection', { description: '人形检测' })),
    '枪机镜头 · 人形检测',
  );
});

test('camera primary controls are limited to actual writable viewing and detection properties', () => {
  for (const name of [
    'night-shot',
    'image-rollover',
    'recording-mode',
    'time-watermark',
    'human-tracking',
    'motion-tracking',
  ])
    assert.equal(isCameraPrimaryControl(camera, property(2, name)), true, name);
  assert.equal(isCameraPrimaryControl(camera, property(5, 'motion-detection')), true);
  for (const p of [
    property(2, 'ptz-camera', { access: ['read'] }),
    property(2, 'night-shot', { access: ['read'] }),
    property(2, 'hdr-mode'),
    property(10, 'cruise-position'),
    property(30, 'manual-check-results'),
  ])
    assert.equal(isCameraPrimaryControl(camera, p), false, p.name);
});

test('camera display localization preserves protocol identities, values and original property objects', () => {
  const p = property(2, 'recording-mode', {
    piid: 7,
    key: '2.7',
    format: 'uint8',
    value: 2,
    values: [
      { value: 0, description: 'No Record' },
      { value: 1, description: 'Motion Record' },
      { value: 2, description: 'All Record' },
    ],
  });
  const original = structuredClone(p);
  const view = cameraPropertyView(camera, p);
  assert.deepEqual(p, original);
  assert.deepEqual(view.values, [
    { value: 0, description: '不录制' },
    { value: 1, description: '录制移动画面' },
    { value: 2, description: '始终录制' },
  ]);
  assert.equal(view.description, '录制模式');
  for (const key of ['key', 'siid', 'piid', 'format', 'value'] as const)
    assert.equal(view[key], p[key]);
  const light = { ...camera, kind: 'light' as const };
  assert.equal(cameraPropertyView(light, p), p);
  assert.equal(isCameraPrimaryControl(light, p), false);
});

test('stream lifecycle actions are hidden while ordinary camera operations retain confirmation', () => {
  const action = (name: string): ActionView => ({
    siid: 7,
    aiid: 1,
    name,
    description: name,
    in: [],
    out: [],
  });
  for (const name of ['start-p2p-stream', 'stop-stream', 'start-hls-stream', 'stop-p2p-stream'])
    assert.equal(isCameraStreamAction(action(name)), true);
  for (const name of ['upload-video', 'ptz-calibrate', 'restart-device', 'format'])
    assert.equal(isCameraStreamAction(action(name)), false);
});

test('camera errors preserve precise Chinese user hints while rejecting diagnostics and credentials', () => {
  for (const message of [
    '摄像头正在休眠，请先在下方打开设备开关。',
    '电脑与摄像头不在同一网络，请连接同一 Wi-Fi 后重试。',
    '米家登录已失效，请重新扫码后查看摄像头。',
    '这台摄像头的连接协议暂不支持，请使用米家 App 查看。',
  ]) {
    assert.equal(cameraErrorMessage(new UserVisibleError(message)), message);
    assert.equal(
      cameraErrorMessage(
        new Error(`Error invoking remote method 'mihome:startCamera': Error: ${message}`),
        true,
      ),
      message,
    );
  }
  const fallback = cameraErrorMessage();
  for (const message of [
    'connect ECONNRESET 192.168.0.4',
    '连接失败，token=secret',
    '连接失败：https://example.test/private',
    '连接失败\n服务内部异常',
    '失败'.repeat(100),
  ])
    assert.equal(cameraErrorMessage(new Error(message)), fallback);
  assert.equal(cameraErrorMessage(new Error('内部中文错误')), fallback);
});
