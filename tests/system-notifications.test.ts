import test from 'node:test';
import assert from 'node:assert/strict';
import { SystemNotificationEvents } from '../electron/system-notifications';
import { TrayClickGuard } from '../electron/tray-click-guard';
import { demoSnapshot } from '../shared/demo';
import type { Device, HomeMessage } from '../shared/types';

const now = Date.now();
function device(kind: Device['kind'], state = '运行中'): Device {
  return {
    did: kind,
    model: `fixture.${kind}.test`,
    name: kind === 'washer' ? '洗衣机' : kind,
    roomName: '卧室',
    online: true,
    kind,
    properties: [
      {
        key: '2.2',
        siid: 2,
        piid: 2,
        name: 'status',
        description: '状态',
        format: 'uint8',
        access: ['read'],
        status: 'ok',
        updatedAt: now,
        value: 1,
        values: [{ value: 1, description: state }],
      },
    ],
    actions: [],
  };
}
function fixture(devices: Device[] = [device('washer')]) {
  const snapshot = demoSnapshot();
  snapshot.mode = 'live';
  snapshot.account = { id: 'account', name: '用户' };
  snapshot.homeId = 'home';
  snapshot.lastSync = now;
  snapshot.notices = [];
  snapshot.settings.systemNotifications = true;
  snapshot.devices = devices;
  return snapshot;
}
test('notifications only announce a fresh explicit wash completion once, never stopped/stale/demo states', () => {
  for (const label of ['完成', '已关闭', '暂停']) {
    const events = new SystemNotificationEvents(),
      s = fixture();
    assert.deepEqual(events.snapshot(s, now), []);
    s.devices = [device('washer', label)];
    s.lastSync!++;
    assert.equal(events.snapshot(s, now).length, label === '完成' ? 1 : 0);
    assert.deepEqual(events.snapshot(s, now), []);
  }
  const events = new SystemNotificationEvents(),
    s = fixture();
  events.snapshot(s, now);
  s.devices = [device('washer', '完成')];
  s.devices[0].properties[0].status = 'stale';
  s.lastSync!++;
  assert.deepEqual(events.snapshot(s, now), []);
  s.mode = 'demo';
  s.lastSync!++;
  assert.deepEqual(events.snapshot(s, now), []);
});
test('offline needs two completed syncs, excludes cameras and startup offline devices, then resets after recovery', () => {
  const events = new SystemNotificationEvents(),
    s = fixture([device('plug'), device('camera')]);
  events.snapshot(s, now);
  s.devices.forEach((device) => {
    device.online = false;
  });
  s.lastSync!++;
  assert.deepEqual(events.snapshot(s, now), []);
  s.lastSync!++;
  assert.deepEqual(
    events.snapshot(s, now).map((event) => event.title),
    ['设备已离线'],
  );
  s.lastSync!++;
  assert.deepEqual(events.snapshot(s, now), []);
  const cold = new SystemNotificationEvents();
  cold.snapshot(s, now);
  s.lastSync!++;
  cold.snapshot(s, now);
  s.lastSync!++;
  assert.deepEqual(cold.snapshot(s, now), []);
  s.devices[0].online = true;
  s.lastSync!++;
  events.snapshot(s, now);
  s.devices[0].online = false;
  s.lastSync!++;
  events.snapshot(s, now);
  s.lastSync!++;
  assert.equal(events.snapshot(s, now).length, 1);
});
test('messages are account/home scoped, seed historical baseline, deduplicate and respect disabled notifications', () => {
  const events = new SystemNotificationEvents(),
    s = fixture();
  const message = (id: string, extra = {}): HomeMessage => ({
    id,
    homeId: 'home',
    category: '设备故障',
    title: '设备提醒',
    body: '需要检查',
    level: 'warning',
    at: now,
    ...extra,
  });
  events.snapshot(s, now);
  assert.deepEqual(events.messages(s, [message('old')], now), []);
  assert.equal(events.messages(s, [message('old'), message('new')], now).length, 1);
  assert.deepEqual(events.messages(s, [message('new')], now), []);
  assert.deepEqual(
    events.messages(
      s,
      [
        message('other', { homeId: 'other' }),
        message('stale', { at: now - 3600000 }),
        message('camera', { category: '移动侦测' }),
        message('battery', { title: '低电池提醒' }),
      ],
      now,
    ),
    [],
  );
  s.settings.systemNotifications = false;
  assert.deepEqual(events.snapshot(s, now), []);
  assert.deepEqual(events.messages(s, [message('disabled')], now), []);
  s.settings.systemNotifications = true;
  s.account!.id = 'other';
  events.snapshot(s, now);
  assert.deepEqual(events.messages(s, [message('new-account-baseline')], now), []);
});
test('desktop ignores cloud warnings for confirmed offline devices until they recover', () => {
  const events = new SystemNotificationEvents();
  const s = fixture([device('washer'), device('plug'), { ...device('light'), online: false }]);
  const warning = (id: string, deviceId?: string): HomeMessage => ({
    id,
    homeId: s.homeId,
    deviceId,
    title: '设备故障',
    body: '需要检查',
    category: '设备通知',
    at: now,
    level: 'warning',
  });
  events.snapshot(s, now);
  events.messages(s, [], now);
  assert.deepEqual(events.messages(s, [warning('offline-at-launch', 'light')], now), []);
  s.devices[1].online = false;
  s.lastSync!++;
  assert.deepEqual(events.snapshot(s, now), []);
  s.lastSync!++;
  assert.deepEqual(
    events.snapshot(s, now).map((event) => event.title),
    ['设备已离线'],
  );
  const muted = warning('still-offline', 'plug');
  const online = { ...warning('online', 'washer'), title: '在线设备故障' };
  const home = { ...warning('home'), title: '家庭提醒' };
  assert.deepEqual(
    events.messages(s, [muted, online, home], now).map((event) => event.title),
    ['在线设备故障', '家庭提醒'],
  );
  s.devices[1].online = true;
  s.lastSync!++;
  assert.deepEqual(events.snapshot(s, now), []);
  assert.equal(events.messages(s, [muted, warning('recovered', 'plug')], now).length, 1);
});
test('tray icon blur followed by click closes once while later clicks and direct shortcut remain usable', () => {
  const guard = new TrayClickGuard();
  assert.equal(guard.shouldToggleFromIcon(1000), true);
  guard.blurredOverIcon(1000);
  assert.equal(guard.shouldToggleFromIcon(1040), false);
  assert.equal(guard.shouldToggleFromIcon(1100), true);
  guard.blurredOverIcon(1000);
  assert.equal(guard.shouldToggleFromIcon(1700), true);
});

test('wash completion still notifies with an hourly refresh when the earlier running read was fresh then', () => {
  const events = new SystemNotificationEvents(),
    s = fixture();
  events.snapshot(s, now);
  const later = now + 60 * 60_000;
  s.devices = [device('washer', '洗涤完成')];
  s.devices[0].properties[0].updatedAt = later;
  s.lastSync = later;
  assert.deepEqual(
    events.snapshot(s, later).map((event) => event.title),
    ['洗衣已完成'],
  );
  assert.deepEqual(events.snapshot(s, later), []);
});

test('already-read important messages never generate a desktop notification', () => {
  const events = new SystemNotificationEvents(),
    s = fixture();
  events.snapshot(s, now);
  events.messages(s, [], now);
  assert.deepEqual(
    events.messages(
      s,
      [
        {
          id: 'read',
          homeId: s.homeId,
          title: '设备故障',
          body: '已处理',
          category: '设备通知',
          at: now,
          level: 'warning',
          read: true,
        },
      ],
      now,
    ),
    [],
  );
});
