import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AccountVault, type AccountCipher } from '../electron/account-vault';
import { Store } from '../electron/store';
import type { AuthSession } from '../electron/protocol';

const now = 1_800_000_000_000;
const session = (id = 'user-a', extra: Partial<AuthSession> = {}): AuthSession => ({
  userId: id,
  cUserId: `cloud-${id}`,
  ssecurity: Buffer.alloc(16, 1).toString('base64'),
  serviceToken: `service-secret-${id}`,
  passToken: `pass-secret-${id}`,
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass-o',
  ua: 'fixture-ua',
  expireTime: now + 86_400_000,
  saveTime: now,
  ...extra,
});

function fakeCipher(): AccountCipher & { enabled: boolean; failEncrypt: boolean } {
  const value = {
    enabled: true,
    failEncrypt: false,
    available: () => value.enabled,
    encrypt: (text: string) => {
      if (value.failEncrypt) throw new Error('fixture secret must never be disclosed');
      const data = Buffer.from(text);
      return Buffer.concat([Buffer.from('fixture:'), Buffer.from(data.map((b) => b ^ 0xa5))]);
    },
    decrypt: (bytes: Buffer) => {
      if (bytes.subarray(0, 8).toString() !== 'fixture:')
        throw new Error('fixture secret must never be disclosed');
      return Buffer.from(bytes.subarray(8).map((b) => b ^ 0xa5)).toString();
    },
  };
  return value;
}

async function setup(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mihome-vault-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const store = new Store(directory);
  const cipher = fakeCipher();
  let time = now;
  const vault = new AccountVault(store, cipher, () => time);
  return {
    directory,
    store,
    cipher,
    vault,
    bytes: () => readFile(path.join(directory, 'account-sessions.bin')),
    setTime: (next: number) => {
      time = next;
    },
  };
}

test('encrypted account vault persists sessions but lists only safe metadata and returns detached copies', async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.vault.list(), []);
  await f.vault.remember(session(), '小米账号甲');
  const bytes = await f.bytes();
  assert.equal(bytes.includes(Buffer.from('service-secret')), false);
  assert.equal(bytes.includes(Buffer.from('pass-secret')), false);
  assert.deepEqual(await f.vault.list(), [{ id: 'user-a', name: '小米账号甲', lastUsed: now }]);
  const restored = new AccountVault(f.store, f.cipher, () => now + 5);
  const read = await restored.read('user-a');
  assert.deepEqual(read, session());
  read.serviceToken = 'mutated';
  assert.equal((await restored.read('user-a'))?.serviceToken, session().serviceToken);
  assert.equal((await restored.list())[0].lastUsed, now);
  assert.deepEqual(await f.bytes(), bytes);
  await restored.markUsed('user-a');
  assert.equal((await restored.list())[0].lastUsed, now + 5);
  await restored.remember(session('user-a', { serviceToken: 'refreshed-secret' }));
  assert.equal((await restored.list())[0].name, '小米账号甲');
  assert.equal((await restored.read('user-a'))?.serviceToken, 'refreshed-secret');
});

test('concurrent updates are serialized, the eight-account limit never evicts silently, and forget is scoped', async (t) => {
  const f = await setup(t);
  await Promise.all(Array.from({ length: 8 }, (_, i) => f.vault.remember(session(`user-${i}`))));
  assert.equal((await f.vault.list()).length, 8);
  const before = await f.bytes();
  await assert.rejects(f.vault.remember(session('ninth')), /最多保存 8/);
  assert.deepEqual(await f.bytes(), before);
  await f.vault.forget('user-3');
  await f.vault.remember(session('ninth'));
  assert.equal(await f.vault.read('user-3'), undefined);
  assert.equal((await f.vault.list()).length, 8);
  assert.ok(await f.vault.read('user-4'));
  assert.deepEqual(await readdir(f.directory), ['account-sessions.bin']);
});

test('account IDs are never used as paths and invalid identifiers or sessions cannot replace stored sessions', async (t) => {
  const f = await setup(t);
  await f.vault.remember(session('../../untrusted-path'));
  assert.ok(await f.vault.read('../../untrusted-path'));
  assert.deepEqual(await readdir(f.directory), ['account-sessions.bin']);
  const before = await f.bytes();
  for (const invalid of [
    session('bad\nidentifier'),
    session('', { serviceToken: '' }),
    session('bad-key', { ssecurity: 'invalid' }),
    session('bad-time', { saveTime: NaN }),
    session('large-token', { serviceToken: 'x'.repeat(16_385) }),
  ])
    await assert.rejects(f.vault.remember(invalid));
  await assert.rejects(f.vault.read('bad\nidentifier'), /账号标识/);
  await assert.rejects(f.vault.forget(''), /账号标识/);
  assert.deepEqual(await f.bytes(), before);
});

test('expired sessions without renewal credentials remain listed but cannot be selected or newly saved', async (t) => {
  const f = await setup(t);
  await f.vault.remember(session('user-a', { passToken: undefined }));
  const before = await f.bytes();
  f.setTime(now + 86_400_000);
  assert.equal((await f.vault.list()).length, 1);
  await assert.rejects(f.vault.read('user-a'), /过期.*重新扫码/);
  await assert.rejects(f.vault.remember(session('expired')), /过期.*重新扫码/);
  assert.deepEqual(await f.bytes(), before);
  await f.vault.forget('user-a');
  assert.deepEqual(await f.vault.list(), []);
});

test('an expired service token with a saved passport credential can be selected for automatic renewal', async (t) => {
  const f = await setup(t);
  await f.vault.remember(session());
  f.setTime(now + 86_400_000);
  assert.equal((await f.vault.read('user-a'))?.passToken, session().passToken);
});

test('unavailable credential encryption and encryption failures never overwrite an existing vault', async (t) => {
  const f = await setup(t);
  await f.vault.remember(session());
  const before = await f.bytes();
  f.cipher.enabled = false;
  await assert.rejects(f.vault.list(), /凭据加密暂不可用/);
  await assert.rejects(f.vault.read('user-a'), /凭据加密暂不可用/);
  await assert.rejects(f.vault.remember(session('other')), /凭据加密暂不可用/);
  await assert.rejects(f.vault.forget('user-a'), /凭据加密暂不可用/);
  assert.deepEqual(await f.bytes(), before);
  f.cipher.enabled = true;
  f.cipher.failEncrypt = true;
  await assert.rejects(f.vault.remember(session('other')), (error: unknown) => {
    assert.match(String(error), /凭据加密失败/);
    assert.equal(String(error).includes('fixture secret'), false);
    return true;
  });
  assert.deepEqual(await f.bytes(), before);
  f.cipher.failEncrypt = false;
  await f.vault.remember(session('other'));
  assert.equal((await f.vault.list()).length, 2);
});

test('corrupted cipher data or payloads are reported without replacing the file or exposing secret errors', async (t) => {
  const f = await setup(t);
  const entry = { id: 'user-a', name: '账号甲', lastUsed: now, session: session() };
  const invalid = [
    Buffer.from('corrupted encrypted payload'),
    Buffer.alloc(0),
    f.cipher.encrypt('not-json-service-secret'),
    f.cipher.encrypt(JSON.stringify({ version: 2, accounts: [entry] })),
    f.cipher.encrypt(JSON.stringify({ version: 1, accounts: [entry, entry] })),
    f.cipher.encrypt(JSON.stringify({ version: 1, accounts: [{ ...entry, id: 'different' }] })),
    f.cipher.encrypt(JSON.stringify({ version: 1, accounts: [{ ...entry, name: 'bad\nname' }] })),
    f.cipher.encrypt(JSON.stringify({ version: 1, accounts: [{ ...entry, lastUsed: null }] })),
    Buffer.alloc(2_000_001),
  ];
  for (const bytes of invalid) {
    await writeFile(path.join(f.directory, 'account-sessions.bin'), bytes);
    await assert.rejects(f.vault.list(), (error: unknown) => {
      assert.match(String(error), /损坏.*原文件已保留/);
      assert.equal(String(error).includes('secret'), false);
      return true;
    });
    await assert.rejects(f.vault.remember(session('other')), /损坏/);
    await assert.rejects(f.vault.forget('user-a'), /损坏/);
    assert.deepEqual(await f.bytes(), bytes);
  }
});

test('atomic write failure preserves the vault and does not poison subsequent queued operations', async (t) => {
  const f = await setup(t);
  await f.vault.remember(session());
  const before = await f.bytes();
  let failed = true;
  const flaky = new AccountVault(
    {
      directory: f.directory,
      atomic: async (name, bytes) => {
        if (failed) throw new Error('fixture write failure');
        await f.store.atomic(name, bytes);
      },
    },
    f.cipher,
    () => now,
  );
  await assert.rejects(flaky.remember(session('other')), /保存失败.*已保留/);
  assert.deepEqual(await f.bytes(), before);
  failed = false;
  await flaky.remember(session('other'));
  assert.equal((await flaky.list()).length, 2);
  await flaky.forget('not-saved');
  assert.equal((await flaky.list()).length, 2);
});
