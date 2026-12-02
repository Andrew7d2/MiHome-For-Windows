import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createSocket, type RemoteInfo } from 'node:dgram';
import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import type { NetworkInterfaceInfo } from 'node:os';
import { MiotLan, lanLocalAddress } from '../electron/protocol/lan';
import { MijiaClient, normalizeDevices } from '../electron/protocol/client';
import { ProtocolError, type AuthSession, type SpecProperty } from '../electron/protocol/types';

const did = '9007199254740993';
const token = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const query = { did, siid: 2, piid: 1 };
const credential = {
  did,
  token: token.toString('hex'),
  localip: '127.0.0.1',
  model: 'fixture.light.v2',
  isOnline: true,
};
const signal = () => new AbortController().signal;
const md5 = (data: Buffer) => createHash('md5').update(data).digest();
const key = md5(token),
  iv = md5(Buffer.concat([key, token]));
interface Rpc {
  id: number;
  method: string;
  params: unknown;
}
function encode(payload: unknown, deviceId = did, timestamp = 123456): Buffer {
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload))),
    cipher.final(),
  ]);
  const packet = Buffer.alloc(32 + encrypted.length);
  packet.writeUInt16BE(0x2131);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeBigUInt64BE(BigInt(deviceId), 4);
  packet.writeUInt32BE(timestamp, 12);
  token.copy(packet, 16);
  encrypted.copy(packet, 32);
  md5(packet).copy(packet, 16);
  return packet;
}
function decode(packet: Buffer, expectedDid = did): Rpc {
  assert.equal(packet.readBigUInt64BE(4), BigInt(expectedDid));
  const copy = Buffer.from(packet);
  token.copy(copy, 16);
  assert.deepEqual(md5(copy), packet.subarray(16, 32));
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  const clear = Buffer.concat([decipher.update(packet.subarray(32)), decipher.final()]);
  return JSON.parse(clear.toString().replace(/\0+$/, '')) as Rpc;
}
function propertyResult(rpc: Rpc) {
  return (rpc.params as (typeof query)[]).map((entry) => ({ ...entry, code: 0, value: true }));
}
async function simulator(
  t: TestContext,
  handler?: (rpc: Rpc, reply: (packet: Buffer) => void) => void,
) {
  const socket = createSocket('udp4');
  const calls: Rpc[] = [];
  const errors: unknown[] = [];
  let hellos = 0;
  socket.on('message', (packet, info) => {
    const reply = (value: Buffer) => socket.send(value, info.port, info.address);
    try {
      if (packet.length === 32) {
        hellos++;
        assert.equal(
          packet.toString('hex'),
          '21310020ffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        );
        const hello = Buffer.alloc(32, 0xff);
        hello.writeUInt16BE(0x2131);
        hello.writeUInt16BE(32, 2);
        hello.writeBigUInt64BE(BigInt(did), 4);
        hello.writeUInt32BE(123456, 12);
        reply(hello);
        return;
      }
      const rpc = decode(packet);
      calls.push(rpc);
      if (handler) handler(rpc, reply);
      else
        reply(
          encode({
            id: rpc.id,
            result:
              rpc.method === 'get_properties'
                ? propertyResult(rpc)
                : rpc.method === 'action'
                  ? { ...(rpc.params as object), code: 0 }
                  : (rpc.params as object[]).map((entry) => ({ ...entry, code: 0 })),
          }),
        );
    } catch (error) {
      errors.push(error);
    }
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  const address = socket.address();
  const lan = new MiotLan({
    route: (ip) => (ip === '127.0.0.1' ? '127.0.0.1' : undefined),
    port: address.port,
    timeoutMs: 100,
  });
  lan.replaceHome('1', [credential]);
  t.after(async () => {
    lan.close();
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    assert.deepEqual(errors, []);
  });
  return { lan, calls, socket, hellos: () => hellos };
}

const nic = {
  address: '192.168.10.2',
  netmask: '255.255.255.0',
  family: 'IPv4',
  internal: false,
} as NetworkInterfaceInfo;
test('LAN route accepts only exact directly connected private unicast targets', () => {
  const interfaces = { ethernet: [nic] };
  assert.equal(lanLocalAddress('192.168.10.3', interfaces), nic.address);
  for (const ip of [
    '192.168.10.2',
    '192.168.10.0',
    '192.168.10.255',
    '192.168.11.3',
    '10.0.0.3',
    '8.8.8.8',
    '127.0.0.1',
    '169.254.1.1',
    '224.0.0.1',
    '::1',
    'localhost',
    '192.168.10.3:54321',
  ])
    assert.equal(lanLocalAddress(ip, interfaces), undefined, ip);
  for (const netmask of ['0.0.0.0', '255.255.255.255', '255.255.255.254', '255.0.255.0'])
    assert.equal(lanLocalAddress('192.168.10.3', { ethernet: [{ ...nic, netmask }] }), undefined);
  assert.equal(
    lanLocalAddress('192.168.10.3', { ethernet: [{ ...nic, internal: true }] }),
    undefined,
  );
});

test('no credentials, offline, unsupported transports and ambiguous DIDs never produce UDP', async (t) => {
  const fixture = await simulator(t);
  for (const rows of [
    [],
    [{ ...credential, token: '0'.repeat(32) }],
    [{ ...credential, token: 'f'.repeat(32) }],
    [{ ...credential, token: 'not-a-token' }],
    [{ ...credential, isOnline: false }],
    [{ ...credential, model: 'chuangmi.camera.81ac1' }],
    [{ ...credential, model: 'xiaomi.wifispeaker.lx06' }],
    [{ ...credential, owner: { userid: '456' } }],
    [credential, credential, credential],
    [{ ...credential, did: '18446744073709551616' }],
  ]) {
    fixture.lan.replaceHome('1', rows);
    assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
  }
  assert.equal(fixture.hellos(), 0);
  assert.equal(fixture.calls.length, 0);
});

test('real loopback UDP reads use authenticated encrypted MIoT packets and exact uint64 DID', async (t) => {
  const fixture = await simulator(t);
  assert.deepEqual(await fixture.lan.read([query], signal()), {
    used: true,
    value: [{ ...query, code: 0, value: true }],
  });
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties'],
  );
  assert.equal(fixture.hellos(), 1);
});

test('reply authentication rejects tampering, replay IDs, stale timestamps and unrelated DIDs', async (t) => {
  const fixture = await simulator(t, (rpc, reply) => {
    const payload = { id: rpc.id, result: propertyResult(rpc) };
    const tampered = encode(payload);
    tampered[16] ^= 1;
    reply(tampered);
    reply(encode({ ...payload, id: rpc.id + 1 }));
    reply(encode(payload, '1234'));
    reply(encode(payload, did, 123400));
    const wrongLength = encode(payload);
    wrongLength.writeUInt16BE(32, 2);
    reply(wrongLength);
    reply(encode(payload));
  });
  assert.equal((await fixture.lan.read([query], signal())).used, true);
});

test('untrusted UDP source port is ignored, even with the correct token', async (t) => {
  const rogue = createSocket('udp4');
  await new Promise<void>((resolve) => rogue.bind(0, '127.0.0.1', resolve));
  t.after(() => rogue.close());
  const fixture = await simulator(t, (rpc) => {
    fixture.socket.once('message', () => {});
    void rpc;
  });
  fixture.socket.removeAllListeners('message');
  fixture.socket.on('message', (packet, info: RemoteInfo) => {
    if (packet.length === 32) {
      const hello = Buffer.alloc(32);
      hello.writeUInt16BE(0x2131);
      hello.writeUInt16BE(32, 2);
      hello.writeBigUInt64BE(BigInt(did), 4);
      hello.writeUInt32BE(123456, 12);
      fixture.socket.send(hello, info.port, info.address);
    } else {
      const rpc = decode(packet);
      rogue.send(encode({ id: rpc.id, result: propertyResult(rpc) }), info.port, info.address);
    }
  });
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
});

test('invalid and missing property results fall back, with a cooldown instead of repeated probes', async (t) => {
  const fixture = await simulator(t, (rpc, reply) =>
    reply(encode({ id: rpc.id, result: [{ ...query, piid: 9, code: 0, value: true }] })),
  );
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
  assert.equal(fixture.hellos(), 1);
});

test('confirmed local writes and actions have a read-only probe and a single mutation packet', async (t) => {
  const fixture = await simulator(t);
  assert.equal(
    (await fixture.lan.write(did, 'set_properties', [{ ...query, value: false }], query, signal()))
      .used,
    true,
  );
  assert.equal(
    (await fixture.lan.write(did, 'action', { did, siid: 3, aiid: 1, in: [] }, query, signal()))
      .used,
    true,
  );
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties', 'set_properties', 'get_properties', 'action'],
  );
  assert.equal(new Set(fixture.calls.map((rpc) => rpc.id)).size, 4);
});

test('unacknowledged write is never retried or silently sent through another transport', async (t) => {
  const fixture = await simulator(t, (rpc, reply) => {
    if (rpc.method === 'get_properties') reply(encode({ id: rpc.id, result: propertyResult(rpc) }));
  });
  await assert.rejects(
    fixture.lan.write(did, 'set_properties', [{ ...query, value: false }], query, signal()),
    (error: ProtocolError) =>
      error.kind === 'response' &&
      /尚未确认/.test(error.message) &&
      !error.message.includes(token.toString('hex')),
  );
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties', 'set_properties'],
  );
});

test('authenticated method-not-found permits cloud fallback; a rejected read never sends a write', async (t) => {
  const fixture = await simulator(t, (rpc, reply) =>
    reply(
      encode(
        rpc.method === 'get_properties'
          ? { id: rpc.id, result: propertyResult(rpc) }
          : { id: rpc.id, error: { code: -32601, message: 'method not found' } },
      ),
    ),
  );
  assert.deepEqual(
    await fixture.lan.write(did, 'action', { did, siid: 3, aiid: 1, in: [] }, query, signal()),
    { used: false },
  );
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties', 'action'],
  );
  fixture.lan.reset();
  fixture.lan.replaceHome('1', [credential]);
  fixture.socket.removeAllListeners('message');

  assert.deepEqual(await fixture.lan.write(did, 'action', {}, query, signal()), { used: false });
  assert.equal(fixture.calls.length, 2);
});

test('reset, revocation, abort and close cancel queued/in-flight work and erase route credentials', async (t) => {
  const fixture = await simulator(t, () => {});
  const abort = new AbortController();
  const pending = fixture.lan.read([query], abort.signal);
  const queued = fixture.lan.read([query], signal());
  fixture.lan.reset();
  await assert.rejects(pending, (error: ProtocolError) => error.kind === 'cancelled');
  await assert.rejects(queued, (error: ProtocolError) => error.kind === 'cancelled');
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
  fixture.lan.replaceHome('1', [credential]);
  abort.abort();
  await assert.rejects(
    fixture.lan.read([query], abort.signal),
    (error: ProtocolError) => error.kind === 'cancelled',
  );
  fixture.lan.replaceHome('1', []);
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
  fixture.lan.close();
  fixture.lan.replaceHome('1', [credential]);
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
});

test('transactions for the same device serialize', async (t) => {
  const endpoints = new Set<number>();
  let active = 0,
    peak = 0;
  const fixture = await simulator(t, (rpc, reply) => {
    active++;
    peak = Math.max(active, peak);
    setTimeout(() => {
      active--;
      reply(encode({ id: rpc.id, result: propertyResult(rpc) }));
    }, 5);
  });
  fixture.socket.on('message', (_packet, info) => endpoints.add(info.port));
  const results = await Promise.all(
    Array.from({ length: 6 }, () => fixture.lan.read([query], signal())),
  );
  assert.equal(
    results.every((result) => result.used),
    true,
  );
  assert.equal(fixture.calls.length, 6);
  assert.equal(endpoints.size, 6);
  assert.equal(peak, 1);
});

test('independent local devices have at most three live UDP transactions', async (t) => {
  const sockets = Array.from({ length: 6 }, () => createSocket('udp4'));
  let port = 0,
    active = 0,
    peak = 0;
  const rows = [];
  const errors: unknown[] = [];
  for (const [index, socket] of sockets.entries()) {
    const address = `127.0.0.${index + 2}`;
    const deviceId = (BigInt(did) + BigInt(index)).toString();
    rows.push({ ...credential, localip: address, did: deviceId });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(port, address, resolve);
    });
    port ||= socket.address().port;
    socket.on('message', (packet, info) => {
      try {
        if (packet.length === 32) {
          active++;
          peak = Math.max(peak, active);
          const hello = Buffer.alloc(32);
          hello.writeUInt16BE(0x2131);
          hello.writeUInt16BE(32, 2);
          hello.writeBigUInt64BE(BigInt(deviceId), 4);
          hello.writeUInt32BE(123456, 12);
          socket.send(hello, info.port, info.address);
        } else {
          const rpc = decode(packet, deviceId);
          setTimeout(() => {
            active--;
            socket.send(
              encode({ id: rpc.id, result: propertyResult(rpc) }, deviceId),
              info.port,
              info.address,
            );
          }, 10);
        }
      } catch (error) {
        errors.push(error);
      }
    });
  }
  const lan = new MiotLan({ route: () => '127.0.0.1', port, timeoutMs: 300 });
  lan.replaceHome('1', rows);
  t.after(async () => {
    lan.close();
    await Promise.all(
      sockets.map((socket) => new Promise<void>((resolve) => socket.close(() => resolve()))),
    );
  });
  const results = await Promise.all(
    rows.map((row) => lan.read([{ ...query, did: row.did }], signal())),
  );
  assert.equal(
    results.every((result) => result.used),
    true,
  );
  assert.equal(peak, 3);
  assert.deepEqual(errors, []);
});

test('a missing credential or a route change never dispatches a write', async (t) => {
  const fixture = await simulator(t);
  assert.deepEqual(await fixture.lan.write(did, 'set_properties', [], undefined, signal()), {
    used: false,
  });
  const isolated = new MiotLan({ route: () => undefined });
  t.after(() => isolated.close());
  isolated.replaceHome('1', [credential]);
  assert.deepEqual(await isolated.write(did, 'action', {}, query, signal()), { used: false });
  assert.equal(fixture.calls.length, 0);
});

const auth: AuthSession = {
  userId: '123',
  cUserId: 'fixture',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture',
  deviceId: 'fixture',
  pass_o: 'fixture',
  ua: 'fixture',
  expireTime: 9999999999999,
  saveTime: 0,
};
const property: SpecProperty = {
  key: '2.1',
  siid: 2,
  piid: 1,
  name: 'on',
  description: '开关',
  service: 'light',
  serviceDescription: '灯',
  format: 'bool',
  access: ['read', 'write'],
};
async function clientFixture(t: TestContext, lan: MiotLan, options: { homeOwner?: string } = {}) {
  const calls: string[] = [];
  const client = new MijiaClient({
    lan,
    fetch: (async (url) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      const result = path.endsWith('/gethome_merged')
        ? { homelist: [{ id: '1', uid: options.homeOwner ?? '123', dids: [did] }] }
        : path.endsWith('/home_device_list')
          ? { device_info: [{ ...credential, name: '测试灯' }], has_more: false }
          : path.endsWith('/prop/get')
            ? [{ ...query, code: 0, value: false }]
            : [{ ...query, code: 0 }];
      return new Response(JSON.stringify({ code: 0, result }));
    }) as typeof fetch,
  });
  t.after(() => client.close());
  client.setSession(auth);
  const devices = await client.listDevices('1');
  assert.equal(JSON.stringify(devices).includes('localip'), false);
  assert.equal(JSON.stringify(devices).includes(token.toString('hex')), false);
  return { client, calls };
}

test('client automatically uses LAN and keeps token/IP out of device data', async (t) => {
  const fixture = await simulator(t);
  const { client, calls } = await clientFixture(t, fixture.lan);
  assert.deepEqual(await client.readProperties([query]), [{ ...query, code: 0, value: true }]);
  assert.deepEqual(await client.writeProperty(query, false, property), {
    status: 'confirmed',
    code: 0,
  });
  assert.equal(
    calls.some((path) => path.includes('/miotspec/')),
    false,
  );
  assert.equal(JSON.stringify(normalizeDevices([credential], undefined)).includes('token'), false);
});

test('client reads fall back safely, but ambiguous local writes never call cloud set', async (t) => {
  const fixture = await simulator(t, (rpc, reply) => {
    if (rpc.method === 'get_properties') reply(encode({ id: rpc.id, result: propertyResult(rpc) }));
  });
  const { client, calls } = await clientFixture(t, fixture.lan);
  await assert.rejects(
    client.writeProperty(query, false, property),
    (error: ProtocolError) => error.kind === 'response',
  );
  assert.equal(
    calls.some((path) => path.endsWith('/prop/set')),
    false,
  );

  assert.deepEqual(await client.readProperties([query]), [{ ...query, code: 0, value: false }]);
  assert.equal(calls.filter((path) => path.endsWith('/prop/get')).length, 1);
});

test('a rejected read-only capability probe falls back without sending a local mutation', async (t) => {
  const fixture = await simulator(t, (rpc, reply) =>
    reply(encode({ id: rpc.id, result: [{ ...query, code: -4001 }] })),
  );
  const { client, calls } = await clientFixture(t, fixture.lan);
  assert.deepEqual(await client.writeProperty(query, false, property), {
    status: 'confirmed',
    code: 0,
  });
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties'],
  );
  assert.equal(calls.filter((path) => path.endsWith('/prop/set')).length, 1);
});

test('a verified missing write method permits exactly one cloud mutation', async (t) => {
  const fixture = await simulator(t, (rpc, reply) =>
    reply(
      encode(
        rpc.method === 'get_properties'
          ? { id: rpc.id, result: propertyResult(rpc) }
          : { id: rpc.id, error: { code: -32601 } },
      ),
    ),
  );
  const { client, calls } = await clientFixture(t, fixture.lan);
  assert.deepEqual(await client.writeProperty(query, false, property), {
    status: 'confirmed',
    code: 0,
  });
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties', 'set_properties'],
  );
  assert.equal(calls.filter((path) => path.endsWith('/prop/set')).length, 1);
});

test('switching accounts cancels private LAN work instead of delivering an old-account result', async (t) => {
  let observed: () => void = () => {};
  const received = new Promise<void>((resolve) => {
    observed = resolve;
  });
  const fixture = await simulator(t, () => observed());
  const { client, calls } = await clientFixture(t, fixture.lan);
  const pending = client.readProperties([query]);
  await received;
  client.setSession({ ...auth, userId: '456' });
  await assert.rejects(pending, (error: ProtocolError) => error.kind === 'cancelled');
  assert.equal(
    calls.some((path) => path.endsWith('/prop/get')),
    false,
  );
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
});

test('an account switch in the LAN-to-cloud gap cannot send an old property or action on the new account', async (t) => {
  for (const operation of ['property', 'action']) {
    const fixture = await simulator(t);
    const { client, calls } = await clientFixture(t, fixture.lan);
    fixture.lan.reset();
    const action = {
      siid: 3,
      aiid: 1,
      name: 'start',
      description: '开始',
      service: 'light',
      serviceDescription: '灯',
      in: [],
      out: [],
    };
    const pending =
      operation === 'property'
        ? client.writeProperty(query, false, property)
        : client.runAction({ did, siid: 3, aiid: 1 }, [], action, {
            model: credential.model,
            specType: '',
            description: '',
            properties: [property],
            actions: [action],
          });
    client.setSession({ ...auth, userId: '456' });
    await assert.rejects(pending, (error: ProtocolError) => error.kind === 'cancelled');
    assert.equal(
      calls.some((path) => path.endsWith('/prop/set') || path.endsWith('/miotspec/action')),
      false,
    );
    assert.equal(fixture.hellos(), 0);
  }
});

test('shared homes preserve cloud permission checks instead of using a returned local token', async (t) => {
  const fixture = await simulator(t);
  const { client, calls } = await clientFixture(t, fixture.lan, { homeOwner: '456' });
  assert.deepEqual(await client.readProperties([query]), [{ ...query, code: 0, value: false }]);
  assert.deepEqual(await client.writeProperty(query, false, property), {
    status: 'confirmed',
    code: 0,
  });
  assert.equal(calls.filter((path) => path.endsWith('/prop/get')).length, 1);
  assert.equal(calls.filter((path) => path.endsWith('/prop/set')).length, 1);
  assert.equal(fixture.hellos(), 0);
});

test('home ownership revocation removes private LAN credentials before the next command', async (t) => {
  const fixture = await simulator(t);
  const options = { homeOwner: '123' };
  const { client } = await clientFixture(t, fixture.lan, options);
  options.homeOwner = '456';
  await client.listHomes();
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
  assert.equal(fixture.hellos(), 0);
});

test('cached home resolution cannot continue a device query under another account', async (t) => {
  const fixture = await simulator(t);
  const { client, calls } = await clientFixture(t, fixture.lan);
  calls.length = 0;
  const pending = client.listDevices('1');
  client.setSession({ ...auth, userId: '456' });
  await assert.rejects(pending, (error: ProtocolError) => error.kind === 'cancelled');
  assert.deepEqual(calls, []);
});

test('changing homes cancels a read-only preflight before its mutation can be dispatched', async (t) => {
  let observed: () => void = () => {};
  const received = new Promise<void>((resolve) => {
    observed = resolve;
  });
  const fixture = await simulator(t, () => observed());
  const { client, calls } = await clientFixture(t, fixture.lan);
  const pending = client.writeProperty(query, false, property);
  await received;
  client.cancelPendingRequests();
  await assert.rejects(pending, (error: ProtocolError) => error.kind === 'cancelled');
  assert.deepEqual(
    fixture.calls.map((rpc) => rpc.method),
    ['get_properties'],
  );
  assert.equal(
    calls.some((path) => path.endsWith('/prop/set')),
    false,
  );
  assert.equal(client.getSession()?.userId, auth.userId);
  assert.deepEqual(await fixture.lan.read([query], signal()), { used: false });
});
