import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { ProtocolError } from '../electron/protocol';
import type {
  AuthSession,
  CloudDevice,
  CloudHome,
  DeviceSpec,
  MijiaClient,
  PropertyQuery,
} from '../electron/protocol';
import type { Snapshot } from '../shared/types';

const auth: AuthSession = {
  userId: 'spec-status-account',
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
  model: 'fixture.device.v1',
  specType: 'fixture-spec',
  description: '设备',
  actions: [],
  properties: [
    {
      key: '2.1',
      siid: 2,
      piid: 1,
      name: 'temperature',
      description: '室内温度',
      service: 'environment',
      serviceDescription: '环境',
      format: 'float',
      unit: 'celsius',
      access: ['read'],
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('spec-status-memory-only');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, value: unknown): Promise<void> {
    this.data.set(name, structuredClone(value));
  }
}
class FakeClient {
  session?: AuthSession;
  specHandler?: () => Promise<DeviceSpec>;
  readFails = false;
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
      dids: [`d${id}`],
      rooms: [],
    }));
  }
  async listDevices(homeId: string): Promise<CloudDevice[]> {
    return [
      {
        did: `d${homeId}`,
        model: spec.model,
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
  async getSpec() {
    return this.specHandler ? this.specHandler() : structuredClone(spec);
  }
  async readProperties(queries: PropertyQuery[]) {
    if (this.readFails) throw new ProtocolError('读取超时', 'timeout');
    return queries.map((query) => ({ ...query, code: 0, value: 23.5 }));
  }
}
async function fixture(handler?: FakeClient['specHandler']) {
  const client = new FakeClient(),
    emitted: Snapshot[] = [];
  client.specHandler = handler;
  const service = new HomeService(
    new MemoryStore(),
    (snapshot) => emitted.push(snapshot),
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  return { client, service, emitted };
}

test('specification failures expose a bounded typed status without raw transport details', async () => {
  for (const [kind, expected] of [
    ['unsupported', 'unsupported'],
    ['network', 'temporary'],
    ['timeout', 'temporary'],
    ['response', 'invalid'],
    ['validation', 'invalid'],
    ['auth', 'auth'],
  ] as const) {
    const { service, emitted } = await fixture(async () => {
      throw new ProtocolError('https://private.invalid/spec?serviceToken=secret-token', kind);
    });
    assert.equal(service.snapshot.devices[0].specIssue, expected, kind);
    assert.equal(service.snapshot.devices[0].specLoaded, false);
    assert.doesNotMatch(JSON.stringify(emitted), /private\.invalid|serviceToken|secret-token/);
    assert.equal(service.snapshot.mode, 'live');
  }
});

test('successful specification retry clears a prior temporary error and publishes actual readings', async () => {
  const { service, client } = await fixture(async () => {
    throw new ProtocolError('规格获取失败', 'network');
  });
  assert.equal(service.snapshot.devices[0].specIssue, 'temporary');
  client.specHandler = undefined;
  const device = await service.getDevice('d1');
  assert.equal(device.specIssue, undefined);
  assert.equal(device.specLoaded, true);
  assert.equal(device.properties[0].description, '室内温度');
  assert.equal(device.properties[0].value, 23.5);
});

test('an actually empty public specification is distinguished from a read failure', async () => {
  const empty = await fixture(async () => ({
    ...structuredClone(spec),
    properties: [],
    actions: [],
  }));
  assert.equal(empty.service.snapshot.devices[0].specIssue, 'empty');
  assert.equal(empty.service.snapshot.devices[0].specLoaded, true);
  const populated = await fixture();
  populated.client.readFails = true;
  const device = await populated.service.getDevice('d1');
  assert.equal(device.specIssue, undefined);
  assert.equal(device.specLoaded, true);
  assert.equal(device.properties[0].status, 'stale');
  assert.equal(device.properties[0].value, 23.5);
});

test('notify-only metadata gets the no-control-or-readout hint while write-only and action metadata stays usable', async () => {
  for (const access of [[], ['notify']]) {
    const { service } = await fixture(async () => ({
      ...structuredClone(spec),
      properties: spec.properties.map((property) => ({ ...property, access })),
    }));
    assert.equal(service.snapshot.devices[0].specIssue, 'empty');
    assert.equal(service.snapshot.devices[0].specLoaded, true);
    assert.equal(service.snapshot.devices[0].properties[0].value, undefined);
  }
  const writable = await fixture(async () => ({
    ...structuredClone(spec),
    properties: spec.properties.map((property) => ({ ...property, access: ['write'] })),
  }));
  assert.equal(writable.service.snapshot.devices[0].specIssue, undefined);
  const actionable = await fixture(async () => ({
    ...structuredClone(spec),
    properties: [],
    actions: [
      {
        siid: 2,
        aiid: 1,
        name: 'pause',
        description: '暂停',
        service: 'play-control',
        serviceDescription: '播放控制',
        in: [],
        out: [],
      },
    ],
  }));
  assert.equal(actionable.service.snapshot.devices[0].specIssue, undefined);
});

test('a late old-home specification rejection cannot attach its error to the next home', async () => {
  const { service, client, emitted } = await fixture(async () => {
    throw new ProtocolError('初次临时失败', 'network');
  });
  const started = deferred<void>(),
    pending = deferred<DeviceSpec>();
  client.specHandler = async () => {
    started.resolve();
    return pending.promise;
  };
  const oldRead = service.getDevice('d1');
  await started.promise;
  client.specHandler = undefined;
  const boundary = emitted.length;
  await service.selectHome('2');
  assert.equal(service.snapshot.homeId, '2');
  assert.equal(service.snapshot.devices[0].did, 'd2');
  pending.reject(new ProtocolError('无公开规格', 'unsupported'));
  await assert.rejects(oldRead);
  assert.equal(service.snapshot.devices[0].specIssue, undefined);
  assert.ok(
    emitted
      .slice(boundary)
      .every(
        (snapshot) =>
          snapshot.homeId !== '2' ||
          snapshot.devices.every(
            (device) => device.did !== 'd1' && device.specIssue !== 'unsupported',
          ),
      ),
  );
});
