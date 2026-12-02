import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDevice } from '../shared/analytics';
import {
  brightnessPercent,
  isBattery,
  isConsumable,
  moveBefore,
  ordered,
  orderScope,
  switchValues,
} from '../shared/device-ui';
import { demoSnapshot, defaultSettings } from '../shared/demo';
import { validateSettings } from '../electron/validation';
import { formatValue, validatedValue } from '../src/lib/device';
import type { PropertyView } from '../shared/types';

const prop = (name: string, description = name): PropertyView => ({
  key: '2.1',
  siid: 2,
  piid: 1,
  name,
  description,
  format: 'uint8',
  access: ['read'],
  status: 'ok',
  value: 38,
});
test('Maintenance keeps lifespan readings while excluding purifier identifiers and dates', () => {
  for (const name of [
    'filter-life-level',
    'filter-left-time',
    'filter-used-time',
    'brush-life-level',
    'side-brush-left-time',
    'mop-life-level',
  ])
    assert.ok(isConsumable(prop(name)));
  for (const [name, description] of [
    ['filter-tag-sn', '滤芯标签SN'],
    ['filter-factory-id', '滤芯工厂编码'],
    ['filter-type', '滤芯类型码'],
    ['filter-production-time', '滤芯生产时间'],
    ['filter-reset', '重置滤芯'],
  ])
    assert.equal(isConsumable(prop(name, description)), false);
});
test('Battery percentage belongs to maintenance, never the electricity list', () => {
  assert.ok(isBattery(prop('battery-level', '电池电量')));
  assert.ok(isBattery(prop('low-battery', '低电量提醒')));
  assert.equal(isConsumable(prop('battery-level')), false);
});
test('Wireless and wall switches have their own category without changing light classification', () => {
  for (const model of [
    'lumi.sensor_switch.aq2',
    'lumi.remote.b1acn01',
    'linp.switch.btsw2',
    'lumi.switch.n3acn3',
  ])
    assert.equal(classifyDevice(model), 'switch');
  assert.equal(classifyDevice('yeelink.light.mbulb3', ['light', 'smart-switch']), 'light');
  assert.equal(
    classifyDevice('xiaomi.sensor_occupy.03', ['indicator-light', 'night-light', 'battery']),
    'sensor',
  );
  assert.equal(classifyDevice('lemesh.remote.ts00', ['indicator-light', 'battery']), 'switch');
  assert.equal(classifyDevice('xiaomi.diffuser.xw002', ['indicator-light', 'battery']), 'other');
});
test('A 16-bit brightness is shown as a percentage while preserving device write units', () => {
  const p = {
    ...prop('brightness', '亮度'),
    format: 'uint16',
    access: ['read', 'write'],
    unit: 'percentage',
    range: [1, 65535, 1],
    value: 65535,
  };
  assert.equal(formatValue(p), '100 %');
  assert.equal(brightnessPercent(p, 1), 0);
  assert.equal(brightnessPercent(p, 32768), 50);
  assert.equal(validatedValue(p, '32768'), 32768);
  assert.equal(brightnessPercent({ ...p, range: [1, 100, 1] }, 1), 1);
});
test('Switches retain bool or explicitly declared enum values', () => {
  assert.deepEqual(switchValues({ ...prop('on'), format: 'bool' }), [false, true]);
  assert.deepEqual(
    switchValues({
      ...prop('on'),
      values: [
        { value: 2, description: '关闭' },
        { value: 1, description: '开启' },
      ],
    }),
    [2, 1],
  );
  assert.equal(
    switchValues({
      ...prop('mode'),
      values: [
        { value: 0, description: '自动' },
        { value: 1, description: '手动' },
      ],
    }),
    undefined,
  );
});
test('Saved order preserves new devices and isolates homes, accounts, and demo mode', () => {
  const items = [{ id: 'a' }, { id: 'new' }, { id: 'b' }];
  assert.deepEqual(
    ordered(items, ['gone', 'b', 'a'], (item) => item.id).map((item) => item.id),
    ['b', 'a', 'new'],
  );
  assert.deepEqual(moveBefore(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  assert.deepEqual(moveBefore(['a', 'b'], 'external', 'a'), ['a', 'b']);
  const s = demoSnapshot();
  assert.notEqual(orderScope(s), orderScope({ ...s, homeId: 'other' }));
  assert.notEqual(
    orderScope(s),
    orderScope({ ...s, mode: 'live', account: { id: 'account', name: '' } }),
  );
  assert.notEqual(orderScope(s, 'device-a'), orderScope(s, 'device-b'));
});
test('Order backup validates all ids and rejects invalid or excessive data', () => {
  const scope = orderScope(demoSnapshot());
  const data = validateSettings({
    ...defaultSettings,
    deviceOrders: { [scope]: ['a', 'b', 'a'] },
    controlOrders: { [scope]: ['2.1'] },
  });
  assert.deepEqual(data.deviceOrders[scope], ['a', 'b']);
  assert.throws(() => validateSettings({ ...data, deviceOrders: { scope: [42] } }));
  assert.throws(() =>
    validateSettings({ ...data, controlOrders: { scope: Array(2001).fill('a') } }),
  );
  assert.throws(() =>
    validateSettings({ ...data, controlOrders: JSON.parse('{"__proto__":["a"]}') }),
  );
});

test('version suffixes never classify climate devices as vacuums and functional services classify opaque models', () => {
  for (const model of ['lumi.acpartner.v1', 'lumi.acpartner.v2', 'zhimi.fan.v1', 'zhimi.fan.v2'])
    assert.equal(classifyDevice(model), 'climate');
  assert.equal(classifyDevice('unknown.device.v1'), 'other');
  assert.equal(classifyDevice('unknown.device.v2', ['robot-cleaner', 'battery']), 'vacuum');
  assert.equal(
    classifyDevice('unknown.device.v2', ['air-conditioner', 'indicator-light']),
    'climate',
  );
  assert.equal(classifyDevice('unknown.device.v2', ['curtain']), 'curtain');
  assert.equal(classifyDevice('unknown.device.v2', ['outlet']), 'plug');
});
