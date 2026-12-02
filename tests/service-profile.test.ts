import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import type { Snapshot } from '../shared/types';
import type { AuthSession, MijiaClient } from '../electron/protocol';

const auth: AuthSession = {
  userId: 'profile-user',
  cUserId: 'fixture-cuid',
  serviceToken: 'fixture-token',
  passToken: 'fixture-pass-token',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  ua: 'fixture-agent',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass-o',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
class MemoryStore extends Store {
  data = new Map<string, unknown>();
  constructor() {
    super('profile-memory-only');
  }
  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.data.get(name) ?? fallback) as T);
  }
  override async save(name: string, data: unknown) {
    this.data.set(name, structuredClone(data));
  }
}
class ProfileClient {
  session?: AuthSession;
  profileCalls = 0;
  profileHandler = async (): Promise<{ id: string; name: string }> => ({
    id: this.session!.userId,
    name: '米家用户',
  });
  setSession(session?: AuthSession) {
    this.session = session;
  }
  getSession() {
    return this.session ? { ...this.session } : undefined;
  }
  async getAccountProfile() {
    this.profileCalls++;
    return this.profileHandler();
  }
  async listHomes() {
    return ['1', '2'].map((id) => ({ id, uid: '123', name: `家 ${id}`, dids: [], rooms: [] }));
  }
  async listDevices() {
    return [];
  }
  async listScenes() {
    return [];
  }
  async beginQrLogin() {
    this.session = { ...auth };
    return { status: 'authenticated' as const };
  }
}
function fixture() {
  const client = new ProfileClient(),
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

test('service publishes the signed-in ID before optional profile loading and caches only public profile fields', async () => {
  const { service, client, emitted } = fixture();
  const profile = deferred<{ id: string; name: string }>();
  client.profileHandler = () => profile.promise;
  const result = await service.init(auth);
  assert.equal(result.mode, 'live');
  assert.deepEqual(result.account, { id: auth.userId, name: '' });
  assert.equal(result.homes.length, 2);
  assert.ok(
    emitted.some((snapshot) => snapshot.mode === 'live' && snapshot.account?.id === auth.userId),
  );
  profile.resolve({ id: auth.userId, name: '真实昵称', serviceToken: 'must-not-copy' } as {
    id: string;
    name: string;
  });
  await settle();
  assert.deepEqual(service.snapshot.account, { id: auth.userId, name: '真实昵称' });
  assert.equal(client.profileCalls, 1);
  assert.ok(!JSON.stringify(emitted).includes('must-not-copy'));
  await service.refresh();
  await settle();
  assert.equal(client.profileCalls, 1);
  assert.equal(service.snapshot.account?.name, '真实昵称');
});

test('profile caching expires after five minutes and does not mix account identities', async (context) => {
  let now = 1_800_000_000_000;
  context.mock.method(Date, 'now', () => now);
  const { service, client } = fixture();
  await service.init(auth);
  await settle();
  now += 5 * 60_000 - 1;
  await service.refresh();
  await settle();
  assert.equal(client.profileCalls, 1);
  now += 2;
  await service.refresh();
  await settle();
  assert.equal(client.profileCalls, 2);
  await service.init({ ...auth, userId: 'another-user' });
  await settle();
  assert.equal(client.profileCalls, 3);
  assert.equal(service.snapshot.account?.id, 'another-user');
});

test('an empty verified nickname remains empty and profile failure does not block household success', async () => {
  const { service, client } = fixture();
  client.profileHandler = async () => ({ id: auth.userId, name: '' });
  await service.init(auth);
  await settle();
  assert.deepEqual(service.snapshot.account, { id: auth.userId, name: '' });
  const other = fixture();
  other.client.profileHandler = async () => {
    throw new Error('unavailable account endpoint');
  };
  const result = await other.service.init(auth);
  await settle();
  assert.equal(result.mode, 'live');
  assert.equal(result.homes.length, 2);
  assert.equal(other.service.snapshot.account?.id, auth.userId);
  assert.equal(other.client.getSession()?.serviceToken, auth.serviceToken);
  assert.ok(!other.service.snapshot.notices.some((notice) => /登录|同步失败/.test(notice.title)));
});

test('a profile for a different account is discarded even if a faulty client returns it', async () => {
  const { service, client } = fixture();
  client.profileHandler = async () => ({ id: 'different-user', name: '不得显示' });
  await service.init(auth);
  await settle();
  assert.deepEqual(service.snapshot.account, { id: auth.userId, name: '' });
});

test('late profile completions after account change or logout cannot restore the previous identity', async () => {
  for (const logout of [false, true]) {
    const { service, client } = fixture();
    const old = deferred<{ id: string; name: string }>();
    client.profileHandler = () => old.promise;
    await service.init(auth);
    if (logout) await service.logout();
    else {
      client.profileHandler = async () => ({ id: 'new-user', name: '新账号' });
      await service.init({ ...auth, userId: 'new-user' });
      await settle();
    }
    const chosen = structuredClone(service.snapshot.account);
    old.resolve({ id: auth.userId, name: '旧账号' });
    await settle();
    assert.deepEqual(service.snapshot.account, chosen);
    assert.equal(service.snapshot.mode, logout ? 'disconnected' : 'live');
  }
});

test('a delayed profile from an older home generation cannot overwrite the current profile', async () => {
  const { service, client } = fixture();
  const old = deferred<{ id: string; name: string }>();
  client.profileHandler = () => old.promise;
  await service.init(auth);
  client.profileHandler = async () => ({ id: auth.userId, name: '当前资料' });
  await service.selectHome('2');
  await settle();
  assert.equal(service.snapshot.account?.name, '当前资料');
  old.resolve({ id: auth.userId, name: '过期资料' });
  await settle();
  assert.equal(service.snapshot.homeId, '2');
  assert.equal(service.snapshot.account?.name, '当前资料');
});

test('authenticated login completes and publishes ID while profile loading is still pending', async () => {
  const { service, client, emitted } = fixture();
  const delayed = deferred<{ id: string; name: string }>();
  client.profileHandler = () => delayed.promise;
  const result = await service.loginStart();
  assert.ok('status' in result && result.status === 'success');
  assert.equal(result.snapshot.mode, 'live');
  assert.equal(result.snapshot.account?.id, auth.userId);
  assert.ok(
    emitted.some((snapshot) => snapshot.mode === 'live' && snapshot.account?.id === auth.userId),
  );
  delayed.resolve({ id: auth.userId, name: '登录后昵称' });
  await settle();
  assert.equal(service.snapshot.account?.name, '登录后昵称');
});
