import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMessageReads, messageReadKey, parseMessageReads } from '../shared/message-reads';
import { classifyDevice } from '../shared/analytics';
import { homeStatusTiles, statusDevices } from '../shared/home-status';
import { demoSnapshot } from '../shared/demo';
import { environmentMetric, environmentSeries } from '../shared/environment';
import { headerReading } from '../shared/dashboard';
import { orderScope } from '../shared/device-ui';
import type { HomeMessage, Notice } from '../shared/types';

const notice: Notice = { id: 'n', at: 1, title: '应用消息', body: '消息', level: 'info' };
const message: HomeMessage = { ...notice, id: 'c', homeId: 'a', category: '设备通知', read: false };
test('all-read preserves messages but clears both counters and does not hide a newer notification with the same upstream ID', () => {
  const seen = [messageReadKey(notice, false), messageReadKey(message, true)];
  assert.equal(applyMessageReads([notice], [message], []).unreadCount, 1);
  assert.equal(applyMessageReads([notice], [message], []).totalUnreadCount, 2);
  const result = applyMessageReads([notice], [message], parseMessageReads(JSON.stringify(seen)));
  assert.equal(result.unreadCount, 0);
  assert.equal(result.messages.length, 1);
  assert.equal(applyMessageReads([notice], [{ ...message, at: 2 }], seen).unreadCount, 1);
  assert.equal(applyMessageReads([], [{ ...message, read: true }], []).unreadCount, 0);
});
test('read state rejects malformed input and remains bounded', () => {
  for (const raw of ['{', '{}', 'null']) assert.deepEqual(parseMessageReads(raw), []);
  assert.deepEqual(parseMessageReads('[1,null,"a","a"]'), ['a']);
  assert.equal(
    parseMessageReads(JSON.stringify(Array.from({ length: 2200 }, (_, i) => String(i)))).length,
    2000,
  );
});

test('phone read status clears Windows cloud badge even while application activity remains unread', () => {
  const result = applyMessageReads([notice], [{ ...message, read: true }], []);
  assert.equal(result.unreadCount, 0);
  assert.equal(result.totalUnreadCount, 1);
  assert.equal(result.messages[0].read, true);
});
test('named wired lighting switch belongs to lighting, while wireless and generic switches retain their categories', () => {
  assert.equal(classifyDevice('xiaomi.switch.w1', ['switch'], '卧室灯'), 'light');
  assert.equal(classifyDevice('xiaomi.switch.w1', ['switch'], '墙壁开关'), 'switch');
  assert.equal(classifyDevice('lumi.sensor_switch.aq2', ['switch'], '无线灯'), 'switch');
});
test('cached running cards retain their positions during refresh and disappear only after confirmed off', () => {
  const snapshot = demoSnapshot();
  const initial = homeStatusTiles(snapshot.devices);
  const stale = snapshot.devices.map((d) => ({
    ...d,
    properties: d.properties.map((p) => ({ ...p, status: 'stale' as const })),
  }));
  assert.deepEqual(
    homeStatusTiles(stale).map((t) => t.key),
    initial.map((t) => t.key),
  );
  assert.equal(homeStatusTiles(stale).find((t) => t.key === 'light')?.cached, true);
  const off = snapshot.devices.map((d) =>
    d.kind === 'light'
      ? {
          ...d,
          properties: d.properties.map((p) => (p.name === 'on' ? { ...p, value: false } : p)),
        }
      : d,
  );
  assert.ok(!homeStatusTiles(off).some((t) => t.key === 'light'));
});
test('camera speaker service is never classified as a smart speaker', () => {
  assert.equal(classifyDevice('chuangmi.camera.ipc019', ['speaker', 'play-control']), 'camera');
  assert.equal(classifyDevice('unknown.product', ['camera', 'speaker']), 'camera');
  assert.equal(classifyDevice('xiaomi.wifispeaker.lx04', ['speaker']), 'speaker');
});
test('home tiles hide missing and read-only curtains while exposing actual supported categories', () => {
  const s = demoSnapshot();
  const without = s.devices.filter((d) => d.kind !== 'curtain');
  assert.ok(!homeStatusTiles(without).some((t) => t.key === 'curtain'));
  const curtain = s.devices.find((d) => d.kind === 'curtain')!;
  const readOnly = {
    ...curtain,
    actions: [],
    properties: curtain.properties.map((p) => ({ ...p, access: ['read'] })),
  };
  assert.equal(statusDevices([...without, readOnly], 'curtain').length, 0);
  const tiles = homeStatusTiles(s.devices);
  for (const key of ['temperature', 'humidity', 'light', 'purifier', 'online'])
    assert.ok(
      tiles.some((t) => t.key === key),
      key,
    );
});
test('air-monitor temperature is excluded from readings, charts and an old saved header source', () => {
  const s = demoSnapshot();
  const thermometer = s.devices.find((d) => d.kind === 'sensor')!;
  const p = thermometer.properties.find((p) => p.name === 'temperature')!;
  const monitor = { ...thermometer, did: 'air', model: 'shuse.airm.ss006', properties: [p] };
  assert.equal(environmentMetric(monitor, p), null);
  assert.deepEqual(
    environmentSeries(
      [monitor],
      [{ did: 'air', at: Date.now() - 10, key: 'temperature', value: 27, source: 'cloud' }],
      'temperature',
      Date.now() - 10000,
      Date.now(),
    ),
    [],
  );
  s.devices.push(monitor);
  s.settings.environmentSources[orderScope(s)] = {
    temperature: JSON.stringify(['air', p.key]),
    humidity: '',
  };
  assert.ok(headerReading(s, 'temperature'));
  assert.notEqual(headerReading(s, 'temperature')?.device.did, 'air');
});
