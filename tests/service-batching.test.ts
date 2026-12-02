import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { ProtocolError } from '../electron/protocol';
import type { HistoryPoint, Snapshot } from '../shared/types';
import type {
  AuthSession,
  CloudDevice,
  DeviceSpec,
  MijiaClient,
  PropertyQuery,
  PropertyResult,
} from '../electron/protocol';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function turns(count = 4) {
  for (let index = 0; index < count; index++)
    await new Promise<void>((resolve) => setImmediate(resolve));
}
const auth: AuthSession = {
  userId: 'batch-account',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
function deviceSpec(model: string): DeviceSpec {
  return {
    model,
    specType: `fixture-${model}`,
    description: '灯',
    actions: [],
    properties: [
      {
        key: '2.1',
        siid: 2,
        piid: 1,
        name: 'on',
        description: '开关',
        service: 'light',
        serviceDescription: '灯',
        format: 'bool',
        access: ['read', 'write'],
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
        unit: 'watt',
        access: ['read'],
      },
    ],
  };
}
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('batch-fixture');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, value: unknown) {
    this.data.set(name, structuredClone(value));
  }
}
class BatchClient {
  session?: AuthSession;
  queries: PropertyQuery[][] = [];
  specRequests: string[] = [];
  writes = 0;
  selectedHome = '1';
  rows: Record<string, CloudDevice[]> = Object.fromEntries(
    ['1', '2'].map((homeId) => [
      homeId,
      Array.from({ length: 36 }, (_, index) => ({
        did: `${homeId}-d${index}`,
        homeId,
        name: `设备 ${index}`,
        model: 'fixture.widget.v1',
        online: true,
        roomName: '房间',
        shared: false,
      })),
    ]),
  );
  specHandler?: (model: string) => Promise<DeviceSpec>;
  readHandler?: (queries: PropertyQuery[]) => Promise<PropertyResult[]>;
  setSession(session?: AuthSession) {
    this.session = session;
  }
  getSession() {
    return this.session;
  }
  async listHomes() {
    return ['1', '2'].map((id) => ({
      id,
      name: `家 ${id}`,
      uid: 'fixture',
      rooms: [],
      dids: this.rows[id].map((row) => row.did),
    }));
  }
  async listDevices(homeId: string) {
    this.selectedHome = homeId;
    return structuredClone(this.rows[homeId]);
  }
  async listScenes() {
    return [];
  }
  async getSpec({ model, specType }: { model: string; specType?: string }) {
    this.specRequests.push(model);
    return this.specHandler
      ? this.specHandler(model)
      : { ...deviceSpec(model), ...(specType && { specType }) };
  }
  current(queries: PropertyQuery[]): PropertyResult[] {
    return queries.map((query) => ({
      ...query,
      code: 0,
      value: query.siid === 2 ? true : Number(query.did.match(/d(\d+)$/)![1]) + 10,
    }));
  }
  async readProperties(queries: PropertyQuery[]) {
    this.queries.push(structuredClone(queries));
    return this.readHandler ? this.readHandler(queries) : this.current(queries);
  }
  async writeProperty() {
    this.writes++;
    return { status: 'confirmed' as const, code: 0 };
  }
}
function fixture() {
  const client = new BatchClient(),
    store = new MemoryStore(),
    emitted: Snapshot[] = [];
  const service = new HomeService(
    store,
    (snapshot) => emitted.push(snapshot),
    async () => {},
    client as unknown as MijiaClient,
  );
  return { client, store, emitted, service };
}

test('36 device states use a bounded number of multi-device reads and snapshot emissions', async (context) => {
  const { client, service, emitted } = fixture();
  await service.init(auth);
  context.diagnostic(
    JSON.stringify({
      devices: 36,
      propertyQueries: client.queries.flat().length,
      readCalls: client.queries.length,
      specCalls: client.specRequests.length,
      snapshots: emitted.length,
    }),
  );
  assert.equal(client.queries.flat().length, 72);
  assert.ok(client.queries.length <= 4, 'compatible devices should share network reads');
  assert.ok(client.queries.every((queries) => queries.length <= 50));
  assert.equal(
    new Set(client.queries.flat().map((query) => `${query.did}/${query.siid}/${query.piid}`)).size,
    72,
  );
  assert.equal(client.specRequests.length, 1);
  assert.ok(emitted.length <= 10, 'refresh must avoid cloning the full household for each device');
  assert.ok(
    service.snapshot.devices.every(
      (device) =>
        device.kind === 'light' &&
        device.specLoaded &&
        device.properties.every((property) => property.status === 'ok'),
    ),
  );
  assert.equal(client.writes, 0);
  assert.equal(service.snapshot.syncStatus, 'ready');
});

test('three blocked specifications do not prevent other models from loading real state', async () => {
  const { client, service } = fixture();
  for (let index = 0; index < 3; index++) client.rows['1'][index].model = `fixture.slow.v${index}`;
  const entered = deferred<void>(),
    release = deferred<void>();
  let slow = 0,
    active = 0,
    peak = 0;
  client.specHandler = async (model) => {
    peak = Math.max(peak, ++active);
    try {
      if (model.includes('.slow.')) {
        if (++slow === 3) entered.resolve();
        await release.promise;
      }
      return deviceSpec(model);
    } finally {
      active--;
    }
  };
  const initialization = service.init(auth);
  await entered.promise;
  try {
    await turns();
    assert.equal(
      service.snapshot.devices.find((device) => device.did === '1-d35')?.properties[0]?.status,
      'ok',
    );
    assert.equal(
      service.snapshot.devices.find((device) => device.did === '1-d0')?.specLoaded,
      false,
    );
    assert.ok(peak <= 8, 'public specification loading must remain bounded');
  } finally {
    release.resolve();
    await initialization;
  }
});

test('a blocked property batch does not delay other ready devices', async () => {
  const { client, service } = fixture();
  const entered = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.did === '1-d0')) {
      entered.resolve();
      await release.promise;
    }
    return client.current(queries);
  };
  const initialization = service.init(auth);
  await entered.promise;
  try {
    await turns();
    assert.equal(
      service.snapshot.devices.find((device) => device.did === '1-d35')?.properties[0]?.status,
      'ok',
    );
    assert.notEqual(
      service.snapshot.devices.find((device) => device.did === '1-d0')?.properties[0]?.status,
      'ok',
    );
  } finally {
    release.resolve();
    await initialization;
  }
});

test('partial batch results retain only each device own valid readings and timestamps', async () => {
  const { client, service } = fixture();
  await service.init(auth);
  const old = structuredClone(service.snapshot.devices);
  client.readHandler = async (queries) =>
    client.current(queries).map((row) => {
      if (row.did === '1-d2' && row.siid === 4) return { ...row, code: -1, value: undefined };
      if (row.did === '1-d3' && row.siid === 2) return { ...row, value: 'true' };
      return row;
    });
  await service.refresh();
  for (const device of service.snapshot.devices) {
    const previous = old.find((candidate) => candidate.did === device.did)!;
    for (const property of device.properties) {
      const prior = previous.properties.find((candidate) => candidate.key === property.key)!;
      const malformed = device.did === '1-d3' && property.key === '2.1';
      assert.equal(property.value, malformed ? undefined : prior.value);
      const invalid =
        (device.did === '1-d2' && property.key === '4.1') ||
        (device.did === '1-d3' && property.key === '2.1');
      assert.equal(property.status, malformed ? 'unavailable' : invalid ? 'stale' : 'ok');
      if (invalid && !malformed) assert.equal(property.updatedAt, prior.updatedAt);
    }
  }
});

test('a details read shares its active batch and a write waits for that read to finish', async () => {
  const { client, service } = fixture();
  await service.init(auth);
  const entered = deferred<void>(),
    release = deferred<void>();
  let block = true;
  client.readHandler = async (queries) => {
    if (block && queries.some((query) => query.did === '1-d0')) {
      entered.resolve();
      await release.promise;
    }
    return client.current(queries);
  };
  const refresh = service.refresh();
  await entered.promise;
  const count = client.queries.filter((queries) =>
      queries.some((query) => query.did === '1-d0'),
    ).length,
    details = service.getDevice('1-d0');
  const write = service.setProperty({ did: '1-d0', siid: 2, piid: 1, value: true });
  try {
    await turns();
    assert.equal(client.writes, 0);
    assert.equal(
      client.queries.filter((queries) => queries.some((query) => query.did === '1-d0')).length,
      count,
    );
  } finally {
    block = false;
    release.resolve();
    await Promise.all([refresh, details, write]);
  }
  assert.equal(client.writes, 1);
});

test('returning to an authorized home reuses capabilities and marks saved state stale until fresh batch results', async () => {
  const { client, service } = fixture();
  await service.init(auth);
  const previous = structuredClone(service.snapshot.devices[0]);
  await service.selectHome('2');
  await service.refresh({ automatic: true });
  const entered = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    entered.resolve();
    await release.promise;
    return client.current(queries);
  };
  const specs = client.specRequests.length;
  await service.selectHome('1');
  await entered.promise;
  const refresh = service.refresh({ automatic: true });
  try {
    const restored = service.snapshot.devices[0];
    assert.equal(restored.kind, 'light');
    assert.equal(restored.specLoaded, true);
    assert.deepEqual(
      restored.properties.map((property) => ({
        value: property.value,
        updatedAt: property.updatedAt,
        status: property.status,
      })),
      previous.properties.map((property) => ({
        value: property.value,
        updatedAt: property.updatedAt,
        status: 'stale',
      })),
    );
    assert.equal(client.specRequests.length, specs);
  } finally {
    release.resolve();
    await refresh;
  }
  assert.ok(
    service.snapshot.devices.every((device) =>
      device.properties.every((property) => property.status === 'ok'),
    ),
  );
});

test('authentication failure in a state batch still exposes login-required state', async () => {
  const { client, service } = fixture();
  await service.init(auth);
  client.readHandler = async () => {
    throw new ProtocolError('expired', 'auth');
  };
  await assert.rejects(service.refresh(), (error: ProtocolError) => error.kind === 'auth');
  assert.equal(service.snapshot.syncStatus, 'auth-required');
});

test('a failed network batch preserves its old readings while healthy batches update and sample only fresh state', async () => {
  const { client, service, store } = fixture();
  await service.init(auth);
  const old = structuredClone(service.snapshot.devices),
    failed = new Set<string>();
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.did === '1-d0')) {
      for (const query of queries) failed.add(query.did);
      throw new ProtocolError('offline', 'network');
    }
    return client
      .current(queries)
      .map((row) => (row.siid === 4 ? { ...row, value: Number(row.value) + 100 } : row));
  };
  await service.refresh();
  assert.ok(failed.size <= 10);
  for (const device of service.snapshot.devices) {
    const power = device.properties.find((property) => property.key === '4.1')!;
    const prior = old
      .find((candidate) => candidate.did === device.did)!
      .properties.find((property) => property.key === '4.1')!;
    assert.equal(power.status, failed.has(device.did) ? 'stale' : 'ok');
    assert.equal(power.value, Number(prior.value) + (failed.has(device.did) ? 0 : 100));
    if (failed.has(device.did)) assert.equal(power.updatedAt, prior.updatedAt);
  }
  const history = await store.read<HistoryPoint[]>(
    `history-${store.scope(auth.userId, '1')}.json`,
    [],
  );
  assert.ok(history.some((point) => point.value >= 110));
  assert.ok(history.filter((point) => failed.has(point.did)).every((point) => point.value < 100));
});

for (const boundary of ['household', 'account'] as const) {
  test(`late batch results after a ${boundary} change cannot alter the new catalogue or history`, async () => {
    const { client, service, store } = fixture();
    await service.init(auth);
    const entered = deferred<void>(),
      release = deferred<void>();
    let block = true;
    client.readHandler = async (queries) => {
      if (block && queries.some((query) => query.did === '1-d0')) {
        const result = client
          .current(queries)
          .map((row) => (row.siid === 4 ? { ...row, value: 999 } : row));
        entered.resolve();
        await release.promise;
        return result;
      }
      return client.current(queries);
    };
    const old = service.refresh();
    await entered.promise;
    let current: Snapshot;
    try {
      block = false;
      if (boundary === 'household') {
        await service.selectHome('2');
        await service.refresh({ automatic: true });
      } else await service.activateAccount({ ...auth, userId: 'new-batch-account' });
      current = structuredClone(service.snapshot);
    } finally {
      release.resolve();
      await old;
    }
    assert.deepEqual(service.snapshot.devices, current!.devices);
    assert.equal(
      service.snapshot.account?.id,
      boundary === 'account' ? 'new-batch-account' : auth.userId,
    );
    assert.equal(service.snapshot.homeId, boundary === 'household' ? '2' : '1');
    const history = await store.read<HistoryPoint[]>(
      `history-${store.scope(service.snapshot.account!.id, service.snapshot.homeId)}.json`,
      [],
    );
    assert.ok(history.length);
    assert.ok(
      history.every(
        (point) => point.value !== 999 && point.did.startsWith(`${service.snapshot.homeId}-`),
      ),
    );
  });
}

for (const boundary of ['account', 'logout'] as const) {
  test(`${boundary} clears saved household values while retaining public capabilities`, async () => {
    const { client, service } = fixture();
    await service.init(auth);
    await service.selectHome('2');
    await service.refresh({ automatic: true });
    const entered = deferred<void>(),
      release = deferred<void>();
    client.readHandler = async (queries) => {
      entered.resolve();
      await release.promise;
      return client.current(queries);
    };
    let pending: Promise<Snapshot>;
    if (boundary === 'account')
      pending = service.activateAccount({ ...auth, userId: 'another-batch-account' });
    else {
      await service.logout();
      pending = service.init(auth);
    }
    await entered.promise;
    try {
      assert.equal(service.snapshot.homeId, boundary === 'logout' ? '2' : '1');
      assert.ok(
        service.snapshot.devices.every((device) => device.kind === 'light' && device.specLoaded),
      );
      assert.ok(
        service.snapshot.devices
          .flatMap((device) => device.properties)
          .every(
            (property) =>
              property.value === undefined &&
              property.updatedAt === undefined &&
              property.status === 'unavailable',
          ),
      );
    } finally {
      release.resolve();
      await pending;
    }
  });
}

test('a changed specification identity cannot restore the previous household readings', async () => {
  const { client, service } = fixture();
  await service.init(auth);
  await service.selectHome('2');
  await service.refresh({ automatic: true });
  client.rows['1'][0].specType = 'fixture-new-specification';
  const entered = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    entered.resolve();
    await release.promise;
    return client.current(queries);
  };
  await service.selectHome('1');
  await entered.promise;
  const pending = service.refresh({ automatic: true });
  try {
    assert.ok(
      service.snapshot.devices[0].properties.every((property) => property.value === undefined),
    );
    assert.equal(service.snapshot.devices[1].properties[0].status, 'stale');
  } finally {
    release.resolve();
    await pending;
  }
});

test('offline devices in shared reads request only published battery telemetry', async () => {
  const { client, service } = fixture();
  client.rows['1'][0].online = false;
  client.rows['1'][0].model = 'fixture.sensor.battery';
  client.rows['1'][1].online = false;
  client.specHandler = async (model) => {
    const spec = deviceSpec(model);
    if (model === 'fixture.sensor.battery')
      spec.properties.push({
        key: '3.1',
        siid: 3,
        piid: 1,
        name: 'battery-level',
        description: '电池',
        service: 'battery',
        serviceDescription: '电池',
        format: 'uint8',
        unit: 'percentage',
        access: ['read'],
        range: [0, 100, 1],
      });
    return spec;
  };
  await service.init(auth);
  assert.deepEqual(
    client.queries
      .flat()
      .filter((query) => query.did === '1-d0')
      .map((query) => `${query.siid}.${query.piid}`),
    ['3.1'],
  );
  assert.equal(
    client.queries.flat().some((query) => query.did === '1-d1'),
    false,
  );
  assert.equal(service.snapshot.devices[0].online, false);
  assert.equal(
    service.snapshot.devices[0].properties.find((property) => property.key === '3.1')?.status,
    'ok',
  );
});

test('authentication failure stops queued batches before they make additional network requests', async () => {
  const { client, service } = fixture();
  await service.init(auth);
  const release = deferred<void>();
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.did === '1-d0')) throw new ProtocolError('expired', 'auth');
    await release.promise;
    return client.current(queries);
  };
  const count = client.queries.length;
  try {
    await assert.rejects(service.refresh(), (error: ProtocolError) => error.kind === 'auth');
    await turns();
    assert.ok(
      client.queries.length - count <= 3,
      'queued reads must stop after authentication fails',
    );
  } finally {
    release.resolve();
    await turns();
  }
});

test('batching keeps dedicated speaker state requests bounded', async () => {
  const { client, service } = fixture();
  for (const row of client.rows['1']) row.model = 'xiaomi.wifispeaker.lx06';
  const entered = deferred<void>(),
    release = deferred<void>();
  let active = 0,
    peak = 0;
  Object.assign(client, {
    async getSpeakerState() {
      peak = Math.max(peak, ++active);
      entered.resolve();
      try {
        await release.promise;
        return { status: 1, volume: 50 };
      } finally {
        active--;
      }
    },
  });
  const initialization = service.init(auth);
  await entered.promise;
  try {
    await turns();
    assert.ok(peak <= 3, 'a property batch must not create a burst of dedicated speaker requests');
  } finally {
    release.resolve();
    await initialization;
  }
  assert.equal(service.snapshot.syncStatus, 'ready');
});

test('a blocked device with 160 properties cannot occupy every batch slot', async () => {
  const { client, service } = fixture();
  client.rows['1'][0].model = 'fixture.large.v1';
  client.specHandler = async (model) => {
    const spec = deviceSpec(model);
    if (model === 'fixture.large.v1')
      spec.properties = Array.from({ length: 160 }, (_, index) => ({
        ...spec.properties[0],
        key: `2.${index + 1}`,
        piid: index + 1,
      }));
    return spec;
  };
  const entered = deferred<void>(),
    release = deferred<void>();
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.did === '1-d0')) {
      entered.resolve();
      await release.promise;
    }
    return client.current(queries);
  };
  const initialization = service.init(auth);
  await entered.promise;
  try {
    await turns();
    assert.equal(
      service.snapshot.devices.find((device) => device.did === '1-d35')?.properties[0]?.status,
      'ok',
    );
    assert.equal(
      client.queries.filter((queries) => queries.some((query) => query.did === '1-d0')).length,
      1,
    );
  } finally {
    release.resolve();
    await initialization;
  }
  assert.ok(client.queries.every((queries) => queries.length <= 50));
  assert.equal(service.snapshot.devices[0].properties.length, 160);
  assert.ok(service.snapshot.devices[0].properties.every((property) => property.status === 'ok'));
});

test('one failed chunk preserves successful chunks for the same device', async () => {
  const { client, service } = fixture();
  client.rows['1'] = client.rows['1'].slice(0, 1);
  client.specHandler = async (model) => {
    const spec = deviceSpec(model);
    spec.properties = Array.from({ length: 60 }, (_, index) => ({
      ...spec.properties[0],
      key: `2.${index + 1}`,
      piid: index + 1,
    }));
    return spec;
  };
  await service.init(auth);
  const previous = structuredClone(service.snapshot.devices[0]);
  client.readHandler = async (queries) => {
    if (queries.some((query) => query.piid === 1))
      throw new ProtocolError('first chunk failed', 'network');
    return client.current(queries).map((row) => ({ ...row, value: false }));
  };
  await service.refresh();
  const device = service.snapshot.devices[0];
  assert.equal(device.properties[59].value, false);
  assert.equal(device.properties[59].status, 'ok');
  assert.equal(device.properties[0].status, 'stale');
  assert.equal(device.properties[0].updatedAt, previous.properties[0].updatedAt);
});
