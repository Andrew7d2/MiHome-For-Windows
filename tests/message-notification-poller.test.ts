import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageNotificationPoller } from '../electron/message-notification-poller';
import { demoSnapshot } from '../shared/demo';
import type { HomeMessage } from '../shared/types';
import { SystemNotificationEvents } from '../electron/system-notifications';

function fixture() {
  const snapshot = demoSnapshot();
  snapshot.mode = 'live';
  snapshot.account = { id: 'owner', name: '测试' };
  snapshot.homeId = 'home';
  snapshot.lastSync = null;
  snapshot.settings.systemNotifications = true;
  return snapshot;
}

test('scheduled polling starts only for an active scope and stops without another request', async () => {
  const snapshot = fixture();
  snapshot.settings.systemNotifications = false;
  let reads = 0;
  const poller = new MessageNotificationPoller({
    snapshot: () => snapshot,
    read: async () => {
      reads++;
      return [];
    },
    deliver: () => {},
  });
  poller.start();
  assert.equal(reads, 0);
  snapshot.settings.systemNotifications = true;
  await poller.tick();
  assert.equal(reads, 1);
  poller.stop();
  await poller.tick();
  assert.equal(reads, 1);
});

test('cloud notification polling runs without device sync and bounds requests to ten seconds', async () => {
  const snapshot = fixture();
  let now = 0,
    reads = 0,
    deliveries = 0;
  const poller = new MessageNotificationPoller({
    snapshot: () => snapshot,
    read: async () => {
      reads++;
      return [];
    },
    deliver: () => {
      deliveries++;
    },
    now: () => now,
  });
  await poller.tick();
  assert.equal(reads, 1);
  now = 9999;
  await poller.tick();
  assert.equal(reads, 1);
  now = 10000;
  await poller.tick();
  assert.equal(reads, 2);
  assert.equal(deliveries, 2);
  snapshot.settings.systemNotifications = false;
  now += 10000;
  await poller.tick();
  assert.equal(reads, 2);
});

test('polling is single flight and discards replies after switching away and back', async () => {
  const snapshot = fixture();
  let resolve!: (messages: HomeMessage[]) => void;
  let reads = 0,
    deliveries = 0;
  const poller = new MessageNotificationPoller({
    snapshot: () => snapshot,
    read: () => {
      reads++;
      return new Promise<HomeMessage[]>((done) => {
        resolve = done;
      });
    },
    deliver: () => {
      deliveries++;
    },
    now: () => 0,
  });
  const pending = poller.tick();
  await poller.tick();
  snapshot.homeId = 'other';
  await poller.tick();
  snapshot.homeId = 'home';
  await poller.tick();
  resolve([]);
  await pending;
  assert.equal(reads, 1);
  assert.equal(deliveries, 0);
});

test('failed and partially failed reads back off for a minute', async () => {
  for (const partial of [false, true]) {
    const snapshot = fixture();
    let now = 0,
      reads = 0;
    const poller = new MessageNotificationPoller({
      snapshot: () => snapshot,
      read: async () => {
        reads++;
        if (!partial) throw new Error('unavailable');
        return [{ category: '同步提示' } as HomeMessage];
      },
      deliver: () => {},
      now: () => now,
    });
    await poller.tick();
    now = 59999;
    await poller.tick();
    assert.equal(reads, 1);
    now = 60000;
    await poller.tick();
    assert.equal(reads, 2);
  }
});

test('a new door warning notifies once while the device sync timestamp stays unchanged', async () => {
  const snapshot = fixture();
  let now = Date.now();
  snapshot.lastSync = now;
  const events = new SystemNotificationEvents();
  events.snapshot(snapshot, now);
  const delivered: string[] = [];
  let messages: HomeMessage[] = [];
  const poller = new MessageNotificationPoller({
    snapshot: () => snapshot,
    read: async () => messages,
    deliver: (current, items) => {
      delivered.push(...events.messages(current, items, now).map((event) => event.title));
    },
    now: () => now,
  });
  await poller.tick();
  now += 10_000;
  messages = [
    {
      id: 'door-warning',
      homeId: 'home',
      title: '门窗超时未关',
      body: '请检查门窗',
      at: now,
      level: 'warning',
      category: '设备通知',
    },
  ];
  await poller.tick();
  now += 10_000;
  await poller.tick();
  assert.deepEqual(delivered, ['门窗超时未关']);
});
