import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { validateSettings, recoverSettings } from '../electron/validation';
import { acceleratorKey, lightPowerProperties } from '../shared/home-actions';
import { demoSnapshot } from '../shared/demo';
import type { AuthSession, MijiaClient, PropertyQuery, DeviceSpec } from '../electron/protocol';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const session: AuthSession = {
  userId: 'account-a',
  cUserId: 'cuser',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'token',
  deviceId: 'device',
  pass_o: 'pass',
  ua: 'fixture',
  expireTime: 9999999999999,
  saveTime: 0,
};
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('home-action-memory');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, data: unknown) {
    this.data.set(name, structuredClone(data));
  }
}
class Client {
  session?: AuthSession;
  values = new Map([
    ['l1', true],
    ['l2', true],
    ['plug', true],
  ]);
  writes: { did: string; value: unknown }[] = [];
  sceneCalls: string[] = [];
  readGate?: () => Promise<void>;
  writeGate?: () => Promise<void>;
  setSession(value?: AuthSession) {
    this.session = value;
  }
  getSession() {
    return this.session;
  }
  async listHomes() {
    return ['1', '2'].map((id) => ({ id, name: id, uid: 'u', dids: [], rooms: [] }));
  }
  async listDevices(homeId: string) {
    return [
      ['l1', 'fixture.light.one'],
      ['l2', 'fixture.light.two'],
      ['plug', 'fixture.plug.one'],
    ].map(([did, model]) => ({
      did,
      model,
      name: did,
      homeId,
      online: true,
      roomName: '卧室',
      shared: false,
    }));
  }
  async listScenes(homeId: string) {
    return [{ id: 'scene', name: '睡觉', homeId }];
  }
  async getSpec({ model }: { model: string }): Promise<DeviceSpec> {
    return {
      model,
      specType: 'fixture',
      description: '灯',
      properties: [
        {
          key: '2.1',
          siid: 2,
          piid: 1,
          name: 'on',
          description: '开关',
          format: 'bool',
          access: ['read', 'write'],
          service: 'light',
          serviceDescription: '灯',
        },
      ],
      actions: [],
    };
  }
  async readProperties(queries: PropertyQuery[]) {
    if (this.readGate) await this.readGate();
    return queries.map((query) => ({ ...query, code: 0, value: this.values.get(query.did) }));
  }
  async writeProperty(query: PropertyQuery, value: unknown) {
    this.writes.push({ did: query.did, value });
    if (this.writeGate) await this.writeGate();
    this.values.set(query.did, value as boolean);
    return { status: 'confirmed', code: 0 };
  }
  async runScene(id: string) {
    this.sceneCalls.push(id);
  }
}
async function fixture() {
  const client = new Client(),
    store = new MemoryStore();
  const saved: (AuthSession | undefined)[] = [];
  const service = new HomeService(
    store,
    () => {},
    async (value) => {
      saved.push(value);
    },
    client as unknown as MijiaClient,
  );
  await service.init(session);
  return { service, client, saved };
}

test('whole-home lights-off only sends explicit off to lamps and repeated concurrent invocation shares execution', async () => {
  const { service, client } = await fixture(),
    started = deferred(),
    release = deferred();
  let waiting = true;
  client.readGate = async () => {
    if (waiting) {
      waiting = false;
      started.resolve();
      await release.promise;
    }
  };
  const first = service.runHomeAction('lights-off');
  await started.promise;
  const second = service.runHomeAction('lights-off');
  release.resolve();
  assert.deepEqual(await first, await second);
  assert.deepEqual(client.writes, [
    { did: 'l1', value: false },
    { did: 'l2', value: false },
  ]);
  assert.equal(client.values.get('plug'), true);
  assert.equal((await service.runHomeAction('lights-off')).succeeded, 2);
  assert.equal(client.writes.length, 2);
  await assert.rejects(service.runHomeAction('scene', 'other'), /场景不可用/);
  assert.equal((await service.runHomeAction('scene', 'scene')).succeeded, 1);
  assert.deepEqual(client.sceneCalls, ['scene']);
});
test(
  'whole-home operation cancels remaining devices when a household changes during the first write',
  { timeout: 5000 },
  async () => {
    const { service, client } = await fixture(),
      started = deferred(),
      release = deferred();
    client.writeGate = async () => {
      started.resolve();
      await release.promise;
    };
    const action = service.runHomeAction('lights-off'),
      rejected = assert.rejects(action, /家庭已切换/);
    await started.promise;
    const switched = service.selectHome('2');
    release.resolve();
    await Promise.all([switched, rejected]);
    assert.deepEqual(client.writes, [{ did: 'l1', value: false }]);
    assert.equal(service.snapshot.homeId, '2');
  },
);
test(
  'account activation cancels late old-account reads and preserves only the newly selected account',
  { timeout: 5000 },
  async () => {
    const { service, client, saved } = await fixture(),
      started = deferred(),
      release = deferred();
    let gate = true;
    client.readGate = async () => {
      if (gate) {
        gate = false;
        started.resolve();
        await release.promise;
      }
    };
    const old = service.getDevice('l1'),
      rejected = assert.rejects(old, /家庭已切换/);
    await started.promise;
    const switched = service.activateAccount({ ...session, userId: 'account-b' });
    release.resolve();
    await Promise.all([switched, rejected]);
    assert.equal(service.snapshot.account?.id, 'account-b');
    assert.equal(client.getSession()?.userId, 'account-b');
    assert.equal(saved.at(-1)?.userId, 'account-b');
  },
);
test('global action shortcuts validate scope, empty-to-disable, modifier aliases and tray conflicts', () => {
  assert.equal(acceleratorKey('Control+Alt+L'), acceleratorKey('alt+ctrl+l'));
  const scope = JSON.stringify(['account', 'home']);
  assert.deepEqual(
    validateSettings({ homeActionShortcuts: { [scope]: { shortcut: '', action: 'lights-off' } } })
      .homeActionShortcuts?.[scope],
    { shortcut: '', action: 'lights-off' },
  );
  assert.throws(
    () =>
      validateSettings({
        trayShortcut: 'Ctrl+Alt+M',
        homeActionShortcuts: { [scope]: { shortcut: 'Alt+Control+M', action: 'lights-off' } },
      }),
    /相同/,
  );
  for (const shortcut of ['L', 'Shift+L', 'Ctrl+Ctrl+L', 'Ctrl+BadKey'])
    assert.throws(() =>
      validateSettings({ homeActionShortcuts: { [scope]: { shortcut, action: 'lights-off' } } }),
    );
  const result = recoverSettings({
    zoom: Infinity,
    theme: ['dark'],
    favoriteIds: ['keep'],
    trayShortcut: 'bad',
  });
  assert.deepEqual(result.settings.favoriteIds, ['keep']);
  assert.equal(result.warnings.length, 3);
});
test('light selection excludes telemetry, indicators, read-only properties and other device kinds', () => {
  const d = demoSnapshot().devices.find((device) => device.kind === 'light')!;
  assert.ok(lightPowerProperties(d).length);
  assert.deepEqual(lightPowerProperties({ ...d, kind: 'plug' }), []);
  assert.deepEqual(
    lightPowerProperties({
      ...d,
      properties: d.properties.map((p) => ({ ...p, service: 'indicator-light' })),
    }),
    [],
  );
  assert.deepEqual(
    lightPowerProperties({
      ...d,
      properties: d.properties.map((p) => ({ ...p, access: ['read'] })),
    }),
    [],
  );
});

test(
  'a home change cancels pending transport discovery before any old write leaves while preserving the account',
  { timeout: 5000 },
  async () => {
    const { service, client } = await fixture(),
      started = deferred(),
      discovery = deferred();
    let controller = new AbortController(),
      cancelled = 0;
    const sent: PropertyQuery[] = [];
    Object.assign(client, {
      cancelPendingRequests: () => {
        cancelled++;
        controller.abort();
        controller = new AbortController();
      },
      writeProperty: async (query: PropertyQuery, value: unknown) => {
        const signal = controller.signal;
        started.resolve();
        await discovery.promise;
        if (signal.aborted) throw new Error('旧家庭请求已取消');
        sent.push(query);
        client.values.set(query.did, value as boolean);
        return { status: 'confirmed', code: 0 };
      },
    });
    await assert.rejects(service.selectHome('missing'), /家庭已不存在/);
    assert.equal(cancelled, 0);
    const oldWrite = service.setProperty({ did: 'l1', siid: 2, piid: 1, value: false });
    const rejected = assert.rejects(oldWrite, /已取消|家庭已切换/);
    await started.promise;
    const switched = service.selectHome('2');
    assert.equal(cancelled, 1);
    discovery.resolve();
    await Promise.all([switched, rejected]);
    assert.deepEqual(sent, []);
    assert.equal(service.snapshot.account?.id, session.userId);
    assert.equal(client.getSession()?.userId, session.userId);
    assert.equal(service.snapshot.homeId, '2');
    await service.setProperty({ did: 'l1', siid: 2, piid: 1, value: false });
    assert.equal(sent.length, 1);
  },
);

test('away action confirms eligible power controls once and excludes metering plugs', async () => {
  const client = new Client();
  const list = client.listDevices.bind(client),
    spec = client.getSpec.bind(client);
  client.listDevices = async (homeId) => [
    ...(await list(homeId)),
    {
      did: 'fan',
      model: 'zhimi.fan.v2',
      name: 'fan',
      homeId,
      online: true,
      roomName: '卧室',
      shared: false,
    },
    {
      did: 'meter',
      model: 'xiaomi.plug.04',
      name: 'meter',
      homeId,
      online: true,
      roomName: '卧室',
      shared: false,
    },
  ];
  client.getSpec = async (device) => {
    const result = await spec(device);
    if (device.model.includes('plug')) result.properties[0].service = 'outlet';
    if (device.model.includes('fan')) result.properties[0].service = 'fan';
    return result;
  };
  client.values.set('fan', true);
  client.values.set('meter', true);
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(session);
  assert.equal((await service.runHomeAction('away')).succeeded, 4);
  assert.deepEqual(client.writes.map((p) => p.did).sort(), ['fan', 'l1', 'l2', 'plug']);
  assert.ok(client.writes.every((p) => p.value === false));
  assert.equal(client.values.get('meter'), true);
  await service.runHomeAction('away');
  assert.equal(client.writes.length, 4);
});
