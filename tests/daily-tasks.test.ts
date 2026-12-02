import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDailyTasks, scheduledPowerProperties } from '../shared/daily-tasks';
import type { Device } from '../shared/types';

export const task = {
  id: 'task-a',
  accountId: 'account-a',
  homeId: 'home-a',
  did: 'device-a',
  model: 'fixture.light.v1',
  siid: 2,
  piid: 1,
  time: '10:00',
  action: 'on' as const,
  enabled: true,
  createdAt: new Date(2026, 9, 27, 8).getTime(),
  deviceName: '客厅灯',
};
test('daily tasks validate bounded scoped identities and exact local minute syntax', () => {
  assert.deepEqual(validateDailyTasks(undefined), []);
  assert.deepEqual(validateDailyTasks([task]), [task]);
  for (const patch of [
    { time: '1:00' },
    { time: '24:00' },
    { action: 'unlock' },
    { enabled: 1 },
    { siid: 0 },
    { createdAt: Infinity },
    { did: '' },
  ])
    assert.throws(() => validateDailyTasks([{ ...task, ...patch }]));
  assert.throws(() => validateDailyTasks([task, task]));
  assert.throws(() =>
    validateDailyTasks(Array.from({ length: 101 }, (_, i) => ({ ...task, id: `task-${i}` }))),
  );
});
test('only actual readable writable electrical power can be scheduled', () => {
  const property = {
    key: '2.1',
    siid: 2,
    piid: 1,
    name: 'on',
    description: '开关',
    format: 'bool',
    access: ['read', 'write'],
    status: 'ok' as const,
    service: 'light',
  };
  const device: Device = {
    did: 'device-a',
    name: '灯',
    roomName: '客厅',
    model: 'fixture.light.v1',
    online: true,
    kind: 'light',
    properties: [property],
    actions: [],
  };
  assert.equal(scheduledPowerProperties(device).length, 1);
  for (const service of [
    'indicator-light',
    'backlight',
    'door-lock',
    'vacuum',
    'curtain',
    'washer',
  ])
    assert.equal(
      scheduledPowerProperties({ ...device, properties: [{ ...property, service }] }).length,
      0,
    );
  assert.equal(
    scheduledPowerProperties({ ...device, properties: [{ ...property, access: ['write'] }] })
      .length,
    0,
  );
});
