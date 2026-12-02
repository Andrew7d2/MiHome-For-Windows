import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type { Snapshot } from '../shared/types';
import type { AuthSession, CloudHome, CloudScene, MijiaClient } from '../electron/protocol';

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
  userId: 'scene-account-one',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
const secondAuth = { ...auth, userId: 'scene-account-two' };
function scene(homeId: string, accountId = auth.userId): CloudScene {
  return { id: `${accountId}-${homeId}`, homeId, name: `场景 ${homeId}` };
}
function sceneIds(snapshot: Pick<Snapshot, 'scenes'>): string[] {
  return snapshot.scenes.map((item) => item.id);
}
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('scene-cache-memory-only');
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
  homeIds = ['1', '2'];
  scenesHandler?: (homeId: string, accountId: string) => Promise<CloudScene[]>;
  setSession(session?: AuthSession) {
    this.session = session ? { ...session } : undefined;
  }
  getSession() {
    return this.session ? { ...this.session } : undefined;
  }
  accountKey() {
    return this.session?.userId ?? '';
  }
  async listHomes(): Promise<CloudHome[]> {
    return this.homeIds.map((id) => ({
      id,
      name: `家庭 ${id}`,
      uid: 'fixture',
      dids: [],
      rooms: [],
    }));
  }
  async listDevices() {
    return [];
  }
  async listScenes(homeId: string): Promise<CloudScene[]> {
    const accountId = this.session?.userId ?? '';
    return this.scenesHandler ? this.scenesHandler(homeId, accountId) : [scene(homeId, accountId)];
  }
  async beginQrLogin() {
    assert.equal(this.session, undefined);
    return {
      status: 'waiting' as const,
      loginUrl: 'https://account.xiaomi.com/pass/offline-scene-fixture',
      expiresAt: Date.now() + 60_000,
    };
  }
}
async function fixture() {
  const client = new FakeClient();
  const emitted: Snapshot[] = [];
  const service = new HomeService(
    new MemoryStore(),
    (snapshot) => emitted.push(snapshot),
    async () => {},
    client as unknown as MijiaClient,
  );
  await service.init(auth);
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  return { client, emitted, service };
}
const fail = async (): Promise<CloudScene[]> => {
  throw new Error('https://cloud.example/scene?serviceToken=private-token');
};

test('scene refresh failure retains current household scenes and exposes a safe refresh hint', async () => {
  const { client, emitted, service } = await fixture();
  client.scenesHandler = fail;
  await service.refresh();
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  assert.ok(service.snapshot.scenesError);
  assert.doesNotMatch(service.snapshot.scenesError, /https:|serviceToken|private-token/);
  assert.ok(emitted.some((snapshot) => snapshot.scenesError && snapshot.scenes.length === 1));

  client.scenesHandler = async (homeId) => [{ ...scene(homeId), id: 'updated-scene' }];
  await service.refresh();
  assert.deepEqual(sceneIds(service.snapshot), ['updated-scene']);
  assert.equal(service.snapshot.scenesError, undefined);
});

test('a successful empty scene response clears the visible list and the cached list', async () => {
  const { client, service } = await fixture();
  client.scenesHandler = async () => [];
  await service.refresh();
  assert.deepEqual(sceneIds(service.snapshot), []);
  assert.equal(service.snapshot.scenesError, undefined);
  await service.selectHome('2');
  client.scenesHandler = fail;
  const switched = service.selectHome('1');
  assert.deepEqual(sceneIds(service.snapshot), []);
  await switched;
  assert.deepEqual(sceneIds(service.snapshot), []);
});

test('selecting households retains the previous directory until the target catalogue succeeds', async () => {
  const { client, service } = await fixture();
  const started = deferred<void>();
  const release = deferred<CloudScene[]>();
  client.scenesHandler = async () => {
    started.resolve();
    return release.promise;
  };
  const firstSwitch = service.selectHome('2');
  assert.equal(service.snapshot.homeId, '1');
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  await started.promise;
  assert.equal(service.snapshot.homeId, '2');
  assert.deepEqual(sceneIds(service.snapshot), []);
  release.resolve([scene('2')]);
  await firstSwitch;

  client.scenesHandler = fail;
  const back = service.selectHome('1');
  assert.equal(service.snapshot.homeId, '2');
  await back;
  assert.equal(service.snapshot.homeId, '1');
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  assert.ok(service.snapshot.scenesError);

  const again = service.selectHome('2');
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  await again;
  assert.deepEqual(sceneIds(service.snapshot), [scene('2').id]);
});

test('scene cache is scoped to the account even when account households share the same ID', async () => {
  const { client, emitted, service } = await fixture();
  client.scenesHandler = fail;
  const boundary = emitted.length;
  await service.init(secondAuth);
  assert.equal(service.snapshot.account?.id, secondAuth.userId);
  assert.equal(service.snapshot.homeId, '1');
  assert.deepEqual(sceneIds(service.snapshot), []);
  assert.ok(service.snapshot.scenesError);
  assert.ok(
    emitted.slice(boundary).every((snapshot) => !sceneIds(snapshot).includes(scene('1').id)),
  );
});

for (const boundary of ['logout', 'demo', 'login'] as const) {
  test(`${boundary} clears the in-memory scene cache before a later login`, async () => {
    const { client, service } = await fixture();
    if (boundary === 'logout') await service.logout();
    else if (boundary === 'demo') await service.setDemo(true);
    else await service.loginStart();
    client.scenesHandler = fail;
    await service.init(auth);
    assert.equal(service.snapshot.mode, 'live');
    assert.deepEqual(sceneIds(service.snapshot), []);
    assert.ok(service.snapshot.scenesError);
  });
}

for (const outcome of ['success', 'failure'] as const) {
  test(`late scene ${outcome} after a household change cannot replace the new household list or hint`, async () => {
    const { client, emitted, service } = await fixture();
    const started = deferred<void>();
    const release = deferred<CloudScene[]>();
    client.scenesHandler = async (homeId) => {
      if (homeId === '1') {
        started.resolve();
        return release.promise;
      }
      return [scene(homeId)];
    };
    const oldRefresh = service.refresh();
    await started.promise;
    const switched = service.selectHome('2');
    const sinceSwitch = emitted.length;
    if (outcome === 'success') release.resolve([{ ...scene('1'), id: 'late-old-scene' }]);
    else release.reject(new Error('late-old-household-error'));
    await Promise.all([oldRefresh, switched]);
    assert.equal(service.snapshot.homeId, '2');
    assert.deepEqual(sceneIds(service.snapshot), [scene('2').id]);
    assert.equal(service.snapshot.scenesError, undefined);
    assert.ok(
      emitted
        .slice(sinceSwitch)
        .every((snapshot) => snapshot.scenes.every((item) => item.homeId === snapshot.homeId)),
    );
  });
}

test('a late scene response after logout cannot populate a newly initialized account or its cache', async () => {
  const { client, emitted, service } = await fixture();
  const started = deferred<void>();
  const release = deferred<CloudScene[]>();
  client.scenesHandler = async (_homeId, accountId) => {
    if (accountId === auth.userId) {
      started.resolve();
      return release.promise;
    }
    throw new Error('new-account-offline');
  };
  const oldRefresh = service.refresh();
  await started.promise;
  await service.logout();
  const boundary = emitted.length;
  const newLogin = service.init(secondAuth);
  release.resolve([{ ...scene('1'), id: 'late-old-account' }]);
  await Promise.all([oldRefresh, newLogin]);
  assert.equal(service.snapshot.account?.id, secondAuth.userId);
  assert.deepEqual(sceneIds(service.snapshot), []);
  assert.ok(emitted.slice(boundary).every((snapshot) => snapshot.scenes.length === 0));
});

test('automatic household fallback clears old household scenes before a failed scene refresh', async () => {
  const { client, emitted, service } = await fixture();
  client.homeIds = ['2'];
  client.scenesHandler = fail;
  const boundary = emitted.length;
  await service.refresh();
  assert.equal(service.snapshot.homeId, '2');
  assert.deepEqual(sceneIds(service.snapshot), []);
  assert.ok(service.snapshot.scenesError);
  assert.ok(
    emitted
      .slice(boundary)
      .every((snapshot) => snapshot.scenes.every((item) => item.homeId === snapshot.homeId)),
  );
});

test('removing all households clears cached household scenes and their stale error hint', async () => {
  const { client, service } = await fixture();
  client.scenesHandler = fail;
  await service.refresh();
  assert.ok(service.snapshot.scenesError);
  client.homeIds = [];
  await service.refresh();
  assert.equal(service.snapshot.homeId, '');
  assert.deepEqual(sceneIds(service.snapshot), []);
  assert.equal(service.snapshot.scenesError, undefined);
});

test('scene responses cannot cache other household entries or retain mutable client aliases', async () => {
  const { client, service } = await fixture();
  const response = [scene('1'), scene('2')];
  client.scenesHandler = async () => response;
  await service.refresh();
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  response[0].name = 'changed outside the service';
  client.scenesHandler = fail;
  await service.selectHome('2');
  await service.selectHome('1');
  assert.deepEqual(sceneIds(service.snapshot), [scene('1').id]);
  assert.equal(service.snapshot.scenes[0].name, '场景 1');
});

test('scene cache retains at most twenty household scopes and evicts the oldest list', async () => {
  const { client, service } = await fixture();
  client.homeIds = Array.from({ length: 22 }, (_, index) => String(index + 1));
  await service.refresh();
  for (const homeId of client.homeIds.slice(1)) await service.selectHome(homeId);
  client.scenesHandler = fail;
  const evicted = service.selectHome('1');
  assert.deepEqual(sceneIds(service.snapshot), [scene('22').id]);
  await evicted;
  assert.deepEqual(sceneIds(service.snapshot), []);
  const retained = service.selectHome('22');
  assert.deepEqual(sceneIds(service.snapshot), []);
  await retained;
  assert.deepEqual(sceneIds(service.snapshot), [scene('22').id]);
});
