import assert from 'node:assert/strict';
import test from 'node:test';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type {
  AuthSession,
  CloudDevice,
  DeviceSpec,
  EnergyPoint,
  MijiaClient,
} from '../electron/protocol';
import { dayStart } from '../shared/energy';
import type { DailyEnergyPoint, Device } from '../shared/types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

class MemoryStore extends Store {
  data = new Map<string, unknown>();
  energyWrites = 0;
  beforeEnergyRead?: () => Promise<void>;
  constructor() {
    super('energy-persistence-memory-only');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    if (name.startsWith('daily-energy-')) await this.beforeEnergyRead?.();
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, value: unknown): Promise<void> {
    if (name.startsWith('daily-energy-')) this.energyWrites++;
    this.data.set(name, structuredClone(value));
  }
}

const auth: AuthSession = {
  userId: 'energy-user',
  cUserId: 'energy-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: 9999999999999,
  saveTime: 0,
};

class EnergyClient {
  session: AuthSession | undefined;
  readEnergy: (device: Device, from: number) => Promise<EnergyPoint[]> = async () => [];
  setSession(session?: AuthSession) {
    this.session = session;
  }
  getSession() {
    return this.session;
  }
  accountKey() {
    return this.session?.userId ?? '';
  }
  async listHomes() {
    return [{ id: '1', uid: auth.userId, name: '家庭', dids: ['a', 'b'], rooms: [] }];
  }
  async listDevices(homeId: string): Promise<CloudDevice[]> {
    return ['a', 'b'].map((did) => ({
      did,
      name: did,
      model: 'cuco.plug.v3',
      online: true,
      homeId,
      roomName: '',
      shared: false,
    }));
  }
  async getSpec({ model }: { model: string }): Promise<DeviceSpec> {
    return { model, specType: 'fixture.energy', description: '插座', properties: [], actions: [] };
  }
  async listScenes() {
    return [];
  }
  async getEnergyHistory(device: Device, _spec: DeviceSpec, from: number) {
    return this.readEnergy(device, from);
  }
}

async function fixture(store = new MemoryStore()) {
  const client = new EnergyClient();
  const service = new HomeService(
    store,
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  assert.equal(service.snapshot.homeId, '1');
  assert.equal(service.snapshot.devices.length, 2);
  const scope = store.scope(auth.userId, '1');
  const key = 'daily-energy-' + scope + '.json';
  return { service, client, store, scope, key };
}

test('Daily energy retains unavailable meters across partial failures and restart while accepting corrected zero', async () => {
  const { service, client, store, scope } = await fixture();
  const at = dayStart(Date.now());
  client.readEnergy = async (device) => [{ at, kwh: device.did === 'a' ? 3 : 2 }];
  assert.equal((await service.energyHistory(40)).length, 2);
  client.readEnergy = async (device) => {
    if (device.did === 'b') throw new Error('offline');
    return [{ at, kwh: 0 }];
  };
  const partial = await service.energyHistory(39);
  assert.equal(partial.find((point) => point.did === 'a')?.kwh, 0);
  assert.equal(partial.find((point) => point.did === 'b')?.kwh, 2);
  const restarted = await fixture(store);
  restarted.client.readEnergy = async () => {
    throw new Error('offline');
  };
  assert.deepEqual(await restarted.service.energyHistory(40), partial);
  assert.deepEqual(await store.history.readDaily(scope), partial);
});

test('Older delayed responses cannot replace newer corrections but can add a missing historical day', async () => {
  const { service, client, store, scope } = await fixture();
  const at = dayStart(Date.now());
  const started = deferred<void>();
  const release = deferred<void>();
  const oldFrom = new Date(at);
  oldFrom.setDate(oldFrom.getDate() - 39);
  client.readEnergy = async (device, from) => {
    if (from === oldFrom.getTime()) {
      if (device.did === 'b') throw new Error('offline');
      started.resolve();
      await release.promise;
      return [
        { at, kwh: 3 },
        { at: at - 86400000, kwh: 1 },
      ];
    }
    return [{ at, kwh: device.did === 'a' ? 4 : 2 }];
  };
  const older = service.energyHistory(40);
  await started.promise;
  const newer = await service.energyHistory(39);
  assert.equal(newer.find((point) => point.did === 'a')?.kwh, 4);
  release.resolve();
  const result = await older;
  assert.equal(result.find((point) => point.did === 'a' && point.at === at)?.kwh, 4);
  assert.equal(result.find((point) => point.did === 'b')?.kwh, 2);
  assert.equal(result.find((point) => point.at === at - 86400000)?.kwh, 1);
  assert.deepEqual(await store.history.readDaily(scope), result);
});

test('An empty catalogue during household loading cannot erase its persisted meter readings', async () => {
  const { service, client, store, scope } = await fixture();
  const at = dayStart(Date.now());
  client.readEnergy = async (device) => [{ at, kwh: device.did === 'a' ? 3 : 2 }];
  const confirmed = await service.energyHistory(40);
  const catalogue = service.snapshot.devices;
  service.snapshot.devices = [];
  assert.deepEqual(await service.energyHistory(40), []);
  assert.deepEqual(await store.history.readDaily(scope), confirmed);
  service.snapshot.devices = catalogue;
  client.readEnergy = async () => {
    throw new Error('offline');
  };
  assert.deepEqual(await service.energyHistory(39), confirmed);
});

test('A delayed request retains observations committed after that request began', async () => {
  const { service, client, store, scope } = await fixture();
  const started = deferred<void>();
  const release = deferred<void>();
  let latestAt = 0;
  let first = true;
  client.readEnergy = async (device) => {
    if (device.did === 'b') throw new Error('offline');
    if (first) {
      first = false;
      started.resolve();
      await release.promise;
      return [{ at: dayStart(Date.now()) - 86400000, kwh: 1 }];
    }
    return [{ at: latestAt, kwh: 4 }];
  };
  const older = service.energyHistory(40);
  await started.promise;
  await new Promise((resolve) => setTimeout(resolve, 10));
  latestAt = Date.now();
  await service.energyHistory(39);
  release.resolve();
  const result = await older;
  assert.equal(result.find((point) => point.at === latestAt)?.kwh, 4);
  assert.deepEqual(await store.history.readDaily(scope), result);
});

test('Logout while the persistence read is pending discards results and does not write into the old scope', async () => {
  const { service, client, store } = await fixture();
  client.readEnergy = async () => [{ at: dayStart(Date.now()), kwh: 1 }];
  const started = deferred<void>();
  const release = deferred<void>();
  store.beforeEnergyRead = async () => {
    started.resolve();
    await release.promise;
  };
  const pending = service.energyHistory(40);
  await started.promise;
  await service.logout();
  release.resolve();
  assert.deepEqual(await pending, []);
  assert.equal(store.energyWrites, 0);
});

test('Persisted readings from a different household never appear in an energy response', async () => {
  const { service, store, scope, key } = await fixture();
  const at = dayStart(Date.now());
  const foreign: DailyEnergyPoint = { at, did: 'foreign-meter', kwh: 99, source: 'cloud' };
  store.data.set(key, [foreign]);
  assert.deepEqual(await service.energyHistory(40), []);
  assert.deepEqual(await store.history.readDaily(scope), [foreign]);
});
