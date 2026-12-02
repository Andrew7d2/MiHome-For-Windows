import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSnapshot } from '../shared/demo';
import { washerRuntime } from '../shared/washer-state';
import { homeStatusTiles } from '../shared/home-status';
import { isRunning } from '../shared/dashboard';
import { isPrimaryAction } from '../shared/control-policy';

function fixture() {
  const device = demoSnapshot().devices.find((d) => d.kind === 'washer')!;
  const now = Date.now();
  const state = device.properties.find((p) => p.name === 'status')!;
  Object.assign(state, {
    value: 3,
    status: 'ok',
    updatedAt: now,
    values: ['关机', '待机中', '暂停中', '工作中', '预约中', '洗涤完成'].map(
      (description, value) => ({ description, value }),
    ),
  });
  device.properties.push(
    {
      ...state,
      key: '2.4',
      piid: 4,
      name: 'left-time',
      unit: 'minutes',
      value: 92,
      values: undefined,
      range: [0, 1440, 1],
    },
    {
      ...state,
      key: '2.20',
      piid: 20,
      name: 'run-status',
      value: 6,
      values: [{ value: 6, description: '主洗中' }],
    },
  );
  return { device, state, now };
}

test('the real washer working enum appears on the home tile with its stage and anchored finish', () => {
  const { device, now } = fixture();
  const runtime = washerRuntime(device, now + 60_000);
  assert.equal(runtime.running, true);
  assert.equal(runtime.stage, '主洗中');
  assert.equal(runtime.remaining, 91 * 60_000);
  assert.equal(runtime.finish, now + 92 * 60_000);
  assert.equal(isRunning(device), true);
  const tile = homeStatusTiles([device]).find((tile) => tile.key === 'washer');
  assert.equal(tile?.value, '1 台运行中');
  assert.equal(tile?.cached, false);
});

test('fresh pause, reservation, off and finished states override an older running stage', () => {
  for (const value of [0, 1, 2, 4, 5]) {
    const { device, state, now } = fixture();
    state.value = value;
    assert.equal(washerRuntime(device, now).running, false);
    assert.equal(washerRuntime(device, now).finish, null);
    assert.equal(isRunning(device), false);
    assert.equal(
      homeStatusTiles([device]).some((tile) => tile.key === 'washer'),
      false,
    );
  }
});

test('missing main state uses the actual stage and unknown enum numbers never imply running', () => {
  const { device, state, now } = fixture();
  state.status = 'unavailable';
  assert.equal(washerRuntime(device, now).running, true);
  device.properties.find((p) => p.name === 'run-status')!.value = 999;
  assert.equal(washerRuntime(device, now).running, false);
});

test('cached running state is labelled on home but does not fabricate a live finish', () => {
  const { device, now } = fixture();
  device.properties.forEach((p) => (p.status = 'stale'));
  const runtime = washerRuntime(device, now);
  assert.equal(runtime.running, true);
  assert.equal(runtime.stateStale, true);
  assert.equal(runtime.finish, null);
  assert.equal(isRunning(device), false);
  assert.equal(homeStatusTiles([device]).find((tile) => tile.key === 'washer')?.cached, true);
  device.online = false;
  assert.equal(
    homeStatusTiles([device]).some((tile) => tile.key === 'washer'),
    false,
  );
});

test('stop-washing is exposed only from the actual published washer action', () => {
  for (const name of ['pause', 'stop-wash', 'stop-washing'])
    assert.equal(
      isPrimaryAction('washer', { siid: 2, aiid: 3, name, description: name, in: [], out: [] }),
      true,
    );
  assert.equal(
    isPrimaryAction('washer', {
      siid: 6,
      aiid: 1,
      name: 'plugin-connect',
      description: '插件连接',
      in: [],
      out: [],
    }),
    false,
  );
});
