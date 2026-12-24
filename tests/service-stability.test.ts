import test from 'node:test';
import assert from 'node:assert/strict';
import { qrCode as QRCode } from '../electron/qr-code';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { HomeService } from '../electron/service';
import { ProtocolError } from '../electron/protocol';
import { Store } from '../electron/store';
import { projectDeviceState, successfulReadValues } from '../electron/device-state';
import { createSettingsBackup, parseSettingsBackup } from '../electron/settings-backup';
import { AutomaticSettingsBackups } from '../electron/automatic-settings-backups';
import { defaultSettings } from '../shared/demo';
import { operationScope } from '../shared/operation-scope';
import type { Device, Snapshot } from '../shared/types';
import type {
  AuthSession,
  CloudDevice,
  CloudHome,
  CloudScene,
  CommandResult,
  DeviceSpec,
  MijiaClient,
  PropertyQuery,
  PropertyResult,
  QrBegin,
} from '../electron/protocol';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const auth: AuthSession = {
  userId: 'stability-user',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
const spec: DeviceSpec = {
  model: 'fixture.light.stable',
  specType: 'fixture-spec',
  description: '灯',
  actions: [],
  properties: [
    {
      key: '2.1',
      siid: 2,
      piid: 1,
      name: 'on',
      description: 'On',
      service: 'light',
      serviceDescription: '灯',
      format: 'bool',
      access: ['read', 'write'],
    },
    {
      key: '2.2',
      siid: 2,
      piid: 2,
      name: 'brightness',
      description: 'Brightness',
      service: 'light',
      serviceDescription: '灯',
      format: 'uint8',
      access: ['read', 'write'],
      range: [0, 100, 1],
    },
  ],
};
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  saveHandler?: (name: string, data: unknown) => Promise<void>;
  constructor() {
    super('offline-stability');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, data: unknown): Promise<void> {
    if (this.saveHandler) await this.saveHandler(name, data);
    this.data.set(name, structuredClone(data));
  }
}
class FakeClient {
  session?: AuthSession;
  reads = 0;
  writes = 0;
  brightness = new Map([
    ['d1', 20],
    ['d2', 40],
  ]);
  readHandler?: (queries: PropertyQuery[]) => Promise<PropertyResult[]>;
  writeHandler?: (query: PropertyQuery, value: unknown) => Promise<CommandResult>;
  homesHandler?: () => Promise<CloudHome[]>;
  devicesHandler?: (homeId: string) => Promise<CloudDevice[]>;
  scenesHandler?: (homeId: string) => Promise<CloudScene[]>;
  beginHandler?: () => Promise<QrBegin>;
  setSession(session?: AuthSession) {
    this.session = session;
  }
  getSession() {
    return this.session ? { ...this.session } : undefined;
  }
  accountKey() {
    return this.session?.userId;
  }
  async listHomes(): Promise<CloudHome[]> {
    if (this.homesHandler) return this.homesHandler();
    return ['1', '2'].map((id) => ({
      id,
      name: `家 ${id}`,
      uid: '123',
      dids: [`d${id}`],
      rooms: [],
    }));
  }
  async listDevices(homeId: string): Promise<CloudDevice[]> {
    if (this.devicesHandler) return this.devicesHandler(homeId);
    return [
      {
        did: `d${homeId}`,
        name: '灯',
        model: spec.model,
        online: true,
        homeId,
        roomName: '房间',
        shared: false,
      },
    ];
  }
  async getSpec(): Promise<DeviceSpec> {
    return structuredClone(spec);
  }
  current(queries: PropertyQuery[]): PropertyResult[] {
    return queries.map((query) => ({
      ...query,
      code: 0,
      value: query.piid === 1 ? 1 : this.brightness.get(query.did)!,
    }));
  }
  async readProperties(queries: PropertyQuery[]) {
    this.reads++;
    return this.readHandler ? this.readHandler(queries) : this.current(queries);
  }
  async writeProperty(query: PropertyQuery, value: unknown): Promise<CommandResult> {
    this.writes++;
    if (this.writeHandler) return this.writeHandler(query, value);
    this.brightness.set(query.did, Number(value));
    return { status: 'confirmed', code: 0 };
  }
  async listScenes(homeId: string): Promise<CloudScene[]> {
    return this.scenesHandler ? this.scenesHandler(homeId) : [];
  }
  async beginQrLogin(): Promise<QrBegin> {
    if (this.beginHandler) return this.beginHandler();
    return {
      status: 'waiting' as const,
      loginUrl: 'https://account.xiaomi.com/pass/offline-qr',
      expiresAt: Date.now() + 60_000,
    };
  }
  async pollQrLogin() {
    this.session = { ...auth };
    return { status: 'authenticated' as const };
  }
}
async function fixture(
  saveAuth?: (session: AuthSession | undefined) => Promise<void>,
  backups?: AutomaticSettingsBackups,
) {
  const client = new FakeClient();
  const store = new MemoryStore();
  const emitted: Snapshot[] = [];
  const service = new HomeService(
    store,
    (snapshot) => emitted.push(snapshot),
    saveAuth ?? (async () => {}),
    client as unknown as MijiaClient,
    backups,
  );
  await service.init(auth);
  return { client, store, emitted, service };
}

test('confirmed control revalidates the original home even after switching back', async () => {
  const { service, client } = await fixture();
  const expected = operationScope(service.snapshot, service.scopeGeneration);
  await service.selectHome('2');
  await service.selectHome('1');
  const writes = client.writes;
  await assert.rejects(service.invokeAction('d1', 2, 1, [], undefined, expected), /重新确认/);
  await assert.rejects(
    service.runHomeAction('lights-off', undefined, undefined, expected),
    /重新确认/,
  );
  await assert.rejects(service.startWasherDraft('d1', {}, expected), /重新确认/);
  assert.equal(client.writes, writes);
});

test('automatic backup restores favorites, tray options and default home on the first sign-in of a new profile', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const backups = new AutomaticSettingsBackups(directory);
  const { service } = await fixture(undefined, backups);
  const accountId = auth.userId;
  const roomOne = JSON.stringify([accountId, '1']),
    roomTwo = JSON.stringify([accountId, '2']),
    otherRoom = JSON.stringify(['other', '1']);
  await service.saveSettings({
    ...service.snapshot.settings,
    favoriteIds: ['d1'],
    traySceneIds: { [roomOne]: ['scene-a'], [otherRoom]: ['other-account-scene'] },
  });
  await service.selectHome('2');
  await service.saveSettings({
    ...service.snapshot.settings,
    defaultHomeId: '2',
    favoriteIds: ['d2'],
    trayColumns: 1,
    traySpeakerTargets: { [roomTwo]: 'speaker-b', [otherRoom]: 'other-account-speaker' },
    theme: 'dark',
  });
  const files = await readdir(directory);
  const documents = await Promise.all(
    files.map((name) => readFile(path.join(directory, name), 'utf8')),
  );
  assert.ok(documents.every((file) => !/other-account-|fixture-token|fixture-pass/.test(file)));
  const restored = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    new FakeClient() as unknown as MijiaClient,
    backups,
  );
  await restored.init();
  await restored.setDemo(true);
  await restored.setDemo(false);
  const login = await restored.loginStart();
  assert.ok('id' in login);
  assert.equal((await restored.loginPoll(login.id)).status, 'success');
  assert.equal(restored.snapshot.homeId, '2');
  assert.deepEqual(restored.snapshot.settings.favoriteIds, ['d2']);
  assert.equal(restored.snapshot.settings.theme, 'dark');
  assert.equal(restored.snapshot.settings.trayColumns, 1);
  assert.deepEqual(restored.snapshot.settings.traySpeakerTargets, { [roomTwo]: 'speaker-b' });
  await restored.selectHome('1');
  await restored.refresh({ automatic: true });
  assert.deepEqual(restored.snapshot.settings.favoriteIds, ['d1']);
  assert.deepEqual(restored.snapshot.settings.traySceneIds, { [roomOne]: ['scene-a'] });
  assert.deepEqual(await readdir(directory), files);
  await restored.activateAccount({ ...auth, userId: 'other' });
  assert.deepEqual(restored.snapshot.settings.favoriteIds, []);
  await assert.rejects(
    restored.restoreSettings((await backups.load(accountId))!, accountId),
    /所属的米家账号/,
  );
  await restored.saveSettings({ ...restored.snapshot.settings, favoriteIds: ['other-d1'] });
  await restored.activateAccount(auth);
  await restored.restoreSettings((await backups.load(accountId))!, accountId);
  await restored.activateAccount({ ...auth, userId: 'other' });
  assert.deepEqual(restored.snapshot.settings.favoriteIds, ['other-d1']);
});

test('backup write failures leave local settings saved and the next refresh can retry', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-retry-backup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'settings-backups');
  await writeFile(root, '');
  const backups = new AutomaticSettingsBackups(root);
  const { service, store } = await fixture(undefined, backups);
  const saved = await service.saveSettings({ ...service.snapshot.settings, favoriteIds: ['d1'] });
  assert.deepEqual((await store.read('settings.json', defaultSettings)).favoriteIds, ['d1']);
  assert.match(saved.settingsBackupWarning!, /备份写入失败/);
  await rm(root);
  await service.refresh();
  assert.equal(service.snapshot.settingsBackupWarning, undefined);
  assert.deepEqual(
    (await backups.load(auth.userId))?.scopedPreferences?.homes[JSON.stringify([auth.userId, '1'])]
      .favoriteIds,
    ['d1'],
  );
});

test('a backup exported under another home restores each home from its own saved preferences', async () => {
  const { service } = await fixture();
  await service.saveSettings({
    ...service.snapshot.settings,
    electricityPrice: 1.5,
    favoriteIds: ['d1'],
  });
  await service.selectHome('2');
  await service.saveSettings({
    ...service.snapshot.settings,
    electricityPrice: 0.5,
    favoriteIds: ['d2'],
  });
  await service.selectHome('1');
  const backup = createSettingsBackup(service.snapshot.settings);
  await service.selectHome('2');
  await service.restoreSettings(parseSettingsBackup(backup));
  assert.equal(service.snapshot.settings.electricityPrice, 0.5);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d2']);
  await service.selectHome('1');
  assert.equal(service.snapshot.settings.electricityPrice, 1.5);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
});

test('backup import cannot assign another account preferences to the active account', async () => {
  const { service } = await fixture();
  await service.saveSettings({
    ...service.snapshot.settings,
    electricityPrice: 1.5,
    favoriteIds: ['d1'],
  });
  const backup = createSettingsBackup(service.snapshot.settings);
  await service.activateAccount({ ...auth, userId: 'second-account' });
  await service.restoreSettings(parseSettingsBackup(backup));
  assert.equal(service.snapshot.settings.electricityPrice, defaultSettings.electricityPrice);
  assert.deepEqual(service.snapshot.settings.favoriteIds, []);
  await service.activateAccount(auth);
  assert.equal(service.snapshot.settings.electricityPrice, 1.5);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
});

test('unscoped backups migrate only to the active account and household', async () => {
  const { service } = await fixture();
  await service.restoreSettings(
    parseSettingsBackup({
      format: 'Desktop-client-settings-v1',
      settings: { ...defaultSettings, electricityPrice: 0.7, favoriteIds: ['d1'] },
    }),
  );
  assert.equal(service.snapshot.settings.electricityPrice, 0.7);
  await service.selectHome('2');
  assert.equal(service.snapshot.settings.electricityPrice, defaultSettings.electricityPrice);
  assert.deepEqual(service.snapshot.settings.favoriteIds, []);
});

async function washerFixture() {
  const client = new FakeClient();
  const model = 'mibx2.washer.t19';
  const washer: DeviceSpec = {
    model,
    specType: 'offline-washer-spec',
    description: '洗衣机',
    properties: [
      {
        key: '2.2',
        siid: 2,
        piid: 2,
        name: 'status',
        description: '状态',
        service: 'washer',
        serviceDescription: '',
        format: 'uint8',
        access: ['read'],
        values: [0, 1, 2, 3, 4, 5].map((value) => ({ value, description: String(value) })),
      },
      {
        key: '2.3',
        siid: 2,
        piid: 3,
        name: 'mode',
        description: '模式',
        service: 'washer',
        serviceDescription: '',
        format: 'uint8',
        access: ['read', 'write'],
        values: [1, 3].map((value) => ({ value, description: String(value) })),
      },
      {
        key: '17.1',
        siid: 17,
        piid: 1,
        name: 'remote-controllable',
        description: '远程控制',
        service: 'washer',
        serviceDescription: '',
        format: 'bool',
        access: ['read'],
      },
    ],
    actions: [
      {
        siid: 2,
        aiid: 1,
        name: 'start-wash',
        description: '开始',
        service: 'washer',
        serviceDescription: '',
        in: [],
        out: [],
      },
    ],
  };
  const values: Record<string, number | boolean> = { '2.2': 1, '2.3': 1, '17.1': true };
  let starts = 0,
    fail = false;
  client.getSpec = async () => structuredClone(washer);
  client.devicesHandler = async (homeId) => [
    { did: 'washer', model, name: '洗衣机', online: true, homeId, roomName: '阳台', shared: false },
  ];
  client.readHandler = async (queries) =>
    queries.map((query) => ({ ...query, code: 0, value: values[`${query.siid}.${query.piid}`] }));
  client.writeHandler = async (query, value) => {
    if (typeof value !== 'number' && typeof value !== 'boolean')
      throw new Error('invalid fixture value');
    values[`${query.siid}.${query.piid}`] = value;
    return { status: 'confirmed', code: 0 };
  };
  Object.assign(client, {
    runAction: async () => {
      starts++;
      if (fail) throw new Error('offline acknowledgement failure');
      return { status: 'confirmed', code: 0 };
    },
  });
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  return {
    service,
    client,
    starts: () => starts,
    fail: (value: boolean) => {
      fail = value;
    },
  };
}

test('service rejects an overlapping washer submission before its device queue', async () => {
  const f = await washerFixture();
  const { service, client } = f;
  const first = service.startWasherDraft('washer', { '2.3': 3 });
  const second = service.startWasherDraft('washer', { '2.3': 3 });
  const results = await Promise.allSettled([first, second]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.equal(f.starts(), 1);
  assert.equal(client.writes, 1);
  f.fail(true);
  await assert.rejects(service.startWasherDraft('washer', { '2.3': 1 }));
  f.fail(false);
  await service.startWasherDraft('washer', { '2.3': 3 });
  assert.equal(f.starts(), 3);
});

for (const outcome of ['resolve', 'reject'] as const) {
  test(`service keeps a timed-out start locked across home changes until it ${outcome}s`, async (context) => {
    const { service, client } = await washerFixture();
    const release = deferred<void>();
    let starts = 0;
    Object.assign(client, {
      runAction: async () => {
        starts++;
        if (starts === 1) await release.promise;
        return { status: 'confirmed', code: 0 };
      },
    });
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const first = assert.rejects(service.startWasherDraft('washer', { '2.3': 3 }), /未确认/);
    try {
      for (let i = 0; i < 10 && starts === 0; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        context.mock.timers.tick(500);
      }
      assert.equal(starts, 1);
      context.mock.timers.tick(45_000);
      await first;
      const blocked = assert.rejects(
        service.startWasherDraft('washer', { '2.3': 1 }),
        /正在确认操作/,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      context.mock.timers.tick(45_000);
      await blocked;
      await service.selectHome('2');
      await service.selectHome('1');
      await assert.rejects(service.startWasherDraft('washer', { '2.3': 1 }), /正在确认操作/);
      assert.equal(starts, 1);
    } finally {
      // The late failure is consumed by the original request, not left unhandled.
      if (outcome === 'resolve') release.resolve();
      else release.reject(new Error('late acknowledgement failure'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      context.mock.timers.reset();
    }
    await service.startWasherDraft('washer', { '2.3': 1 });
    assert.equal(starts, 2);
  });
}

test('initial sync failure preserves account and exposes a recoverable network state', async () => {
  const client = new FakeClient();
  client.homesHandler = async () => {
    throw Error('private-url?token=secret');
  };
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  assert.equal(service.snapshot.mode, 'live');
  assert.equal(service.snapshot.account?.id, auth.userId);
  assert.equal(service.snapshot.syncStatus, 'failed');
  assert.match(service.snapshot.syncError!, /账号信息仍已保留/);
  assert.ok(!JSON.stringify(service.snapshot).includes('secret'));
  client.homesHandler = undefined;
  await service.refresh();
  assert.equal(service.snapshot.syncStatus, 'ready');
  assert.equal(service.snapshot.syncError, undefined);
  assert.equal(service.snapshot.homeId, '1');
});

test('a failed replacement device catalogue retains the entire prior household snapshot', async () => {
  const { client, service } = await fixture();
  const old = structuredClone(service.snapshot);
  client.homesHandler = async () => [{ id: '3', uid: '123', name: '新家庭', rooms: [], dids: [] }];
  client.devicesHandler = async () => {
    throw Error('network');
  };
  await assert.rejects(service.refresh());
  for (const key of ['homes', 'homeId', 'devices', 'scenes', 'lastSync'] as const)
    assert.deepEqual(service.snapshot[key], old[key]);
  assert.equal(service.snapshot.syncStatus, 'failed');
});

test('authentication failures during property reads reach the login-required state', async () => {
  const { client, service } = await fixture();
  client.readHandler = async () => {
    throw new ProtocolError('expired', 'auth');
  };
  await assert.rejects(service.refresh(), (e: ProtocolError) => e.kind === 'auth');
  assert.equal(service.snapshot.syncStatus, 'auth-required');
  assert.equal(service.snapshot.account?.id, auth.userId);
  assert.equal(service.snapshot.homeId, '1');
});

test('confirmed empty cloud homes clear the old catalogue and complete sync', async () => {
  const { client, service } = await fixture();
  client.homesHandler = async () => [];
  await service.refresh();
  assert.equal(service.snapshot.syncStatus, 'ready');
  assert.equal(service.snapshot.syncError, undefined);
  assert.equal(service.snapshot.homeId, '');
  assert.equal(service.snapshot.devices.length, 0);
  assert.equal(service.snapshot.scenes.length, 0);
  assert.ok(service.snapshot.lastSync);
});

test('automatic fallback to an available home invalidates delayed old-device reads', async () => {
  const { client, service } = await fixture();
  const gate = deferred<PropertyResult[]>(),
    entered = deferred<void>();
  client.readHandler = async (queries) => {
    if (queries[0].did === 'd1') {
      entered.resolve();
      return gate.promise;
    }
    return client.current(queries);
  };
  const stale = assert.rejects(service.getDevice('d1'), /家庭已切换/);
  await entered.promise;
  client.homesHandler = async () => [
    { id: '2', name: '家 2', uid: '123', rooms: [], dids: ['d2'] },
  ];
  await service.refresh();
  gate.resolve(client.current([{ did: 'd1', siid: 2, piid: 1 }]));
  await stale;
  assert.equal(service.snapshot.homeId, '2');
  assert.deepEqual(
    service.snapshot.devices.map((d) => d.did),
    ['d2'],
  );
});

test('corrupted settings are preserved with a warning before successful sync saves defaults', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-settings-recovery-'));
  const damaged = '{"zoom":1.2,"dailyTasks":[';
  try {
    await writeFile(path.join(directory, 'settings.json'), damaged);
    const service = new HomeService(
      new Store(directory),
      () => {},
      async () => {},
      new FakeClient() as unknown as MijiaClient,
    );
    await service.init(auth);
    assert.equal(service.snapshot.syncStatus, 'ready');
    assert.ok(service.snapshot.settingsWarnings?.length);
    const backups = (await readdir(directory)).filter((name) =>
      name.startsWith('settings-recovery-'),
    );
    assert.equal(backups.length, 1);
    assert.equal(await readFile(path.join(directory, backups[0]), 'utf8'), damaged);
    assert.equal(JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')).zoom, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('settings recovery cannot overwrite damaged data when preserving the original fails', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-settings-recovery-failure-'));
  const damaged = '{"zoom":1.2,';
  try {
    await writeFile(path.join(directory, 'settings.json'), damaged);
    class UnwritableStore extends Store {
      override async atomic(): Promise<void> {
        throw new Error('storage unavailable');
      }
    }
    const service = new HomeService(
      new UnwritableStore(directory),
      () => {},
      async () => {},
      new FakeClient() as unknown as MijiaClient,
    );
    await assert.rejects(service.init(auth), /storage unavailable/);
    assert.equal(await readFile(path.join(directory, 'settings.json'), 'utf8'), damaged);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a corrupted on-disk history cannot be replaced by the next successful cloud sync', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-sync-integrity-'));
  const store = new Store(directory),
    client = new FakeClient();
  const file = path.join(directory, `history-${store.scope(auth.userId, '1')}.json`);
  const damaged = '[{"previous":"record"';
  try {
    await writeFile(file, damaged);
    const service = new HomeService(
      store,
      () => {},
      async () => {},
      client as unknown as MijiaClient,
    );
    await service.init(auth);
    assert.equal(await readFile(file, 'utf8'), damaged);
    assert.equal(service.snapshot.syncStatus, 'ready');
    assert.equal(service.snapshot.devices[0].did, 'd1');
    assert.ok(service.snapshot.notices.some((n) => n.title === '历史记录保存失败'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('30 home switches keep device identities and remembered home consistent', async () => {
  const { service, store } = await fixture();
  for (let index = 0; index < 30; index++) {
    const homeId = index % 2 === 0 ? '2' : '1';
    await service.selectHome(homeId);
    assert.equal(service.snapshot.homeId, homeId);
    assert.deepEqual(
      service.snapshot.devices.map((device) => device.did),
      [`d${homeId}`],
    );
  }
  assert.equal(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '1');
});

test(
  'home switching bypasses a blocked old refresh and does not re-read the household directory',
  { timeout: 3000 },
  async () => {
    const { service, client } = await fixture();
    const entered = deferred<void>(),
      release = deferred<PropertyResult[]>();
    client.readHandler = async (queries) => {
      if (queries[0]?.did === 'd1') {
        entered.resolve();
        return release.promise;
      }
      return client.current(queries);
    };
    const old = service.refresh();
    await entered.promise;
    let directoryReads = 0;
    client.homesHandler = async () => {
      directoryReads++;
      throw new Error('must not re-read directory');
    };
    try {
      const next = await service.selectHome('2');
      assert.equal(next.homeId, '2');
      assert.deepEqual(
        next.devices.map((d) => d.did),
        ['d2'],
      );
      assert.equal((await service.refresh({ automatic: true })).syncStatus, 'ready');
      assert.equal(directoryReads, 0);
    } finally {
      release.resolve([]);
      await old;
    }
    assert.equal(service.snapshot.homeId, '2');
  },
);

test('slow scenes do not postpone device readback during refresh', { timeout: 3000 }, async () => {
  const { service, client } = await fixture();
  const read = deferred<void>(),
    scenes = deferred<[]>();
  client.listScenes = () => scenes.promise;
  client.readHandler = async (queries) => {
    read.resolve();
    return client.current(queries);
  };
  const refresh = service.refresh();
  try {
    await read.promise;
  } finally {
    scenes.resolve([]);
  }
  await refresh;
  assert.equal(service.snapshot.syncStatus, 'ready');
});

for (const slowRead of ['properties', 'scenes'] as const) {
  test(`home selection returns before blocked target ${slowRead} finish`, async () => {
    const { service, client, store } = await fixture();
    const entered = deferred<void>(),
      release = deferred<void>();
    if (slowRead === 'properties')
      client.readHandler = async (queries) => {
        entered.resolve();
        await release.promise;
        return client.current(queries);
      };
    else
      client.scenesHandler = async () => {
        entered.resolve();
        await release.promise;
        return [];
      };
    let selected: Snapshot | undefined;
    const selection = service.selectHome('2').then((snapshot) => {
      selected = snapshot;
    });
    await entered.promise;
    const background = service.refresh({ automatic: true });
    let synchronized = false;
    void background.then(() => {
      synchronized = true;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(selected?.homeId, '2', 'the target catalogue should complete selection');
      assert.deepEqual(
        selected.devices.map((device) => device.did),
        ['d2'],
      );
      assert.equal(selected.syncStatus, 'syncing');
      assert.equal(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '2');
      assert.equal(
        synchronized,
        false,
        'automatic refresh should await background synchronization',
      );
    } finally {
      release.resolve();
      await Promise.all([selection, background]);
    }
    assert.equal(service.snapshot.syncStatus, 'ready');
    assert.equal(
      service.snapshot.devices[0].properties.find((property) => property.key === '2.2')?.value,
      40,
    );
  });
}

test('home selection waits for the authorized target catalogue before replacing the household', async () => {
  const { service, client, store } = await fixture();
  const entered = deferred<void>(),
    release = deferred<void>();
  const listDevices = client.listDevices.bind(client);
  client.devicesHandler = async (homeId) => {
    entered.resolve();
    await release.promise;
    client.devicesHandler = undefined;
    return listDevices(homeId);
  };
  let selected = false;
  const selection = service.selectHome('2').then(() => {
    selected = true;
  });
  await entered.promise;
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(selected, false);
    assert.equal(service.snapshot.homeId, '1');
    assert.deepEqual(
      service.snapshot.devices.map((device) => device.did),
      ['d1'],
    );
    assert.notEqual(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '2');
  } finally {
    release.resolve();
    await selection;
    await service.refresh({ automatic: true });
  }
  assert.equal(service.snapshot.homeId, '2');
});

for (const boundary of ['home', 'account'] as const) {
  test(`late selected-home synchronization cannot overwrite a newer ${boundary} selection`, async () => {
    const { service, client, emitted } = await fixture();
    const propertiesEntered = deferred<void>(),
      scenesEntered = deferred<void>(),
      release = deferred<void>();
    let block = true;
    client.readHandler = async (queries) => {
      if (block && queries[0]?.did === 'd2') {
        propertiesEntered.resolve();
        await release.promise;
        return queries.map((query) => ({ ...query, code: 0, value: query.piid === 1 ? 1 : 99 }));
      }
      return client.current(queries);
    };
    client.scenesHandler = async (homeId) => {
      if (block && homeId === '2') {
        scenesEntered.resolve();
        await release.promise;
        return [{ id: 'obsolete-scene', homeId, name: '旧场景' }];
      }
      return [{ id: `current-${homeId}`, homeId, name: '当前场景' }];
    };
    let selected = false;
    const selection = service.selectHome('2').then(() => {
      selected = true;
    });
    await Promise.all([propertiesEntered.promise, scenesEntered.promise]);
    const oldRefresh = service.refresh({ automatic: true });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(
        selected,
        true,
        'selection must finish while the old synchronization is blocked',
      );
      block = false;
      if (boundary === 'account') await service.activateAccount({ ...auth, userId: 'new-account' });
      else {
        await service.selectHome('1');
        await service.refresh({ automatic: true });
      }
      await service.selectHome('2');
      await service.refresh({ automatic: true });
      const before = structuredClone(service.snapshot),
        start = emitted.length;
      release.resolve();
      await oldRefresh;
      assert.equal(
        service.snapshot.account?.id,
        boundary === 'account' ? 'new-account' : auth.userId,
      );
      assert.equal(service.snapshot.homeId, '2');
      assert.deepEqual(service.snapshot.devices, before.devices);
      assert.deepEqual(service.snapshot.scenes, [
        { id: 'current-2', homeId: '2', name: '当前场景' },
      ]);
      assert.equal(service.snapshot.lastSync, before.lastSync);
      assert.ok(
        emitted.slice(start).every((snapshot) => snapshot.scenes[0]?.id !== 'obsolete-scene'),
      );
    } finally {
      release.resolve();
      await Promise.all([selection, oldRefresh]);
    }
  });
}

test('a background authorization failure after home selection still requires login', async () => {
  const { service, client, store } = await fixture();
  const entered = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async () => {
    entered.resolve();
    await release.promise;
    throw new ProtocolError('expired', 'auth');
  };
  const selection = service.selectHome('2');
  await entered.promise;
  const failed = assert.rejects(
    service.refresh({ automatic: true }),
    (error: ProtocolError) => error.kind === 'auth',
  );
  try {
    const selected = await Promise.race([
      selection,
      new Promise<undefined>((resolve) => setImmediate(() => resolve(undefined))),
    ]);
    assert.equal(selected?.homeId, '2');
    assert.equal(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '2');
  } finally {
    release.resolve();
    await Promise.all([selection, failed]);
  }
  assert.equal(service.snapshot.homeId, '2');
  assert.equal(service.snapshot.syncStatus, 'auth-required');
});

test('20 demo/disconnect/live transitions never mix simulated devices with real state', async () => {
  const { service, client } = await fixture();
  for (let index = 0; index < 20; index++) {
    await service.setDemo(true);
    assert.equal(client.getSession(), undefined);
    assert.ok(service.snapshot.devices.every((device) => device.did.startsWith('demo-')));
    await service.setDemo(false);
    assert.equal(service.snapshot.devices.length, 0);
    await service.init(auth);
    assert.equal(service.snapshot.mode, 'live');
    assert.deepEqual(
      service.snapshot.devices.map((device) => device.did),
      ['d1'],
    );
  }
});

test('40 overlapping reads share one cloud request and protect the internal snapshot', async () => {
  const { service, client } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    started.resolve();
    await release.promise;
    return client.current(queries);
  };
  const before = client.reads;
  const pending = Array.from({ length: 40 }, () => service.getDevice('d1'));
  await started.promise;
  assert.equal(client.reads - before, 1);
  release.resolve();
  const result = await Promise.all(pending);
  assert.ok(
    result.every(
      (device) => device.properties.find((property) => property.key === '2.1')?.value === true,
    ),
  );
  result[0].name = '外部修改';
  assert.equal(service.snapshot.devices[0].name, '灯');
});

test('25 queued writes are discarded on a home change before they reach the cloud', async () => {
  const { service, client } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  client.writeHandler = async () => {
    started.resolve();
    await release.promise;
    return { status: 'confirmed', code: 0 };
  };
  const first = service.setProperty({ did: 'd1', siid: 2, piid: 2, value: 30 });
  const rejected = [assert.rejects(first, /家庭已切换/)];
  await started.promise;
  for (let index = 0; index < 25; index++)
    rejected.push(
      assert.rejects(
        service.setProperty({ did: 'd1', siid: 2, piid: 2, value: 31 + index }),
        /家庭已切换/,
      ),
    );
  await service.selectHome('2');
  release.resolve();
  await Promise.all(rejected);
  assert.equal(client.writes, 1);
  assert.equal(service.snapshot.devices[0].did, 'd2');
});

test('a failed write releases the device queue so the next confirmed command completes', async () => {
  const { service, client } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  let first = true;
  client.writeHandler = async (query, value) => {
    if (first) {
      first = false;
      started.resolve();
      await release.promise;
      throw new Error('offline failure');
    }
    client.brightness.set(query.did, Number(value));
    return { status: 'confirmed', code: 0 };
  };
  const failed = assert.rejects(
    service.setProperty({ did: 'd1', siid: 2, piid: 2, value: 30 }),
    /offline failure/,
  );
  await started.promise;
  const queued = service.setProperty({ did: 'd1', siid: 2, piid: 2, value: 45 });
  release.resolve();
  await failed;
  assert.equal((await queued).properties.find((property) => property.key === '2.2')?.value, 45);
  assert.equal(client.writes, 2);
});

test('repeated network failures keep the last actual readings and successful read timestamps', async () => {
  const { service, client } = await fixture();
  const original = structuredClone(service.snapshot.devices[0].properties);
  client.readHandler = async () => {
    throw new Error('offline failure');
  };
  for (let index = 0; index < 20; index++) {
    const device = await service.getDevice('d1');
    for (const property of device.properties) {
      const before = original.find((item) => item.key === property.key)!;
      assert.equal(property.value, before.value);
      assert.equal(property.updatedAt, before.updatedAt);
      assert.equal(property.status, 'stale');
    }
  }
});

test('QR image generation finishing after a mode change cannot publish an obsolete attempt', async (context) => {
  const { service, client } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  context.mock.method(QRCode, 'toDataURL', (async () => {
    started.resolve();
    await release.promise;
    return 'data:image/png;base64,offline';
  }) as typeof QRCode.toDataURL);
  const pending = assert.rejects(service.loginStart(), /登录已取消/);
  await started.promise;
  await service.setDemo(true);
  release.resolve();
  await pending;
  assert.equal(service.snapshot.mode, 'demo');
  assert.equal(client.getSession(), undefined);
});

test('a delayed logout must not overwrite a newer chosen demo mode', async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  let delayClear = false;
  const { service, client } = await fixture(async (session) => {
    if (!session && delayClear) {
      delayClear = false;
      started.resolve();
      await release.promise;
    }
  });
  delayClear = true;
  const logout = service.logout();
  await started.promise;
  await service.setDemo(true);
  release.resolve();
  await logout;
  assert.equal(service.snapshot.mode, 'demo');
  assert.equal(client.getSession(), undefined);
});

test('QR credential persistence completing after demo selection cannot resurrect the account', async () => {
  const started = deferred<void>(),
    release = deferred<void>();
  let delayLogin = false;
  const { service, client } = await fixture(async (session) => {
    if (session && delayLogin) {
      delayLogin = false;
      started.resolve();
      await release.promise;
    }
  });
  const qr = await service.loginStart();
  assert.ok('id' in qr);
  delayLogin = true;
  const cancelled = assert.rejects(service.loginPoll(qr.id), /登录已取消/);
  await started.promise;
  await service.setDemo(true);
  release.resolve();
  await cancelled;
  assert.equal(service.snapshot.mode, 'demo');
  assert.equal(client.getSession(), undefined);
});

test('QR completion publishes an authenticated account before its first sync and loads devices', async () => {
  let persisted = false;
  const { service, client, emitted } = await fixture(async (session) => {
    if (session) persisted = true;
  });
  const qr = await service.loginStart();
  assert.ok('id' in qr);
  persisted = false;
  const firstEmission = emitted.length;
  const originalHomes = client.listHomes.bind(client);
  client.homesHandler = async () => {
    assert.equal(
      persisted,
      true,
      'Credential persistence must finish before publishing live state',
    );
    assert.equal(service.snapshot.mode, 'live');
    assert.ok(emitted.slice(firstEmission).some((snapshot) => snapshot.mode === 'live'));
    client.homesHandler = undefined;
    return originalHomes();
  };
  const result = await service.loginPoll(qr.id);
  assert.equal(result.status, 'success');
  assert.ok('snapshot' in result);
  assert.equal(result.snapshot.account?.id, auth.userId);
  assert.equal(result.snapshot.mode, 'live');
  assert.deepEqual(
    result.snapshot.devices.map((device) => device.did),
    ['d1'],
  );
  assert.ok(result.snapshot.devices.every((device) => device.specLoaded));
  assert.equal(client.getSession()?.userId, auth.userId);
});

for (const stage of ['homes', 'devices'] as const) {
  test(`An authenticated QR survives first ${stage} sync failure and recovers by refresh`, async () => {
    const { service, client } = await fixture();
    const qr = await service.loginStart();
    assert.ok('id' in qr);
    const fail = async () => {
      throw new Error('offline initial sync failure');
    };
    if (stage === 'homes') client.homesHandler = fail;
    else client.devicesHandler = fail;
    const result = await service.loginPoll(qr.id);
    assert.equal(result.status, 'success');
    assert.ok('snapshot' in result);
    assert.equal(result.snapshot.mode, 'live');
    assert.equal(result.snapshot.account?.id, auth.userId);
    assert.equal(client.getSession()?.userId, auth.userId);
    assert.equal(result.snapshot.devices.length, 0);
    assert.ok(
      result.snapshot.notices.some(
        (notice) => notice.title === '账号已连接，家庭同步失败' && notice.level === 'warning',
      ),
    );
    client.homesHandler = undefined;
    client.devicesHandler = undefined;
    const recovered = await service.refresh();
    assert.equal(recovered.mode, 'live');
    assert.deepEqual(
      recovered.devices.map((device) => device.did),
      ['d1'],
    );
  });
}

for (const transition of ['logout', 'demo', 'new-login'] as const) {
  test(`An initial sync finishing after ${transition} cannot restore the old account or inject its failure`, async () => {
    const { service, client } = await fixture();
    const qr = await service.loginStart();
    assert.ok('id' in qr);
    const started = deferred<void>(),
      release = deferred<void>();
    client.homesHandler = async () => {
      started.resolve();
      await release.promise;
      throw new Error('old sync failed after cancellation');
    };
    const cancelled = assert.rejects(service.loginPoll(qr.id), /登录已取消/);
    await started.promise;
    assert.equal(service.snapshot.mode, 'live');
    let nextQr;
    if (transition === 'logout') await service.logout();
    else if (transition === 'demo') await service.setDemo(true);
    else nextQr = await service.loginStart();
    const chosen = structuredClone(service.snapshot);
    release.resolve();
    await cancelled;
    assert.deepEqual(service.snapshot, chosen);
    assert.equal(client.getSession(), undefined);
    assert.ok(
      !service.snapshot.notices.some((notice) => notice.title === '账号已连接，家庭同步失败'),
    );
    if (nextQr) {
      assert.ok('id' in nextQr);
      client.homesHandler = undefined;
      assert.equal((await service.loginPoll(nextQr.id)).status, 'success');
    }
  });
}

test('An authenticated fast path returns success without producing a QR, even when sync fails', async (context) => {
  const { service, client } = await fixture();
  client.beginHandler = async () => {
    client.session = { ...auth };
    return { status: 'authenticated' };
  };
  client.homesHandler = async () => {
    throw new Error('offline initial sync failure');
  };
  context.mock.method(QRCode, 'toDataURL', (() => {
    throw new Error('A completed login must not generate a QR');
  }) as typeof QRCode.toDataURL);
  const result = await service.loginStart();
  assert.ok('status' in result);
  assert.equal(result.status, 'success');
  assert.equal(result.snapshot.mode, 'live');
  assert.equal(result.snapshot.account?.id, auth.userId);
  assert.ok(result.snapshot.notices.some((notice) => notice.title === '账号已连接，家庭同步失败'));
});

test('Credential persistence failure cannot publish a completed login', async () => {
  let failPersistence = false;
  const { service, emitted } = await fixture(async (session) => {
    if (session && failPersistence) throw new Error('offline credential persistence failure');
  });
  const qr = await service.loginStart();
  assert.ok('id' in qr);
  const firstEmission = emitted.length;
  failPersistence = true;
  await assert.rejects(service.loginPoll(qr.id), /credential persistence failure/);
  assert.equal(service.snapshot.mode, 'disconnected');
  assert.equal(service.snapshot.account, null);
  assert.ok(!emitted.slice(firstEmission).some((snapshot) => snapshot.mode === 'live'));
});

test('delayed remembered-home persistence cannot overwrite a newer home selection', async () => {
  const { service, store } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  let first = true;
  store.saveHandler = async (name) => {
    if (name.startsWith('last-home-') && first) {
      first = false;
      started.resolve();
      await release.promise;
    }
  };
  const old = service.selectHome('2');
  await started.promise;
  const latest = service.selectHome('1');
  release.resolve();
  await Promise.all([old, latest]);
  assert.equal(service.snapshot.homeId, '1');
  assert.equal(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '1');
});

test('remembered-home save failure does not poison later selections', async () => {
  const { service, store } = await fixture();
  let first = true;
  store.saveHandler = async (name) => {
    if (name.startsWith('last-home-') && first) {
      first = false;
      throw new Error('offline permission error');
    }
  };
  await assert.rejects(service.selectHome('2'), /permission error/);
  await service.selectHome('1');
  assert.equal(service.snapshot.homeId, '1');
  assert.equal(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '1');
});

test('pure projection normalizes only boolean 0/1 and rejects unrelated or malformed result IDs', () => {
  const device: Device = {
    did: 'd1',
    name: '灯',
    model: spec.model,
    roomName: '客厅',
    online: true,
    kind: 'light',
    properties: [],
    actions: [],
  };
  const results: PropertyResult[] = [
    { did: 'other', siid: 2, piid: 2, code: 0, value: 80 },
    { did: 'd1', siid: 2, piid: 1, code: 0, value: 1 },
    { did: 'd1', siid: 2, piid: 2, code: 0, value: 999 },
  ];
  const projected = projectDeviceState(device, spec, { status: 'received', results }, 10_000);
  assert.equal(projected.properties[0].value, true);
  assert.equal(projected.properties[0].description, '开关');
  assert.equal(projected.properties[1].value, undefined);
  assert.equal(projected.properties[1].status, 'unavailable');
  assert.deepEqual(successfulReadValues('d1', spec.properties, results), { '2.1': true });
  assert.deepEqual(device.properties, []);
});

test('failed household selection keeps the complete previous catalogue and persisted choice', async () => {
  const { service, client, store, emitted } = await fixture();
  const before = structuredClone(service.snapshot);
  client.devicesHandler = async () => {
    throw new ProtocolError('offline', 'network');
  };
  const start = emitted.length;
  await assert.rejects(service.selectHome('2'));
  assert.equal(service.snapshot.homeId, before.homeId);
  assert.deepEqual(service.snapshot.devices, before.devices);
  assert.deepEqual(service.snapshot.scenes, before.scenes);
  assert.ok(emitted.slice(start).every((s) => s.homeId === before.homeId && s.devices.length > 0));
  assert.notEqual(await store.read(`last-home-${store.scope(auth.userId, '')}.json`, ''), '2');
});

test('switching to an account without homes persists its session and settings', async () => {
  let saved: AuthSession | undefined;
  const { service, client, store } = await fixture(async (session) => {
    saved = session;
  });
  client.homesHandler = async () => [];
  await service.activateAccount({ ...auth, userId: 'empty-account' });
  assert.equal(service.snapshot.account?.id, 'empty-account');
  assert.equal(service.snapshot.syncStatus, 'ready');
  assert.equal(saved?.userId, 'empty-account');
  assert.deepEqual(await store.read('settings.json', {}), service.snapshot.settings);
  const restarted = new HomeService(
    store,
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await restarted.init(saved);
  assert.equal(restarted.snapshot.account?.id, 'empty-account');
});

test('failed account selection restores previous session and catalogue without mixing identities', async () => {
  const { service, client, emitted } = await fixture();
  const previous = structuredClone(service.snapshot);
  client.homesHandler = async () => {
    throw new ProtocolError('offline', 'network');
  };
  const start = emitted.length;
  await assert.rejects(service.activateAccount({ ...auth, userId: 'second-account' }));
  assert.equal(service.snapshot.account?.id, auth.userId);
  assert.equal(client.getSession()?.userId, auth.userId);
  assert.deepEqual(service.snapshot.devices, previous.devices);
  assert.ok(
    emitted
      .slice(start)
      .filter((s) => s.account?.id === 'second-account')
      .every((s) => !s.devices.length),
  );
});

test('account/home preferences and previous-home fallback survive a restart', async () => {
  const { service, client, store } = await fixture();
  await service.saveSettings({
    ...service.snapshot.settings,
    favoriteIds: ['d1'],
    electricityPrice: 0.9,
    defaultHomeId: 'not-my-home',
  });
  await service.selectHome('2');
  assert.equal(service.snapshot.settings.favoriteIds.length, 0);
  await service.saveSettings({
    ...service.snapshot.settings,
    favoriteIds: ['d2'],
    electricityPrice: 0.3,
  });
  await service.selectHome('1');
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
  assert.equal(service.snapshot.settings.electricityPrice, 0.9);
  await service.activateAccount({ ...auth, userId: 'second-account' });
  assert.deepEqual(service.snapshot.settings.favoriteIds, []);
  assert.equal(service.snapshot.settings.defaultHomeId, '');
  await service.activateAccount(auth);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
  await service.selectHome('2');
  const restarted = new HomeService(
    store,
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await restarted.init(auth);
  assert.equal(restarted.snapshot.homeId, '2');
  assert.equal(restarted.snapshot.settings.electricityPrice, 0.3);
  assert.deepEqual(restarted.snapshot.settings.favoriteIds, ['d2']);
});

test(
  'background refresh persistence cannot overwrite a queued settings edit',
  { timeout: 3000 },
  async () => {
    const { service, store } = await fixture();
    service.snapshot.settings = { ...service.snapshot.settings, zoom: 1.1 };
    const started = deferred<void>(),
      release = deferred<void>();
    let delay = true;
    store.saveHandler = async (name) => {
      if (name === 'settings.json' && delay) {
        delay = false;
        started.resolve();
        await release.promise;
      }
    };
    const refresh = service.refresh();
    await started.promise;
    const edit = service.saveSettings({ ...service.snapshot.settings, electricityPrice: 0.78 });
    release.resolve();
    await Promise.all([refresh, edit]);
    assert.equal(service.snapshot.settings.electricityPrice, 0.78);
    assert.equal(
      (await store.read('settings.json', service.snapshot.settings)).electricityPrice,
      0.78,
    );
  },
);

test('a background refresh skips an unchanged settings write', async () => {
  const { service, store } = await fixture();
  let writes = 0;
  store.saveHandler = async (name) => {
    if (name === 'settings.json') writes++;
  };
  await service.refresh({ automatic: true });
  assert.equal(writes, 0);
});

test('queued settings edits preserve independent changes from both windows', async () => {
  const { service, store } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  store.saveHandler = async (name) => {
    if (name !== 'settings.json') return;
    started.resolve();
    await release.promise;
  };
  const base = service.snapshot.settings;
  const favorite = service.saveSettings({ ...base, favoriteIds: ['d1'] });
  await started.promise;
  const layout = service.saveSettings({ ...base, trayColumns: 1 });
  release.resolve();
  await Promise.all([favorite, layout]);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
  assert.equal(service.snapshot.settings.trayColumns, 1);
  const scope = JSON.stringify([auth.userId, '1']);
  await service.saveSettings({ ...base, zoom: 1.2 }, base, scope);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
  assert.equal(service.snapshot.settings.trayColumns, 1);
  assert.equal(service.snapshot.settings.zoom, 1.2);
  await service.selectHome('2');
  await assert.rejects(
    service.saveSettings({ ...base, zoom: 1.5 }, base, scope),
    /账号或家庭已切换/,
  );
});

test('repeated account/home transitions and network recovery keep catalogues and writes isolated', async () => {
  const { service, client } = await fixture();
  for (let round = 0; round < 120; round++) {
    const target = service.snapshot.homeId === '1' ? '2' : '1';
    const previous = structuredClone(service.snapshot);
    if (round % 4 === 0) {
      client.devicesHandler = async () => {
        throw new ProtocolError('offline', 'network');
      };
      await assert.rejects(service.selectHome(target));
      assert.equal(service.snapshot.homeId, previous.homeId);
      assert.deepEqual(service.snapshot.devices, previous.devices);
      client.devicesHandler = undefined;
    }
    await service.selectHome(target);
    assert.equal(service.snapshot.homeId, target);
    assert.deepEqual(
      service.snapshot.devices.map((d) => d.did),
      [target === '1' ? 'd1' : 'd2'],
    );
    if (round % 10 === 0) {
      const userId = service.snapshot.account?.id === auth.userId ? 'second-account' : auth.userId;
      await service.activateAccount({ ...auth, userId });
      assert.equal(service.snapshot.account?.id, userId);
      assert.equal(client.getSession()?.userId, userId);
    }
  }
  assert.equal(client.writes, 0);
});

test('slow catalogue refresh preserves preferences saved while the network request was pending', async () => {
  const { service, client } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  const list = client.listDevices.bind(client);
  client.devicesHandler = async (homeId) => {
    started.resolve();
    await release.promise;
    client.devicesHandler = undefined;
    return list(homeId);
  };
  const refresh = service.refresh();
  await started.promise;
  await service.saveSettings({
    ...service.snapshot.settings,
    theme: 'dark',
    electricityPrice: 0.81,
    favoriteIds: ['d1'],
  });
  release.resolve();
  await refresh;
  assert.equal(service.snapshot.settings.theme, 'dark');
  assert.equal(service.snapshot.settings.electricityPrice, 0.81);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['d1']);
});
