import assert from 'node:assert/strict';
import test from 'node:test';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type { MijiaClient, AuthSession, DeviceSpec } from '../electron/protocol';

const auth = { userId: 'account-a' } as AuthSession;
const spec: DeviceSpec = {
  model: 'fixture.magnet.one',
  specType: 'fixture',
  description: '门磁',
  actions: [],
  properties: [
    {
      key: '2.1',
      siid: 2,
      piid: 1,
      name: 'contact-state',
      service: 'contact-sensor',
      serviceDescription: '门磁',
      description: '状态',
      format: 'uint8',
      access: ['notify'],
      values: [{ value: 8, description: 'Open' }],
    },
  ],
};
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('unused-device-history-test');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, data: unknown) {
    this.data.set(name, structuredClone(data));
  }
}
async function fixture() {
  let session: AuthSession | undefined;
  let historyCalls = 0;
  let handler = async () => [{ at: Date.now() - 1000, value: 8 }];
  const client = {
    setSession: (value?: AuthSession) => {
      session = value;
    },
    getSession: () => session,
    accountKey: () => session?.userId,
    listHomes: async () =>
      ['home-a', 'home-b'].map((id) => ({ id, name: id, uid: 'account-a', dids: [id], rooms: [] })),
    listDevices: async (homeId: string) => [
      {
        did: homeId,
        name: '门磁',
        model: spec.model,
        homeId,
        roomName: '客厅',
        online: false,
        shared: false,
      },
    ],
    getSpec: async () => structuredClone(spec),
    listScenes: async () => [],
    readProperties: async () => [],
    getPropertyHistory: async () => {
      historyCalls++;
      return handler();
    },
  };
  const service = new HomeService(
    new MemoryStore(),
    () => {},
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  return {
    service,
    calls: () => historyCalls,
    setHandler: (next: typeof handler) => {
      handler = next;
    },
  };
}

test('public device history permits offline current-home devices and rejects other homes and invalid days', async () => {
  const { service, calls } = await fixture();
  assert.equal(service.snapshot.homeId, 'home-a');
  assert.equal(service.snapshot.devices[0].online, false);
  const result = await service.deviceHistory('home-a', 7);
  assert.equal(result.records[0].label, '门窗已打开');
  await assert.rejects(service.deviceHistory('home-b', 7));
  await assert.rejects(service.deviceHistory('home-a', 2));
  assert.equal(calls(), 1);
});

test('identical concurrent public requests coalesce and a home switch rejects their delayed result', async () => {
  const fixtureState = await fixture();
  let release!: () => void;
  fixtureState.setHandler(
    async () =>
      new Promise((resolve) => {
        release = () => resolve([{ at: Date.now() - 1000, value: 8 }]);
      }),
  );
  const first = fixtureState.service.deviceHistory('home-a', 1);
  const second = fixtureState.service.deviceHistory('home-a', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixtureState.calls(), 1);
  await fixtureState.service.selectHome('home-b');
  release();
  const result = await Promise.allSettled([first, second]);
  assert.deepEqual(
    result.map((item) => item.status),
    ['rejected', 'rejected'],
  );
});

test('demo mode never manufactures device history records', async () => {
  const { service, calls } = await fixture();
  await service.setDemo(true);
  const result = await service.deviceHistory(service.snapshot.devices[0].did, 1);
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.records, []);
  assert.equal(calls(), 0);
});

test('logout rejects an in-flight device history reply without exposing the former account records', async () => {
  const fixtureState = await fixture();
  let release!: () => void;
  fixtureState.setHandler(
    async () =>
      new Promise((resolve) => {
        release = () => resolve([{ at: Date.now() - 1000, value: 8 }]);
      }),
  );
  const pending = fixtureState.service.deviceHistory('home-a', 1);
  await new Promise((resolve) => setImmediate(resolve));
  await fixtureState.service.logout();
  release();
  await assert.rejects(pending, /变化|取消/);
});
