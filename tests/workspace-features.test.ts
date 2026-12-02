import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/store';
import { historyArchive, restoreHistoryArchive } from '../electron/history-archive';
import { csv, environmentCsv, energyCsv } from '../shared/data-export';
import { retention } from '../shared/analytics';
import { deviceDiagnostic } from '../shared/diagnostics';
import { demoSnapshot } from '../shared/demo';
import { homePowerProperties } from '../shared/home-actions';
import { validateSettings, recoverSettings } from '../electron/validation';
import { SystemNotificationEvents } from '../electron/system-notifications';
import { SyncNotifications } from '../electron/sync-notifications';
import { cameraCapabilities } from '../electron/protocol/camera-capabilities';
import type { HistoryPoint, Device, PropertyView } from '../shared/types';

const now = Date.now();
const point: HistoryPoint = {
  at: now - 1000,
  did: 'd1',
  key: 'temperature',
  value: 22,
  source: 'local',
};
const property: PropertyView = {
  key: '2.1',
  siid: 2,
  piid: 1,
  name: 'on',
  description: '开关',
  service: 'outlet',
  format: 'bool',
  access: ['read', 'write'],
  value: true,
  status: 'ok',
  updatedAt: now,
};
const device: Device = {
  did: 'd1',
  name: '=private name',
  roomName: 'private room',
  model: 'fixture.plug.v2',
  homeId: 'h1',
  kind: 'plug',
  online: true,
  properties: [property],
  actions: [],
};
const snapshot = () => ({
  ...demoSnapshot(),
  mode: 'live' as const,
  account: { id: 'a1', name: 'private account' },
  homeId: 'h1',
  devices: [structuredClone(device)],
  notices: [],
  lastSync: now,
});

test('malformed history rows are quarantined, valid rows remain usable and original backup survives', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-history-validation-'));
  try {
    const store = new Store(directory),
      bad = [null, {}, { ...point, key: 42 }, { ...point, did: [] }];
    await store.save('history-scope.json', [...bad, point]);
    assert.deepEqual(await store.read('history-scope.json', [], { strict: true }), [point]);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(directory, 'quarantine-history-scope.json'), 'utf8')),
      bad,
    );
    assert.deepEqual(retention([...bad, point] as HistoryPoint[], now), [point]);
    const backup = await historyArchive(store, 'scope');
    await assert.rejects(restoreHistoryArchive(store, 'different', backup, () => {}));
    await restoreHistoryArchive(store, 'scope', backup, () => {}, now);
    await restoreHistoryArchive(store, 'scope', backup, () => {}, now);
    assert.deepEqual(await store.read('history-scope.json', []), [point]);
    await assert.rejects(
      restoreHistoryArchive(store, 'scope', { ...backup, history: [null] }, () => {}),
    );
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('CSV escapes formulas and quotes, keeps real zero and marks gaps without inventing readings', () => {
  assert.equal(csv([['=cmd', 'a"b', 0, null]]), '\uFEFF"\'=cmd","a""b","0",""\r\n');
  const s = snapshot();
  const output = environmentCsv(
    s,
    [
      { ...point, at: now - 3600000 },
      { ...point, at: now - 1000, value: 0 },
    ],
    now,
  );
  assert.match(output, /缺失时段/);
  assert.match(output, /"0"/);
  assert.match(output, /"'=private name"/);
  const energy = energyCsv(s, [{ at: now, did: 'd1', kwh: 0, source: 'cloud' }], [], 1, now);
  assert.match(energy, /云端日报/);
  assert.match(energy, /"0","0"/);
});

test('diagnostic export omits identifying strings and raw values', () => {
  const report = deviceDiagnostic(
    { ...device, properties: [{ ...property, value: 'private secret' }] },
    { route: 'LAN', respondedAt: now },
  );
  const serialized = JSON.stringify(report);
  for (const secret of ['private', 'd1', 'h1', 'secret']) assert.ok(!serialized.includes(secret));
  assert.equal(report.properties[0].siid, 2);
  assert.equal(report.communication.route, 'LAN');
});

test('home actions only select declared primary power and exclude metering plugs and indicators', () => {
  assert.equal(homePowerProperties(device, 'plugs-off').length, 1);
  assert.equal(homePowerProperties(device, 'away').length, 1);
  assert.equal(homePowerProperties(device, 'lights-off').length, 0);
  assert.equal(homePowerProperties({ ...device, model: 'xiaomi.plug.04' }, 'away').length, 0);
  assert.equal(
    homePowerProperties(
      { ...device, properties: [{ ...property, service: 'indicator-light' }] },
      'away',
    ).length,
    0,
  );
  assert.equal(
    homePowerProperties(
      { ...device, kind: 'climate', properties: [{ ...property, service: 'air-conditioner' }] },
      'climate-off',
    ).length,
    1,
  );
  assert.equal(
    homePowerProperties(
      {
        ...device,
        properties: [
          property,
          {
            ...property,
            key: '3.1',
            siid: 3,
            name: 'electric-power',
            format: 'float',
            unit: 'watt',
            access: ['read'],
            value: 100,
          },
        ],
      },
      'away',
    ).length,
    0,
  );
});

test('maintenance thresholds are validated, fresh low values notify once until recovery', () => {
  const s = snapshot();
  s.settings.maintenanceAlerts = { enabled: true, battery: 20, consumable: 10 };
  s.devices[0].properties = [
    {
      ...property,
      name: 'battery-level',
      description: '电池',
      format: 'uint8',
      unit: 'percentage',
      access: ['read'],
      value: 15,
    },
  ];
  const events = new SystemNotificationEvents();
  assert.equal(events.snapshot(s, now).length, 1);
  s.lastSync++;
  assert.equal(events.snapshot(s, now).length, 0);
  s.devices[0].properties[0].value = 80;
  s.lastSync++;
  events.snapshot(s, now);
  s.devices[0].properties[0].value = 10;
  s.devices[0].properties[0].status = 'stale';
  s.lastSync++;
  assert.equal(events.snapshot(s, now).length, 0);
  s.devices[0].properties[0].status = 'ok';
  s.lastSync++;
  assert.equal(events.snapshot(s, now).length, 1);
  assert.throws(() =>
    validateSettings({ maintenanceAlerts: { enabled: true, battery: -1, consumable: 10 } }),
  );
  assert.deepEqual(
    recoverSettings(s.settings).settings.maintenanceAlerts,
    s.settings.maintenanceAlerts,
  );
});

test('sync failures cool down by category and recovery only emits once', () => {
  const gate = new SyncNotifications(),
    s = snapshot();
  assert.equal(gate.update(s, { kind: 'network' }, now)?.level, 'warning');
  assert.equal(gate.update(s, { kind: 'network' }, now + 1000), undefined);
  assert.equal(gate.update(s, { kind: 'auth' }, now + 1000)?.level, 'warning');
  s.syncStatus = 'ready';
  assert.equal(gate.update(s, undefined, now + 2000)?.title, '同步已恢复');
  assert.equal(gate.update(s, undefined, now + 3000), undefined);
});

test('camera capability probe works without LAN and returns no identifiers or credentials', async () => {
  let calls = 0;
  const result = await cameraCapabilities('camera1', false, async (uri, raw) => {
    calls++;
    assert.equal(uri, '/v2/device/miss_get_vendor');
    assert.match((raw as { app_pubkey: string }).app_pubkey, /^[a-f0-9]{64}$/);
    return {
      vendor: {
        vendor: 4,
        vendor_params: { p2p_id: 'PRIVATE-123-ABCDE', init_string: 'private-relay-data' },
      },
      sign: 'private-token',
    };
  });
  assert.equal(calls, 1);
  assert.equal(result.remote, 'unverified');
  assert.equal(result.local, false);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('retired dashboard settings are ignored while other preferences survive', () => {
  const legacy = {
    dashboardLayouts: { invalid: true },
    pageOrder: ['dashboard', 'energy'],
    hiddenPages: ['dashboard', 'rooms'],
    zoom: 1.25,
  };
  for (const settings of [validateSettings(legacy), recoverSettings(legacy).settings]) {
    assert.equal('dashboardLayouts' in settings, false);
    assert.equal(settings.pageOrder?.includes('dashboard'), false);
    assert.deepEqual(settings.hiddenPages, ['rooms']);
    assert.equal(settings.zoom, 1.25);
  }
  assert.deepEqual(recoverSettings(legacy).warnings, []);
});
