import assert from 'node:assert/strict';
import test from 'node:test';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { demoSnapshot } from '../shared/demo';
import type { DailyTask } from '../shared/daily-tasks';
import type { MijiaClient } from '../electron/protocol';

const task: DailyTask = {
  id: 'task-a',
  accountId: 'account-a',
  homeId: 'home-b',
  did: 'device-b',
  model: 'fixture.light.v1',
  siid: 2,
  piid: 1,
  time: '10:00',
  action: 'on',
  enabled: true,
  createdAt: 1,
};
function fixture() {
  let account = 'account-a',
    online = true,
    model = task.model,
    serviceName = 'light',
    writes = 0;
  let wait: (() => Promise<void>) | undefined;
  const property = {
    key: '2.1',
    siid: 2,
    piid: 1,
    name: 'on',
    description: '开关',
    service: 'light',
    serviceDescription: '灯',
    format: 'bool',
    access: ['read', 'write'],
  };
  const client = {
    getSession: () => ({ userId: account }),
    listHomes: async () => {
      if (wait) await wait();
      return [{ id: 'home-b', name: '另一个家庭', rooms: [], uid: account, dids: ['device-b'] }];
    },
    listDevices: async () => [
      {
        did: 'device-b',
        model,
        online,
        homeId: 'home-b',
        name: '灯',
        roomName: '客厅',
        shared: false,
      },
    ],
    getSpec: async () => ({
      model,
      specType: 'fixture-spec',
      description: '灯',
      actions: [],
      properties: [{ ...property, service: serviceName }],
    }),
    readProperties: async () => [{ did: 'device-b', siid: 2, piid: 1, code: 0, value: false }],
    writeScheduledProperty: async (
      _q: unknown,
      _v: unknown,
      _p: unknown,
      context: { beforeWrite: () => void },
    ) => {
      context.beforeWrite();
      writes++;
      return { status: 'confirmed', code: 0 };
    },
  };
  const service = new HomeService(
    new Store('scheduler-test-unused'),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  service.snapshot = {
    ...demoSnapshot(),
    mode: 'live',
    account: { id: account, name: '测试' },
    homeId: 'home-a',
  };
  return {
    service,
    writes: () => writes,
    account: (value: string) => (account = value),
    offline: () => (online = false),
    model: () => (model = 'fixture.other.v1'),
    indicator: () => (serviceName = 'indicator-light'),
    wait: (value: () => Promise<void>) => (wait = value),
  };
}
test('scheduled power uses a fresh authorized other-home device without changing the displayed home', async () => {
  const f = fixture();
  assert.equal(typeof f.service.executeDailyTask, 'function');
  const before = structuredClone(f.service.snapshot);
  await f.service.executeDailyTask(task, {
    signal: new AbortController().signal,
    assertDue: () => {},
  });
  assert.equal(f.writes(), 1);
  assert.deepEqual(f.service.snapshot, before);
});
test('scheduled power rejects logout, account change, offline, model change, unsafe power and expired deadline', async () => {
  for (const condition of ['logout', 'account', 'offline', 'model', 'indicator', 'deadline']) {
    const f = fixture();
    if (condition === 'logout') f.service.snapshot.mode = 'disconnected';
    if (condition === 'account') f.account('account-b');
    if (condition === 'offline') f.offline();
    if (condition === 'model') f.model();
    if (condition === 'indicator') f.indicator();
    await assert.rejects(
      f.service.executeDailyTask(task, {
        signal: new AbortController().signal,
        assertDue: () => {
          if (condition === 'deadline') throw Error('expired');
        },
      }),
    );
    assert.equal(f.writes(), 0, condition);
  }
});
test('account changes during authorization and an aborted task cannot reach a scheduled write', async () => {
  const f = fixture();
  f.wait(async () => {
    f.account('account-b');
  });
  await assert.rejects(
    f.service.executeDailyTask(task, { signal: new AbortController().signal, assertDue: () => {} }),
  );
  assert.equal(f.writes(), 0);
  const next = fixture(),
    controller = new AbortController();
  controller.abort();
  await assert.rejects(
    next.service.executeDailyTask(task, { signal: controller.signal, assertDue: () => {} }),
  );
  assert.equal(next.writes(), 0);
});

test('global disable before or during authorization blocks daily task writes', async () => {
  for (const during of [false, true]) {
    const f = fixture();
    const disable = () => {
      f.service.snapshot.settings.dailyTasksEnabled = false;
    };
    if (during) f.wait(async () => disable());
    else disable();
    await assert.rejects(
      f.service.executeDailyTask(task, {
        signal: new AbortController().signal,
        assertDue: () => {},
      }),
    );
    assert.equal(f.writes(), 0);
  }
});
