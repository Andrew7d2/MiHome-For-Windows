import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type {
  AuthSession,
  CloudDevice,
  CloudHome,
  DeviceSpec,
  MijiaClient,
  PropertyQuery,
} from '../electron/protocol';

const auth: AuthSession = {
  userId: 'artwork-account',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
const artwork = 'https://cdn.mi-img.com/fixture/artwork.png';
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function flushBackground() {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('artwork-memory-only');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, value: unknown) {
    this.data.set(name, structuredClone(value));
  }
}
class FakeClient {
  session?: AuthSession;
  model = 'fixture.device.v1';
  icon?: string;
  artworkCalls: string[][] = [];
  artworkHandler: (models: string[]) => Promise<Record<string, string>> = async () => ({});
  readHandler?: () => Promise<void>;
  setSession(session?: AuthSession) {
    this.session = session;
  }
  getSession() {
    return this.session;
  }
  accountKey() {
    return this.session?.userId ?? '';
  }
  async listHomes(): Promise<CloudHome[]> {
    return ['1', '2'].map((id) => ({
      id,
      name: `家庭 ${id}`,
      uid: 'fixture',
      dids: ['device'],
      rooms: [],
    }));
  }
  async listDevices(homeId: string): Promise<CloudDevice[]> {
    return [
      {
        did: 'device',
        model: this.model,
        icon: this.icon,
        name: '测试设备',
        online: true,
        homeId,
        roomName: '卧室',
        shared: false,
      },
    ];
  }
  async listScenes() {
    return [];
  }
  async getSpec(): Promise<DeviceSpec> {
    return {
      model: this.model,
      specType: `spec-${this.model}`,
      description: '设备',
      actions: [],
      properties: [
        {
          key: '2.1',
          siid: 2,
          piid: 1,
          name: 'temperature',
          description: '室温',
          service: 'environment',
          serviceDescription: '环境',
          format: 'float',
          unit: 'celsius',
          access: ['read'],
        },
      ],
    };
  }
  async readProperties(queries: PropertyQuery[]) {
    await this.readHandler?.();
    return queries.map((query) => ({ ...query, code: 0, value: 24 }));
  }
  async getDeviceArtwork(models: string[]) {
    this.artworkCalls.push([...models]);
    return this.artworkHandler(models);
  }
}
function setup() {
  const client = new FakeClient();
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  return { client, service };
}

test('catalogue artwork skips redundant lookups and missing artwork loads without blocking device readings', async () => {
  const existing = setup();
  existing.client.icon = artwork;
  await existing.service.init(auth);
  await flushBackground();
  assert.equal(existing.client.artworkCalls.length, 0);
  assert.equal(existing.service.snapshot.devices[0].icon, artwork);

  const { client, service } = setup();
  const pending = deferred<Record<string, string>>();
  client.artworkHandler = async () => pending.promise;
  await service.init(auth);
  assert.deepEqual(client.artworkCalls, [[client.model]]);
  assert.equal(service.snapshot.devices[0].properties[0].value, 24);
  assert.equal(service.snapshot.devices[0].icon, undefined);
  pending.resolve({ [client.model]: artwork });
  await flushBackground();
  assert.equal(service.snapshot.devices[0].icon, artwork);
  assert.equal((await service.getDevice('device')).icon, artwork);
});

test('failed or unsafe artwork never clears the device list or confirmed readings', async () => {
  const { client, service } = setup();
  client.artworkHandler = async () => {
    throw new Error('artwork network unavailable');
  };
  await service.init(auth);
  await flushBackground();
  assert.equal(service.snapshot.devices.length, 1);
  assert.equal(service.snapshot.devices[0].properties[0].value, 24);
  assert.equal(service.snapshot.devices[0].properties[0].status, 'ok');
  client.artworkHandler = async () => ({
    [client.model]: 'https://user:password@evil.invalid/icon.png',
  });
  await service.refresh();
  await flushBackground();
  assert.equal(service.snapshot.devices[0].icon, undefined);
  assert.equal(service.snapshot.devices[0].properties[0].value, 24);
});

for (const boundary of ['home', 'account', 'model'] as const) {
  test(`late artwork from a previous ${boundary} cannot decorate the replacement device`, async () => {
    const { client, service } = setup();
    const pending = deferred<Record<string, string>>();
    const oldModel = client.model;
    client.artworkHandler = async () => (client.artworkCalls.length === 1 ? pending.promise : {});
    await service.init(auth);
    assert.equal(client.artworkCalls.length, 1);
    if (boundary === 'home') await service.selectHome('2');
    else if (boundary === 'account')
      await service.init({ ...auth, userId: 'next-artwork-account' });
    else {
      client.model = 'fixture.device.v2';
      await service.refresh();
    }
    pending.resolve({ [oldModel]: artwork });
    await flushBackground();
    assert.equal(service.snapshot.devices[0].icon, undefined);
    assert.equal(service.snapshot.devices[0].properties[0].value, 24);
    if (boundary === 'home') assert.equal(service.snapshot.homeId, '2');
    if (boundary === 'account') assert.equal(service.snapshot.account?.id, 'next-artwork-account');
    if (boundary === 'model') assert.equal(service.snapshot.devices[0].model, client.model);
  });
}

test('an artwork reply arriving during a property read survives that read projection', async () => {
  const { client, service } = setup();
  const art = deferred<Record<string, string>>(),
    read = deferred<void>(),
    reading = deferred<void>();
  client.artworkHandler = async () => art.promise;
  client.readHandler = async () => {
    reading.resolve();
    await read.promise;
  };
  const initialized = service.init(auth);
  await reading.promise;
  art.resolve({ [client.model]: artwork });
  await flushBackground();
  read.resolve();
  await initialized;
  assert.equal(service.snapshot.devices[0].icon, artwork);
  assert.equal(service.snapshot.devices[0].properties[0].value, 24);
  assert.equal((await service.getDevice('device')).icon, artwork);
});
