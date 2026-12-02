import assert from 'node:assert/strict';
import test from 'node:test';
import type { PropertyView } from '../shared/types';
import { powerProperty, quickPowerValue, validatedValue } from '../src/lib/device';
import { demoSnapshot } from '../shared/demo';

const power: PropertyView = {
  key: '2.1',
  siid: 2,
  piid: 1,
  name: 'on',
  description: '开关',
  format: 'bool',
  access: ['read', 'write'],
  value: true,
  status: 'ok',
};

test('quick power selects the main switch rather than a meter or indicator light', () => {
  const device = demoSnapshot().devices[0];
  device.properties = [
    { ...power, key: '5.1', siid: 5, name: 'power', format: 'float', value: 115, unit: 'watt' },
    { ...power, key: '4.1', siid: 4, service: 'indicator-light' },
    power,
  ];
  assert.equal(powerProperty(device), power);
  device.properties.pop();
  assert.equal(powerProperty(device), undefined);
  assert.throws(() => validatedValue(power, 'invalid'), /有效的开关/);
});

test('Unknown, unavailable and cached power values never produce a quick write', () => {
  for (const property of [
    { ...power, value: undefined },
    { ...power, status: 'unavailable' as const },
    { ...power, status: 'stale' as const },
    { ...power, value: 2 },
    { ...power, access: ['read'] },
  ])
    assert.equal(quickPowerValue(property), undefined);
});

test('A bool power capability always produces a boolean, including numeric cloud reads', () => {
  assert.equal(quickPowerValue(power), false);
  assert.equal(quickPowerValue({ ...power, value: 1 }), false);
  assert.equal(quickPowerValue({ ...power, value: 0 }), true);
});

test('Numeric quick power remains numeric and respects the capability domain', () => {
  assert.equal(quickPowerValue({ ...power, format: 'uint8', value: 1, range: [0, 1, 1] }), 0);
  assert.equal(quickPowerValue({ ...power, format: 'uint8', value: 0, range: [0, 1, 1] }), 1);
  assert.equal(
    quickPowerValue({ ...power, format: 'uint8', value: 1, range: [1, 8, 1] }),
    undefined,
  );
  assert.equal(
    quickPowerValue({
      ...power,
      format: 'uint8',
      value: 1,
      values: [
        { value: 1, description: '开启' },
        { value: 2, description: '关闭' },
      ],
    }),
    2,
  );
});
