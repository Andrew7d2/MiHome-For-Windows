import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type { Snapshot, HistoryPoint } from '../shared/types';
import type {
  MijiaClient,
  AuthSession,
  CloudHome,
  CloudDevice,
  DeviceSpec,
  PropertyQuery,
  PropertyResult,
  CommandResult,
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
  userId: 'fixture-user',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: 9999999999999,
  saveTime: 0,
};
const homes: CloudHome[] = [
  {
    id: '1',
    uid: '123',
    name: '家庭一',
    dids: ['d1'],
    rooms: [{ id: '11', name: '客厅', dids: ['d1'] }],
  },
  {
    id: '2',
    uid: '123',
    name: '家庭二',
    dids: ['d2'],
    rooms: [{ id: '21', name: '卧室', dids: ['d2'] }],
  },
];
const properties: DeviceSpec['properties'] = [
  {
    key: '2.1',
    siid: 2,
    piid: 1,
    name: 'brightness',
    description: '亮度',
    service: 'light',
    serviceDescription: '灯',
    format: 'uint8',
    access: ['read', 'write'],
    range: [0, 100, 5],
  },
  {
    key: '4.1',
    siid: 4,
    piid: 1,
    name: 'electric-power',
    description: '功率',
    service: 'power-consumption',
    serviceDescription: '用电',
    format: 'float',
    access: ['read'],
    unit: 'watt',
  },
];

class MemoryStore extends Store {
  data = new Map<string, unknown>();
  writes: { name: string; data: unknown }[] = [];
  historyRead?: () => Promise<void>;
  constructor() {
    super('fixture-memory-only');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    if (name.startsWith('history-') && this.historyRead) await this.historyRead();
    return structuredClone((this.data.has(name) ? this.data.get(name) : fallback) as T);
  }
  override async save(name: string, data: unknown) {
    this.writes.push({ name, data: structuredClone(data) });
    this.data.set(name, structuredClone(data));
  }
}
class FakeClient {
  session: AuthSession | undefined;
  brightness = new Map([
    ['d1', 10],
    ['d2', 40],
  ]);
  reads = 0;
  writes = 0;
  readHandler?: (queries: PropertyQuery[]) => Promise<PropertyResult[]>;
  writeHandler?: (query: PropertyQuery, value: unknown) => Promise<CommandResult>;
  setSession(value?: AuthSession) {
    this.session = value;
  }
  getSession() {
    return this.session ? { ...this.session } : undefined;
  }
  accountKey() {
    return this.session?.userId || '';
  }
  cancelQrLogin() {}
  async beginQrLogin() {
    assert.equal(this.session, undefined);
    return {
      status: 'waiting' as const,
      loginUrl: 'https://account.xiaomi.com/pass/fixture-qr',
      expiresAt: Date.now() + 60000,
    };
  }
  async listHomes() {
    return structuredClone(homes);
  }
  async listDevices(homeId: string): Promise<CloudDevice[]> {
    const did = homeId === '1' ? 'd1' : 'd2';
    return [
      {
        did,
        name: `灯 ${did}`,
        model: 'fixture.light.test',
        online: true,
        homeId,
        roomName: homeId === '1' ? '客厅' : '卧室',
        shared: false,
      },
    ];
  }
  async getSpec(device: { model: string }): Promise<DeviceSpec> {
    return {
      model: device.model,
      specType: 'fixture-spec',
      description: '灯',
      properties: structuredClone(properties),
      actions: [],
    };
  }
  current(queries: PropertyQuery[]): PropertyResult[] {
    return queries.map((q) => ({
      ...q,
      code: 0,
      value: q.siid === 2 ? this.brightness.get(q.did)! : 12,
    }));
  }
  async readProperties(queries: PropertyQuery[]) {
    this.reads++;
    return this.readHandler ? this.readHandler(queries) : this.current(queries);
  }
  async writeProperty(query: PropertyQuery, value: unknown) {
    this.writes++;
    if (this.writeHandler) return this.writeHandler(query, value);
    this.brightness.set(query.did, Number(value));
    return { status: 'confirmed', code: 0 } as CommandResult;
  }
  async listScenes() {
    return [];
  }
}
async function fixture() {
  const client = new FakeClient(),
    store = new MemoryStore(),
    emitted: Snapshot[] = [],
    saved: (AuthSession | undefined)[] = [];
  const service = new HomeService(
    store,
    (s) => emitted.push(s),
    async (s) => {
      saved.push(s);
    },
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  assert.equal(service.snapshot.homeId, '1');
  assert.equal(service.snapshot.devices[0].properties[0].value, 10);
  return { client, store, emitted, saved, service };
}

test('property confirmation only reads the changed property and preserves other readings', async () => {
  const { client, service } = await fixture();
  const before = structuredClone(service.snapshot.devices[0].properties.slice(1));
  client.readHandler = async (queries) => {
    assert.deepEqual(queries, [{ did: 'd1', siid: 2, piid: 1 }]);
    return client.current(queries);
  };
  const device = await service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 25 });
  assert.equal(device.properties[0].value, 25);
  assert.deepEqual(device.properties.slice(1), before);
});

test('lightweight state sync publishes external changes without refreshing the home catalogue', async () => {
  const { client, service } = await fixture();
  const lastSync = service.snapshot.lastSync;
  client.listHomes = async () => {
    throw new Error('must not refresh homes');
  };
  client.brightness.set('d1', 55);
  await service.syncDeviceStates();
  assert.equal(service.snapshot.devices[0].properties[0].value, 55);
  assert.equal(service.snapshot.lastSync, lastSync);
  const reads = client.reads;
  await service.syncDeviceStates();
  assert.equal(client.reads, reads);
});

test('catalogue refresh preserves confirmed properties while device reads are pending', async () => {
  const { client, service, emitted } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    started.resolve();
    await release.promise;
    return client.current(queries);
  };
  const before = emitted.length;
  const refresh = service.refresh();
  await started.promise;
  const during = emitted.slice(before);
  assert.ok(during.length > 0);
  assert.ok(during.every((snapshot) => snapshot.devices[0].properties[0].status === 'ok'));
  assert.equal(service.snapshot.devices[0].properties[0].value, 10);
  release.resolve();
  await refresh;
  assert.equal(service.snapshot.devices[0].properties[0].status, 'ok');
  assert.equal(client.writes, 0);
});

async function speakerFixture(confirm = true, withStateProperty = true) {
  const client = new FakeClient();
  const list = client.listDevices.bind(client);
  client.listDevices = async (homeId) =>
    (await list(homeId)).map((d) => ({ ...d, model: 'xiaomi.wifispeaker.oh2p' }));
  client.getSpec = async ({ model }) => ({
    model,
    specType: 'fixture-speaker',
    description: '音箱',
    actions: [
      {
        siid: 3,
        aiid: 2,
        name: 'play',
        description: '播放',
        service: 'play-control',
        serviceDescription: '播放控制',
        in: [],
        out: [],
      },
      {
        siid: 3,
        aiid: 3,
        name: 'pause',
        description: '暂停',
        service: 'play-control',
        serviceDescription: '播放控制',
        in: [],
        out: [],
      },
    ],
    properties: withStateProperty
      ? [
          {
            key: '3.1',
            siid: 3,
            piid: 1,
            name: 'playing-state',
            description: '播放状态',
            service: 'play-control',
            serviceDescription: '播放控制',
            format: 'uint8',
            access: ['read'],
            values: [
              { value: 1, description: '播放中' },
              { value: 0, description: 'Stop' },
              { value: 2, description: 'Pause' },
            ],
          },
        ]
      : [],
  });
  let state = 1,
    target = 1,
    reads = 0,
    commands = 0;
  Object.assign(client, {
    runAction: async (query: { aiid: number }) => {
      commands++;
      target = query.aiid === 2 ? 1 : 2;
      reads = 0;
      return { status: 'confirmed', code: 0 };
    },
  });
  client.readHandler = async (queries) => {
    if (confirm && ++reads >= 2) state = target;
    return queries.map((q) => ({ ...q, code: 0, value: state, updatedAt: Date.now() - 86400000 }));
  };
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  return { service, client, count: () => commands };
}

test('speaker play-pause waits for delayed readback without resending commands and remains usable on the next click', async () => {
  const { service, count } = await speakerFixture();
  const { speakerPlaying } = await import('../shared/speaker');
  assert.equal(speakerPlaying(await service.invokeAction('d1', 3, 3, [])), false);
  assert.equal(speakerPlaying(await service.invokeAction('d1', 3, 2, [])), true);
  assert.equal(count(), 2);
});

test('unconfirmed speaker command reports uncertainty and clears the stale toggle instead of inventing success', async () => {
  const { service, count } = await speakerFixture(false);
  await assert.rejects(service.invokeAction('d1', 3, 3, []), /播放状态尚未确认/);
  assert.equal(count(), 1);
  assert.equal(service.snapshot.devices[0].properties[0].status, 'stale');
});

test('speaker volume confirmation uses player volume when MIOT is stale', async () => {
  const client = new FakeClient();
  const list = client.listDevices.bind(client);
  client.listDevices = async (homeId) =>
    (await list(homeId)).map((device) => ({ ...device, model: 'xiaomi.wifispeaker.oh2p' }));
  client.getSpec = async ({ model }) => ({
    model,
    specType: 'speaker',
    description: '音箱',
    actions: [],
    properties: [
      {
        key: '2.1',
        siid: 2,
        piid: 1,
        name: 'volume',
        description: '音量',
        service: 'speaker',
        serviceDescription: '音箱',
        format: 'uint8',
        access: ['read', 'write'],
        range: [0, 100, 1],
      },
    ],
  });
  Object.assign(client, { getSpeakerState: async () => ({ status: 1, volume: 17 }) });
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  client.readHandler = async (queries) =>
    queries.map((query) => ({ ...query, code: 0, value: 10 }));
  const device = await service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 17 });
  assert.equal(device.properties[0].value, 17);
  assert.equal(client.writes, 1);
});

test('dedicated player status takes precedence over lagging MIOT and commands are sent once on the dedicated channel', async () => {
  const { service, client, count } = await speakerFixture(false);
  let status = 1;
  const actions: string[] = [];
  Object.assign(client, {
    getSpeakerState: async () => ({ status, volume: 17 }),
    controlSpeaker: async (_did: string, action: string) => {
      actions.push(action);
      status = action === 'play' ? 1 : 2;
    },
  });
  const { speakerPlaying } = await import('../shared/speaker');
  assert.equal(speakerPlaying(await service.invokeAction('d1', 3, 3, [])), false);
  assert.equal(speakerPlaying(await service.invokeAction('d1', 3, 2, [])), true);
  assert.deepEqual(actions, ['pause', 'play']);
  assert.equal(count(), 0);
});

test('dedicated play-pause confirms on speakers with no MIoT playback enum', async () => {
  const { service, client, count } = await speakerFixture(false, false);
  let status = 1;
  const commands: string[] = [];
  Object.assign(client, {
    getSpeakerState: async () => ({
      status,
      track: { title: '手机上播放的歌曲', artist: '' },
    }),
    controlSpeaker: async (_did: string, action: string) => {
      commands.push(action);
      status = action === 'play' ? 1 : 3;
    },
  });
  const { speakerPlaying } = await import('../shared/speaker');
  assert.equal(speakerPlaying(await service.getDevice('d1')), true);
  assert.equal(speakerPlaying(await service.invokeAction('d1', 3, 3, [])), false);
  assert.equal(speakerPlaying(await service.invokeAction('d1', 3, 2, [])), true);
  assert.deepEqual(commands, ['pause', 'play']);
  assert.equal(count(), 0);
});

test('speaker song metadata updates with the track and clears instead of retaining an old song', async () => {
  const { service, client } = await speakerFixture(false);
  let state: { status: number; track?: { title: string; artist: string } } = {
    status: 1,
    track: { title: '第一首', artist: '第一位歌手' },
  };
  Object.assign(client, { getSpeakerState: async () => state });
  const first = await service.getDevice('d1');
  assert.deepEqual(first.nowPlaying, {
    title: '第一首',
    artist: '第一位歌手',
    updatedAt: first.nowPlaying!.updatedAt,
    stale: false,
  });
  state = { status: 1, track: { title: '第二首', artist: '第二位歌手' } };
  assert.equal((await service.getDevice('d1')).nowPlaying?.title, '第二首');
  state = { status: 1 };
  assert.equal((await service.getDevice('d1')).nowPlaying, undefined);
  state = { status: 2, track: { title: '暂停的歌曲', artist: '歌手' } };
  assert.equal((await service.getDevice('d1')).nowPlaying?.title, '暂停的歌曲');
  state = { status: 0 };
  assert.equal((await service.getDevice('d1')).nowPlaying, undefined);
});

test('speaker read failures retain last song as stale with its original timestamp then recover', async () => {
  const { service, client } = await speakerFixture(false);
  let fail = false;
  Object.assign(client, {
    getSpeakerState: async () => {
      if (fail) throw new Error('temporary speaker outage');
      return { status: 1, track: { title: '当前歌曲', artist: '当前歌手' } };
    },
  });
  const first = await service.getDevice('d1');
  assert.equal(first.nowPlaying?.stale, false);
  fail = true;
  const cached = await service.getDevice('d1');
  assert.deepEqual(cached.nowPlaying, { ...first.nowPlaying!, stale: true });
  assert.equal(cached.properties.find((p) => p.name === 'playing-state')?.status, 'stale');
  fail = false;
  const recovered = await service.getDevice('d1');
  assert.equal(recovered.nowPlaying?.title, '当前歌曲');
  assert.equal(recovered.nowPlaying?.stale, false);
  assert.equal(recovered.properties.find((p) => p.name === 'playing-state')?.status, 'ok');
});

test('catalogue refresh keeps speaker song visible as stale until its pending status read completes', async () => {
  const { service, client } = await speakerFixture(false);
  const pending = deferred<void>(),
    release = deferred<void>();
  let delay = false;
  Object.assign(client, {
    getSpeakerState: async () => {
      if (delay) {
        pending.resolve();
        await release.promise;
      }
      return { status: 1, track: { title: '刷新中的歌曲', artist: '歌手' } };
    },
  });
  const first = await service.getDevice('d1');
  delay = true;
  const refresh = service.refresh();
  await pending.promise;
  assert.deepEqual(service.snapshot.devices[0].nowPlaying, { ...first.nowPlaying!, stale: true });
  release.resolve();
  await refresh;
  assert.equal(service.snapshot.devices[0].nowPlaying?.title, '刷新中的歌曲');
  assert.equal(service.snapshot.devices[0].nowPlaying?.stale, false);
});

test('Offline wireless switches still read battery telemetry without controlling the device', async () => {
  const client = new FakeClient();
  client.listDevices = async (homeId) => [
    {
      did: homeId === '1' ? 'd1' : 'd2',
      name: '无线开关',
      model: 'lumi.sensor_switch.aq2',
      online: false,
      homeId,
      roomName: '客厅',
      shared: false,
    },
  ];
  client.getSpec = async (device) => ({
    model: device.model,
    specType: 'fixture-battery',
    description: '无线开关',
    properties: [
      ...structuredClone(properties).map((p) => ({
        ...p,
        service: 'switch',
        serviceDescription: '开关',
      })),
      {
        ...properties[0],
        key: '3.1',
        siid: 3,
        piid: 1,
        name: 'battery-level',
        description: '电池电量',
        service: 'battery',
        access: ['read'],
        unit: 'percentage',
        range: [0, 100, 1],
      },
    ],
    actions: [],
  });
  client.readHandler = async (queries) => {
    assert.ok(queries.length && queries.every((q) => q.siid === 3 && q.piid === 1));
    return queries.map((q) => ({ ...q, code: 0, value: 80 }));
  };
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  const device = service.snapshot.devices[0];
  assert.equal(device.online, false);
  assert.equal(device.kind, 'switch');
  assert.equal(device.properties.find((p) => p.name === 'battery-level')?.value, 80);
  assert.equal(client.writes, 0);
  assert.equal(device.properties.find((p) => p.name === 'brightness')?.status, 'unavailable');
});

test('demo mode clears live credentials and returning from demo requires login', async () => {
  const { service, client, saved } = await fixture();
  await service.setDemo(true);
  assert.equal(client.getSession(), undefined);
  assert.equal(saved.at(-1), undefined);
  assert.equal(service.snapshot.mode, 'demo');
  await service.setDemo(false);
  assert.equal(service.snapshot.mode, 'disconnected');
  assert.equal(service.snapshot.account, null);
  assert.deepEqual(service.snapshot.devices, []);
});
test('reconnecting starts a fresh QR challenge instead of reusing the old account', async () => {
  const { service, client, saved } = await fixture();
  const qr = await service.loginStart();
  assert.ok('id' in qr);
  assert.ok(qr.image.startsWith('data:image/png;base64,'));
  assert.equal(client.getSession(), undefined);
  assert.equal(saved.at(-1), undefined);
  assert.equal(service.snapshot.mode, 'disconnected');
  assert.equal(service.snapshot.account, null);
  assert.ok(qr.id);
});

test(
  'a delayed device read cannot overwrite the newly selected home',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    const started = deferred<void>(),
      release = deferred<void>();
    client.readHandler = async (queries) => {
      if (queries[0].did === 'd1') {
        started.resolve();
        await release.promise;
      }
      return client.current(queries);
    };
    const stale = service.getDevice('d1');
    const rejected = assert.rejects(stale, /家庭已切换/);
    await started.promise;
    await service.selectHome('2');
    await service.refresh({ automatic: true });
    release.resolve();
    await rejected;
    assert.equal(service.snapshot.homeId, '2');
    assert.deepEqual(
      service.snapshot.devices.map((d) => d.did),
      ['d2'],
    );
    assert.equal(service.snapshot.devices[0].properties[0].value, 40);
  },
);
test(
  'a queued write is cancelled after a home switch before it can reach the cloud',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    const started = deferred<void>(),
      release = deferred<void>();
    client.writeHandler = async () => {
      started.resolve();
      await release.promise;
      return { status: 'confirmed', code: 0 };
    };
    const first = service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 25 });
    const firstRejected = assert.rejects(first, /家庭已切换/);
    await started.promise;
    const queued = service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 30 });
    const queuedRejected = assert.rejects(queued, /家庭已切换/);
    await service.selectHome('2');
    release.resolve();
    await Promise.all([firstRejected, queuedRejected]);
    assert.equal(client.writes, 1);
    assert.equal(service.snapshot.devices[0].did, 'd2');
  },
);
test(
  'reads and writes for the same device are serialized and readback cannot deadlock',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    const events: string[] = [];
    const reading = deferred<void>(),
      releaseRead = deferred<void>(),
      writing = deferred<void>(),
      releaseWrite = deferred<void>();
    let first = true;
    client.readHandler = async (queries) => {
      events.push('read-start');
      if (first) {
        first = false;
        reading.resolve();
        await releaseRead.promise;
      }
      events.push('read-end');
      return client.current(queries);
    };
    client.writeHandler = async (query, value) => {
      events.push('write-start');
      writing.resolve();
      await releaseWrite.promise;
      client.brightness.set(query.did, Number(value));
      events.push('write-end');
      return { status: 'confirmed', code: 0 };
    };
    const initialRead = service.getDevice('d1');
    await reading.promise;
    const write = service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 25 });
    await Promise.resolve();
    assert.equal(client.writes, 0);
    releaseRead.resolve();
    await initialRead;
    await writing.promise;
    const trailingRead = service.getDevice('d1');
    await Promise.resolve();
    assert.deepEqual(events, ['read-start', 'read-end', 'write-start']);
    releaseWrite.resolve();
    const [afterWrite, afterRead] = await Promise.all([write, trailingRead]);
    assert.equal(afterWrite.properties[0].value, 25);
    assert.equal(afterRead.properties[0].value, 25);
    assert.deepEqual(events, [
      'read-start',
      'read-end',
      'write-start',
      'write-end',
      'read-start',
      'read-end',
      'read-start',
      'read-end',
    ]);
  },
);
test(
  'an accepted write with mismatching readback keeps the actual value and reports uncertainty',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    client.writeHandler = async () => ({ status: 'accepted', code: 1 });
    const before = client.reads;
    await assert.rejects(
      service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 25 }),
      /尚未回读确认/,
    );
    assert.equal(client.writes, 1);
    assert.equal(client.reads - before, 3);
    assert.equal(service.snapshot.devices[0].properties[0].value, 10);
  },
);
test(
  'logout rejects a queued write and clears displayed live state',
  { timeout: 5000 },
  async () => {
    const { client, service, saved } = await fixture();
    const started = deferred<void>(),
      release = deferred<void>();
    client.writeHandler = async () => {
      started.resolve();
      await release.promise;
      return { status: 'accepted', code: 1 };
    };
    const first = service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 25 });
    const a = assert.rejects(first, /家庭已切换/);
    await started.promise;
    const second = service.setProperty({ did: 'd1', siid: 2, piid: 1, value: 30 });
    const b = assert.rejects(second, /家庭已切换/);
    await service.logout();
    release.resolve();
    await Promise.all([a, b]);
    assert.equal(client.writes, 1);
    assert.equal(service.snapshot.mode, 'disconnected');
    assert.equal(service.snapshot.account, null);
    assert.equal(saved.at(-1), undefined);
  },
);
test(
  'a delayed history read is discarded after logout, preserving the account/home namespace',
  { timeout: 5000 },
  async () => {
    const { client, store, service } = await fixture();
    const historyName = `history-${store.scope(auth.userId, '1')}.json`;
    assert.ok(
      (store.data.get(historyName) as HistoryPoint[]).some(
        (p) => p.did === 'd1' && p.key === 'power',
      ),
    );
    const before = store.writes.filter((w) => w.name.startsWith('history-')).length;
    client.readHandler = async (queries) =>
      client.current(queries).map((row) => ({ ...row, value: row.siid === 4 ? 13 : row.value }));
    const started = deferred<void>(),
      release = deferred<void>();
    store.historyRead = async () => {
      started.resolve();
      await release.promise;
    };
    const refresh = service.refresh();
    await started.promise;
    await service.logout();
    release.resolve();
    await refresh;
    assert.equal(store.writes.filter((w) => w.name.startsWith('history-')).length, before);
    assert.equal(service.snapshot.mode, 'disconnected');
    assert.equal(client.getSession(), undefined);
  },
);
test('history is isolated between two homes for the same account', async () => {
  const { store, service } = await fixture();
  await service.selectHome('2');
  await service.refresh({ automatic: true });
  const first = store.data.get(`history-${store.scope(auth.userId, '1')}.json`) as HistoryPoint[];
  const second = store.data.get(`history-${store.scope(auth.userId, '2')}.json`) as HistoryPoint[];
  assert.ok(first.length);
  assert.ok(second.length);
  assert.ok(first.every((p) => p.did === 'd1'));
  assert.ok(second.every((p) => p.did === 'd2'));
  assert.ok((await service.history(1)).every((p) => p.did === 'd2'));
});

test('daily energy results are discarded when the household changes during a cloud read', async () => {
  const { client, service } = await fixture();
  const list = client.listDevices.bind(client);
  client.listDevices = async (homeId) =>
    (await list(homeId)).map((device) => ({ ...device, model: 'cuco.plug.v3' }));
  await service.refresh();
  const started = deferred<void>();
  const rows = deferred<{ at: number; kwh: number }[]>();
  Object.assign(client, {
    async getEnergyHistory() {
      started.resolve();
      return rows.promise;
    },
  });
  const pending = service.energyHistory(40);
  await started.promise;
  await service.selectHome('2');
  rows.resolve([{ at: Date.now() - 1000, kwh: 1 }]);
  assert.deepEqual(await pending, []);
  const current = await service.energyHistory(40);
  assert.ok(current.length > 0);
  assert.ok(current.every((point) => point.did === 'd2'));
  assert.equal(client.writes, 0);
});

test('daily energy rejects invalid ranges and disconnected reads remain empty', async () => {
  const { client, service } = await fixture();
  for (const days of [0, 401, 1.2, NaN, Infinity])
    await assert.rejects(service.energyHistory(days));
  await service.logout();
  assert.deepEqual(await service.energyHistory(40), []);
  assert.equal(client.writes, 0);
});

test(
  'manual refreshes during a long automatic sync share one genuinely new follow-up round',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    const started = deferred<void>(),
      release = deferred<void>();
    let calls = 0;
    client.readHandler = async (queries) => {
      const call = ++calls;
      if (call === 1) {
        started.resolve();
        await release.promise;
      }
      return client
        .current(queries)
        .map((row) => ({ ...row, value: row.siid === 2 ? (call === 1 ? 10 : 45) : row.value }));
    };
    const first = service.refresh({ automatic: true });
    await started.promise;
    const manual = Array.from({ length: 25 }, () => service.refresh());
    const automatic = Array.from({ length: 10 }, () => service.refresh({ automatic: true }));
    release.resolve();
    const results = await Promise.all(manual);
    await Promise.all([first, ...automatic]);
    assert.equal(calls, 2);
    assert.ok(results.every((result) => result.devices[0].properties[0].value === 45));
  },
);

test(
  'queued refresh recovers from a failed active round and is discarded after logout',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    const started = deferred<void>(),
      release = deferred<void>();
    const homes = client.listHomes.bind(client);
    let calls = 0;
    client.listHomes = async () => {
      if (++calls === 1) {
        started.resolve();
        await release.promise;
        throw new Error('temporary');
      }
      return homes();
    };
    const failed = service.refresh();
    const rejected = assert.rejects(failed, /temporary/);
    await started.promise;
    const queued = service.refresh();
    release.resolve();
    assert.equal((await queued).mode, 'live');
    await rejected;
    assert.equal(calls, 2);

    const pending = deferred<void>(),
      finish = deferred<void>();
    client.listHomes = async () => {
      pending.resolve();
      await finish.promise;
      return homes();
    };
    const active = service.refresh();
    await pending.promise;
    const stale = service.refresh();
    await service.logout();
    finish.resolve();
    assert.equal((await stale).mode, 'disconnected');
    await active;
    assert.equal(service.snapshot.account, null);
  },
);

test('unchanged gateway samples do not reread or rewrite the entire history', async () => {
  const { client, store, service } = await fixture();
  const at = Date.now() - 1000;
  client.readHandler = async (queries) =>
    client.current(queries).map((row) => ({ ...row, updatedAt: at }));
  await service.refresh();
  const writes = store.writes.filter((write) => write.name.startsWith('history-')).length;
  let reads = 0;
  store.historyRead = async () => {
    reads++;
  };
  await service.refresh();
  await service.refresh();
  assert.equal(reads, 0);
  assert.equal(store.writes.filter((write) => write.name.startsWith('history-')).length, writes);
  assert.equal(client.writes, 0);
});

test('startup resets only invalid settings and strict save still rejects them', async () => {
  const store = new MemoryStore(),
    client = new FakeClient();
  const scope = JSON.stringify(['fixture-user', '1']);
  store.data.set('settings.json', {
    zoom: 200,
    favoriteIds: ['kept'],
    traySceneIds: { [scope]: ['scene'] },
    electricityPrice: 0.88,
    refreshSeconds: 900,
  });
  const service = new HomeService(
    store,
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init();
  assert.equal(service.snapshot.settings.zoom, 1);
  assert.equal(service.snapshot.settings.electricityPrice, 0.88);
  assert.equal(service.snapshot.settings.refreshSeconds, 900);
  assert.deepEqual(service.snapshot.settings.favoriteIds, ['kept']);
  assert.deepEqual(service.snapshot.settings.traySceneIds[scope], ['scene']);
  assert.equal(service.snapshot.settingsWarnings?.length, 1);
  await assert.rejects(service.saveSettings({ zoom: 200 }));
  assert.equal(store.writes.length, 0);
  await service.saveSettings(service.snapshot.settings);
  assert.deepEqual(service.snapshot.settingsWarnings, []);
});

test('offline devices without published battery readings do not poll properties on every sync', async () => {
  const client = new FakeClient();
  const list = client.listDevices.bind(client),
    spec = client.getSpec.bind(client);
  client.listDevices = async (homeId) =>
    (await list(homeId)).map((device) => ({ ...device, online: false }));
  let specCalls = 0;
  client.getSpec = async (device) => {
    specCalls++;
    return spec(device);
  };
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  await service.refresh();
  await service.refresh();
  assert.equal(specCalls, 1);
  assert.equal(client.reads, 0);
  assert.equal(client.writes, 0);
});

test(
  'a manual click during the queued follow-up requests another round without parallel refreshes',
  { timeout: 5000 },
  async () => {
    const { client, service } = await fixture();
    const firstStarted = deferred<void>(),
      secondStarted = deferred<void>();
    const releaseFirst = deferred<void>(),
      releaseSecond = deferred<void>();
    let calls = 0,
      active = 0,
      peak = 0;
    client.readHandler = async (queries) => {
      const call = ++calls;
      peak = Math.max(peak, ++active);
      if (call === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
      }
      if (call === 2) {
        secondStarted.resolve();
        await releaseSecond.promise;
      }
      active--;
      return client
        .current(queries)
        .map((row) => ({ ...row, value: row.siid === 2 ? call * 5 : row.value }));
    };
    const initial = service.refresh({ automatic: true });
    await firstStarted.promise;
    const firstWave = Array.from({ length: 12 }, () => service.refresh());
    releaseFirst.resolve();
    await secondStarted.promise;
    const secondWave = Array.from({ length: 12 }, () => service.refresh());
    const autos = Array.from({ length: 12 }, () => service.refresh({ automatic: true }));
    releaseSecond.resolve();
    const results = await Promise.all(secondWave);
    await Promise.all([initial, ...firstWave, ...autos]);
    assert.equal(calls, 3);
    assert.equal(peak, 1);
    assert.ok(results.every((result) => result.devices[0].properties[0].value === 15));
  },
);
