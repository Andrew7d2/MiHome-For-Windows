import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type { CameraLens, Snapshot } from '../shared/types';
import type {
  AuthSession,
  CloudDevice,
  CloudHome,
  DeviceSpec,
  MijiaClient,
  PropertyQuery,
  PropertyResult,
} from '../electron/protocol';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const auth: AuthSession = {
  userId: 'security-user',
  cUserId: 'security-cuid',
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
    dids: ['camera-1', 'light-1'],
    rooms: [{ id: '11', name: '客厅', dids: ['camera-1', 'light-1'] }],
  },
  {
    id: '2',
    uid: '123',
    name: '家庭二',
    dids: ['camera-2'],
    rooms: [{ id: '21', name: '庭院', dids: ['camera-2'] }],
  },
];

class MemoryStore extends Store {
  data = new Map<string, unknown>();
  writes: { name: string; value: unknown }[] = [];
  constructor() {
    super('security-fixture-memory-only');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.has(name) ? this.data.get(name) : fallback) as T);
  }
  override async save(name: string, value: unknown) {
    this.writes.push({ name, value: structuredClone(value) });
    this.data.set(name, structuredClone(value));
  }
}

class CameraClient {
  session?: AuthSession;
  devices: CloudDevice[] = [
    {
      did: 'camera-1',
      name: '客厅摄像头',
      model: 'chuangmi.camera.81ac1',
      online: true,
      homeId: '1',
      roomName: '客厅',
      shared: false,
    },
    {
      did: 'light-1',
      name: '客厅灯',
      model: 'fixture.light.test',
      online: true,
      homeId: '1',
      roomName: '客厅',
      shared: false,
    },
    {
      did: 'camera-2',
      name: '庭院摄像头',
      model: 'isa.camera.cw501d',
      online: true,
      homeId: '2',
      roomName: '庭院',
      shared: false,
    },
  ];
  power = new Map([
    ['camera-1', true],
    ['camera-2', false],
    ['light-1', true],
  ]);
  queries: PropertyQuery[][] = [];
  homeReads = 0;
  deviceReads: string[] = [];
  specReads: string[] = [];
  lensPower = new Map([
    [19, true],
    [20, true],
  ]);
  commands: unknown[] = [];
  negotiations: { did: string; homeId: string; quality: 'sd' | 'hd'; lens: CameraLens }[] = [];
  readHandler?: (queries: PropertyQuery[]) => Promise<PropertyResult[]>;
  sourceHandler?: () => Promise<string>;
  setSession(session?: AuthSession) {
    this.session = session;
  }
  getSession() {
    return this.session ? { ...this.session } : undefined;
  }
  async listHomes() {
    this.homeReads++;
    return structuredClone(homes);
  }
  async listDevices(homeId: string) {
    this.deviceReads.push(homeId);
    return structuredClone(this.devices.filter((device) => device.homeId === homeId));
  }
  async listScenes() {
    return [];
  }
  async getSpec({ model }: { model: string }): Promise<DeviceSpec> {
    this.specReads.push(model);
    const camera = model.includes('.camera.');
    const service = camera ? 'camera-control' : 'light';
    return {
      model,
      specType: `fixture-${model}`,
      description: camera ? '摄像头' : '灯',
      properties: [
        {
          key: '2.1',
          siid: 2,
          piid: 1,
          name: 'on',
          description: '开关',
          service,
          serviceDescription: camera ? '摄像机控制' : '灯',
          format: 'bool',
          access: ['read', 'write', 'notify'],
        },
        ...(model === 'isa.camera.cw501d'
          ? [19, 20].map((siid) => ({
              key: `${siid}.1`,
              siid,
              piid: 1,
              name: 'on',
              description: '镜头开关',
              service: 'camera-control',
              serviceDescription: '镜头控制',
              format: 'bool',
              access: ['read', 'write'],
            }))
          : []),
        ...(camera
          ? [
              {
                key: '16.9',
                siid: 16,
                piid: 9,
                name: 'clock-key',
                description: '密钥',
                service: 'family-guard',
                serviceDescription: '家庭守护',
                format: 'string',
                access: ['read'],
              },
              {
                key: '3.1',
                siid: 3,
                piid: 1,
                name: 'on',
                description: '指示灯',
                service: 'indicator-light',
                serviceDescription: '指示灯',
                format: 'bool',
                access: ['read', 'write', 'notify'],
              },
            ]
          : []),
      ],
      actions: camera
        ? ['start-p2p-stream', 'stop-stream'].map((name, index) => ({
            siid: model.startsWith('isa.') ? 7 : 9,
            aiid: index + 1,
            name,
            description: name,
            service: 'p2p-stream',
            serviceDescription: 'P2P视频流',
            in: [],
            out: [],
          }))
        : [],
    };
  }
  current(queries: PropertyQuery[]): PropertyResult[] {
    return queries.map((query) => ({
      ...query,
      code: 0,
      value:
        query.siid === 2 ? this.power.get(query.did)! : (this.lensPower.get(query.siid) ?? true),
      updatedAt: Date.now(),
    }));
  }
  async readProperties(queries: PropertyQuery[]) {
    this.queries.push(structuredClone(queries));
    return this.readHandler ? this.readHandler(queries) : this.current(queries);
  }
  async writeProperty(...args: unknown[]) {
    this.commands.push(args);
    throw new Error('Unexpected property write');
  }
  async runAction(...args: unknown[]) {
    this.commands.push(args);
    throw new Error('Unexpected action');
  }
  async getCameraSource(did: string, homeId: string, quality: 'sd' | 'hd', lens: CameraLens) {
    this.negotiations.push({ did, homeId, quality, lens });
    return this.sourceHandler ? this.sourceHandler() : 'fixture-camera-source';
  }
  getCameraNetworkAddress(did: string, homeId: string) {
    assert.equal(homeId, this.devices.find((device) => device.did === did)?.homeId);
    return '192.168.1.8';
  }
}

async function fixture() {
  const client = new CameraClient(),
    store = new MemoryStore(),
    emitted: Snapshot[] = [];
  const service = new HomeService(
    store,
    (snapshot) => emitted.push(snapshot),
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  assert.equal(service.snapshot.homeId, '1');
  return { client, store, emitted, service };
}

test('security list reads cameras across homes without switching, starting streams or writing', async () => {
  const { client, store, emitted, service } = await fixture();
  const before = structuredClone(service.snapshot);
  const readStart = client.queries.length,
    savedStart = store.writes.length,
    emittedStart = emitted.length;
  const cameras = await service.securityCameras();
  assert.deepEqual(
    cameras.map((device) => ({
      did: device.did,
      homeId: device.homeId,
      homeName: device.homeName,
      value: device.properties.find((property) => property.key === '2.1')?.value,
    })),
    [
      { did: 'camera-1', homeId: '1', homeName: '家庭一', value: true },
      { did: 'camera-2', homeId: '2', homeName: '家庭二', value: false },
    ],
  );
  assert.ok(cameras.every((device) => device.kind === 'camera'));
  assert.deepEqual(service.snapshot, { ...before, securityFailures: [] });
  assert.equal(store.writes.length, savedStart);
  assert.equal(emitted.length, emittedStart + 1);
  assert.ok(
    client.queries
      .slice(readStart)
      .flat()
      .every((query) => query.siid === 2 && query.piid === 1),
    'Listing reads only the camera power state',
  );
  assert.deepEqual(client.commands, []);
  assert.deepEqual(client.negotiations, []);
});

test('camera credentials never enter public device metadata or property queries', async () => {
  const { client, service } = await fixture();
  const camera = await service.getDevice('camera-1');
  const list = await service.securityCameras();
  assert.ok(!JSON.stringify([camera, list, service.snapshot]).includes('clock-key'));
  assert.ok(client.queries.flat().every((query) => query.siid !== 16));
  assert.ok(
    (await client.getSpec({ model: camera.model })).properties.some((p) => p.name === 'clock-key'),
  );
});

test('network authorization address is main-only and limited to a current authorized camera', async () => {
  const { service } = await fixture();
  assert.equal(service.cameraNetworkAddress('camera-1'), '192.168.1.8');
  assert.equal(service.cameraNetworkAddress('camera-1', 'remove'), '');
  for (const did of ['camera-2', 'light-1', 'removed-camera'])
    assert.throws(() => service.cameraNetworkAddress(did), /摄像头|家庭/);
  await service.setDemo(true);
  assert.throws(() => service.cameraNetworkAddress('camera-1'), /演示|登录|连接/);
});

test('security list retains offline and temporarily unreadable cameras', async () => {
  const { client, service } = await fixture();
  client.devices.find((device) => device.did === 'camera-2')!.online = false;
  client.readHandler = async () => {
    throw new Error('Fixture reading unavailable');
  };
  const cameras = await service.securityCameras();
  assert.equal(cameras.length, 2);
  assert.equal(cameras.find((device) => device.did === 'camera-2')?.online, false);
  assert.ok(
    cameras.every(
      (device) => device.properties.find((property) => property.key === '2.1')?.status !== 'ok',
    ),
  );
  assert.deepEqual(client.negotiations, []);
  assert.deepEqual(client.commands, []);
});

test('camera source negotiates only after a new confirmed camera power read', async () => {
  const { client, service } = await fixture();
  const beforeReads = client.queries.length;
  assert.equal(await service.cameraSource('camera-1', 'hd'), 'fixture-camera-source');
  assert.ok(client.queries.length > beforeReads);
  assert.deepEqual(client.negotiations, [
    { did: 'camera-1', homeId: '1', quality: 'hd', lens: 'primary' },
  ]);
  assert.deepEqual(client.commands, []);
});

test('camera source refuses sleeping power even when the indicator remains on', async () => {
  const { client, service } = await fixture();
  client.power.set('camera-1', false);
  await assert.rejects(service.cameraSource('camera-1', 'sd'), /休眠/);
  assert.equal(
    service.snapshot.devices
      .find((device) => device.did === 'camera-1')
      ?.properties.find((property) => property.key === '3.1')?.value,
    true,
  );
  assert.deepEqual(client.negotiations, []);
  assert.deepEqual(client.commands, []);
});

test('security cards view authorized households without changing the current home', async () => {
  const { client, service } = await fixture();
  client.power.set('camera-2', true);
  const selected = service.snapshot.homeId;
  assert.equal(
    await service.cameraSource('camera-2', 'hd', 'primary', '2'),
    'fixture-camera-source',
  );
  assert.equal(service.snapshot.homeId, selected);
  assert.deepEqual(client.negotiations, [
    { did: 'camera-2', homeId: '2', quality: 'hd', lens: 'primary' },
  ]);
  await assert.rejects(service.cameraSource('camera-2', 'hd', 'primary', 'unknown-home'), /家庭/);
  await assert.rejects(service.cameraSource('camera-1', 'hd', 'primary', '2'), /摄像头|不存在/);
});

test('cached, missing or malformed power cannot authorize camera negotiation', async (context) => {
  for (const condition of ['failed', 'missing', 'malformed'] as const) {
    await context.test(condition, async () => {
      const { client, service } = await fixture();
      client.readHandler = async (queries) => {
        if (condition === 'failed') throw new Error('Fixture read failure');
        return client.current(queries).map((row) =>
          row.siid === 2
            ? {
                ...row,
                ...(condition === 'missing' ? { code: -1, value: undefined } : { value: 'true' }),
              }
            : row,
        );
      };
      await assert.rejects(service.cameraSource('camera-1', 'sd'), /确认摄像头状态/);
      assert.deepEqual(client.negotiations, []);
      assert.deepEqual(client.commands, []);
    });
  }
});

test('camera source refuses offline, removed, other-household and non-camera devices', async (context) => {
  for (const condition of ['offline', 'removed', 'other-home', 'not-camera'] as const) {
    await context.test(condition, async () => {
      const { client, service } = await fixture();
      let did = 'camera-1';
      if (condition === 'offline') {
        client.devices.find((device) => device.did === did)!.online = false;
        await service.refresh();
      } else if (condition === 'removed') {
        client.devices = client.devices.filter((device) => device.did !== did);
        await service.refresh();
      } else if (condition === 'other-home') did = 'camera-2';
      else did = 'light-1';
      await assert.rejects(service.cameraSource(did, 'sd'), /离线|家庭|不存在|移除/);
      assert.deepEqual(client.negotiations, []);
      assert.deepEqual(client.commands, []);
    });
  }
});

test('generic camera actions cannot bypass the owned streaming lifecycle', async () => {
  const { client, service } = await fixture();
  for (const aiid of [1, 2])
    await assert.rejects(service.invokeAction('camera-1', 9, aiid, []), /实时画面/);
  assert.deepEqual(client.negotiations, []);
  assert.deepEqual(client.commands, []);
});

for (const household of ['current', 'other'] as const) {
  test(`concurrent ${household}-home lenses share a fresh power check and negotiate separate sources`, async () => {
    const { client, service } = await fixture();
    client.power.set('camera-2', true);
    if (household === 'current') {
      await service.selectHome('2');
      await service.refresh({ automatic: true });
    }
    const entered = deferred<void>(),
      release = deferred<void>();
    client.readHandler = async (queries) => {
      entered.resolve();
      await release.promise;
      return client.current(queries);
    };
    const before = {
      reads: client.queries.length,
      homes: client.homeReads,
      devices: client.deviceReads.length,
      specs: client.specReads.length,
    };
    const sources = Promise.all([
      service.cameraSource('camera-2', 'hd', 'primary', '2'),
      service.cameraSource('camera-2', 'sd', 'secondary', '2'),
    ]);
    await entered.promise;
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(client.queries.length - before.reads, 1);
      assert.deepEqual(
        client.queries[before.reads].map((query) => `${query.siid}.${query.piid}`),
        ['2.1', '19.1', '20.1'],
      );
      assert.equal(client.homeReads - before.homes, household === 'current' ? 0 : 1);
      assert.equal(client.deviceReads.length - before.devices, household === 'current' ? 0 : 1);
      assert.equal(client.specReads.length - before.specs, household === 'current' ? 0 : 1);
      assert.deepEqual(client.negotiations, []);
    } finally {
      release.resolve();
      await sources;
    }
    assert.deepEqual(client.negotiations, [
      { did: 'camera-2', homeId: '2', quality: 'hd', lens: 'primary' },
      { did: 'camera-2', homeId: '2', quality: 'sd', lens: 'secondary' },
    ]);
    client.power.set('camera-2', false);
    await assert.rejects(service.cameraSource('camera-2', 'hd', 'primary', '2'), /休眠/);
    assert.equal(client.queries.length - before.reads, 2, 'a later start must read power again');
    assert.equal(client.negotiations.length, 2);
  });
}

test('camera startup bypasses an unrelated property read already pending for the device', async () => {
  const { client, service } = await fixture();
  const entered = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.siid === 3)) {
      entered.resolve();
      await release.promise;
    }
    return client.current(queries);
  };
  const details = service.getDevice('camera-1');
  await entered.promise;
  const source = service.cameraSource('camera-1', 'sd');
  try {
    const ready = await Promise.race([
      source,
      new Promise<undefined>((resolve) => setImmediate(() => resolve(undefined))),
    ]);
    assert.equal(ready, 'fixture-camera-source');
  } finally {
    release.resolve();
    await Promise.all([details, source]);
  }
});

test('a sleeping lens refuses its stream while the other lens starts independently', async () => {
  const { client, service } = await fixture();
  client.power.set('camera-2', true);
  client.lensPower.set(19, false);
  const before = client.queries.length;
  await Promise.all([
    assert.rejects(service.cameraSource('camera-2', 'hd', 'primary', '2'), /镜头已关闭/),
    service.cameraSource('camera-2', 'sd', 'secondary', '2'),
  ]);
  assert.equal(client.queries.length - before, 1);
  assert.deepEqual(client.negotiations, [
    { did: 'camera-2', homeId: '2', quality: 'sd', lens: 'secondary' },
  ]);
});

test('an unreadable lens cannot use its cached power to start while the other lens remains usable', async () => {
  const { client, service } = await fixture();
  client.power.set('camera-2', true);
  client.readHandler = async (queries) =>
    client
      .current(queries)
      .map((row) => (row.siid === 19 ? { ...row, code: -1, value: undefined } : row));
  await Promise.all([
    assert.rejects(service.cameraSource('camera-2', 'hd', 'primary', '2'), /确认摄像头状态/),
    service.cameraSource('camera-2', 'hd', 'secondary', '2'),
  ]);
  assert.deepEqual(client.negotiations, [
    { did: 'camera-2', homeId: '2', quality: 'hd', lens: 'secondary' },
  ]);
});

test('camera verification is released after a failed read so a later start can recover', async () => {
  const { client, service } = await fixture();
  const before = client.queries.length;
  client.readHandler = async () => {
    throw new Error('private-camera-read-error');
  };
  await assert.rejects(service.cameraSource('camera-1', 'hd'), /确认摄像头状态/);
  client.readHandler = undefined;
  await service.cameraSource('camera-1', 'hd');
  assert.equal(client.queries.length - before, 2);
  assert.equal(client.negotiations.length, 1);
});

test('a camera negotiation still in flight cannot cache authorization for a later lens start', async () => {
  const { client, service } = await fixture();
  client.power.set('camera-2', true);
  const entered = deferred<void>(),
    release = deferred<string>();
  client.sourceHandler = async () => {
    entered.resolve();
    return release.promise;
  };
  const before = client.queries.length,
    first = service.cameraSource('camera-2', 'hd', 'primary', '2');
  await entered.promise;
  const second = service.cameraSource('camera-2', 'sd', 'secondary', '2');
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(client.queries.length - before, 2);
    assert.equal(client.negotiations.length, 2);
  } finally {
    release.resolve('fixture-camera-source');
    await Promise.all([first, second]);
  }
});

for (const boundary of ['removed-camera', 'removed-home', 'account'] as const) {
  test(`a ${boundary} invalidation during shared camera verification prevents old source negotiations`, async () => {
    const { client, service } = await fixture();
    client.power.set('camera-2', true);
    if (boundary === 'removed-camera') {
      await service.selectHome('2');
      await service.refresh({ automatic: true });
    }
    const entered = deferred<void>(),
      release = deferred<void>();
    let block = true;
    client.readHandler = async (queries) => {
      if (block && queries.some((query) => query.did === 'camera-2')) {
        entered.resolve();
        await release.promise;
      }
      return client.current(queries);
    };
    const rejected = Promise.all(
      ['primary', 'secondary'].map((lens) =>
        assert.rejects(
          service.cameraSource('camera-2', 'hd', lens as CameraLens, '2'),
          /家庭|不存在|移除/,
        ),
      ),
    );
    await entered.promise;
    try {
      block = false;
      if (boundary === 'removed-camera') {
        client.devices = client.devices.filter((device) => device.did !== 'camera-2');
        await service.refresh();
      } else if (boundary === 'removed-home') {
        client.listHomes = async () => structuredClone(homes.filter((home) => home.id !== '2'));
        await service.refresh();
      } else await service.activateAccount({ ...auth, userId: 'new-security-account' });
    } finally {
      release.resolve();
      await rejected;
    }
    assert.deepEqual(client.negotiations, []);
    if (boundary === 'account') {
      await service.cameraSource('camera-2', 'sd', 'secondary', '2');
      assert.deepEqual(client.negotiations, [
        { did: 'camera-2', homeId: '2', quality: 'sd', lens: 'secondary' },
      ]);
    }
  });
}

test('a household change while camera state is being read prevents source negotiation', async () => {
  const { client, service } = await fixture();
  const started = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.did === 'camera-1')) {
      started.resolve();
      await release.promise;
    }
    return client.current(queries);
  };
  const pending = service.cameraSource('camera-1', 'sd');
  const rejected = assert.rejects(pending, /家庭/);
  await started.promise;
  await service.selectHome('2');
  release.resolve();
  await rejected;
  assert.deepEqual(client.negotiations, []);
  assert.deepEqual(client.commands, []);
});

test('account and household changes discard a pending negotiated camera source', async (context) => {
  for (const change of ['household', 'account'] as const) {
    await context.test(change, async () => {
      const { client, service } = await fixture();
      const started = deferred<void>(),
        release = deferred<string>();
      client.sourceHandler = async () => {
        started.resolve();
        return release.promise;
      };
      const pending = service.cameraSource('camera-1', 'hd');
      const rejected = assert.rejects(pending, /家庭/);
      await started.promise;
      if (change === 'household') await service.selectHome('2');
      else {
        await service.logout();
        await service.init({ ...auth, userId: 'different-security-user' });
      }
      release.resolve('old-account-source-must-not-be-returned');
      await rejected;
      assert.equal(client.negotiations.length, 1);
      assert.deepEqual(client.commands, []);
    });
  }
});

test('one failed camera household preserves successful households and names the missing one', async () => {
  const { service, client } = await fixture();
  const list = client.listDevices.bind(client);
  client.listDevices = async (id: string) => {
    if (id === '2') throw new Error('network');
    return list(id);
  };
  const cameras = await service.securityCameras();
  assert.ok(cameras.length > 0);
  assert.ok(cameras.every((camera) => camera.homeId === '1'));
  assert.deepEqual(
    service.snapshot.securityFailures?.map((h) => h.id),
    ['2'],
  );
  client.listDevices = list;
  await service.securityCameras();
  assert.deepEqual(service.snapshot.securityFailures, []);
});
