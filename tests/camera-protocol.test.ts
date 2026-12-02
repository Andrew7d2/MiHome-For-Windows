import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { prepareCameraSource, type CameraQuality } from '../electron/protocol/camera';
import { ProtocolError } from '../electron/protocol/types';

const camera = { did: 'camera-1', model: 'chuangmi.camera.81ac1', ip: '192.168.1.10' };
const devicePublic = Buffer.from(
  generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x!,
  'base64url',
).toString('hex');
const response = (vendor = 4) => ({
  vendor: { vendor, vendor_params: { p2p_id: 'UID-camera_1' } },
  public_key: devicePublic,
  sign: 'opaque-fixture-signature+/=',
});

test('native Xiaomi negotiation sends only the public key and exports exact matching NaCl raw keys', async () => {
  const calls: { path: string; payload: unknown; timeout?: number }[] = [];
  const sources: URL[] = [];
  for (const model of ['chuangmi.camera.81ac1', 'isa.camera.cw501d']) {
    const source = new URL(
      await prepareCameraSource({ ...camera, model }, 'hd', async (path, payload, timeout) => {
        calls.push({ path, payload, timeout });
        return response();
      }),
    );
    sources.push(source);
    assert.equal(source.protocol, 'xiaomi:');
    assert.equal(source.hostname, camera.ip);
    assert.equal(source.username, '');
    assert.equal(source.password, '');
    assert.equal(source.searchParams.get('model'), model);
    assert.equal(source.searchParams.get('vendor'), 'cs2');
    assert.equal(source.searchParams.get('subtype'), 'hd');
    assert.equal(source.searchParams.get('audio'), '0');
    assert.equal(source.searchParams.has('uid'), false);
    assert.equal(source.searchParams.has('channel'), false);
    assert.equal(source.searchParams.get('device_public'), devicePublic);
    assert.equal(source.searchParams.get('sign'), response().sign);
    const publicHex = source.searchParams.get('client_public')!;
    const privateHex = source.searchParams.get('client_private')!;
    assert.match(publicHex, /^[0-9a-f]{64}$/);
    assert.match(privateHex, /^[0-9a-f]{64}$/);

    const rawPrivate = createPrivateKey({
      key: Buffer.concat([
        Buffer.from('302e020100300506032b656e04220420', 'hex'),
        Buffer.from(privateHex, 'hex'),
      ]),
      type: 'pkcs8',
      format: 'der',
    });
    assert.equal(
      Buffer.from(createPublicKey(rawPrivate).export({ format: 'jwk' }).x!, 'base64url').toString(
        'hex',
      ),
      publicHex,
    );
    const call = calls.at(-1)!;
    assert.equal(call.path, '/v2/device/miss_get_vendor');
    assert.equal(call.timeout, 8000);
    assert.deepEqual(call.payload, {
      app_pubkey: publicHex,
      did: camera.did,
      support_vendors: 'TUTK_CS2_MTP',
    });
    assert.equal(JSON.stringify(call).includes(privateHex), false);
  }
  assert.notEqual(
    sources[0].searchParams.get('client_public'),
    sources[1].searchParams.get('client_public'),
  );
});

test('TUTK uses only the actual cloud-provided UID and preserves opaque signed credentials', async () => {
  const source = new URL(await prepareCameraSource(camera, 'sd', async () => response(1)));
  assert.equal(source.searchParams.get('vendor'), 'tutk');
  assert.equal(source.searchParams.get('uid'), 'UID-camera_1');
  assert.equal(source.searchParams.get('subtype'), 'sd');
  for (const uid of [undefined, '', 'bad uid', 'bad\nuid', '../remote', 'x'.repeat(129)])
    await assert.rejects(
      prepareCameraSource(camera, 'sd', async () => ({
        ...response(1),
        vendor: { vendor: 1, vendor_params: { p2p_id: uid } },
      })),
      (error: ProtocolError) => error.kind === 'response',
    );
});

test('invalid addresses, models, identifiers and quality fail before contacting the cloud', async () => {
  let calls = 0;
  const request = async () => {
    calls++;
    return response();
  };
  for (const ip of [
    '8.8.8.8',
    '127.0.0.1',
    '169.254.1.1',
    '172.15.1.1',
    '172.32.1.1',
    '192.169.1.1',
    'localhost',
    '192.168.1.1:1234',
    '192.168.1.1/path',
    '192.168.01.1',
    '::1',
    'fe80::1',
    '10.0.0.1@evil.example',
  ])
    await assert.rejects(
      prepareCameraSource({ ...camera, ip }, 'sd', request),
      (error: ProtocolError) => error.kind === 'validation',
    );
  await assert.rejects(
    prepareCameraSource({ ...camera, model: 'unknown.light.fake' }, 'sd', request),
    (error: ProtocolError) => error.kind === 'unsupported',
  );
  await assert.rejects(
    prepareCameraSource({ ...camera, did: 'bad\nidentifier' }, 'sd', request),
    (error: ProtocolError) => error.kind === 'validation',
  );
  await assert.rejects(
    prepareCameraSource(camera, 'ultra' as CameraQuality, request),
    (error: ProtocolError) => error.kind === 'validation',
  );
  assert.equal(calls, 0);
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.0.1'])
    assert.equal(new URL(await prepareCameraSource({ ...camera, ip }, 'sd', request)).hostname, ip);
});

test('unknown vendors and malformed cloud responses never become playable sources', async () => {
  for (const vendor of [undefined, null, '4', 0, 3, 6, 255])
    await assert.rejects(
      prepareCameraSource(camera, 'sd', async () => ({ ...response(), vendor: { vendor } })),
      (error: ProtocolError) => error.kind === 'unsupported',
    );
  for (const malformed of [null, [], 'credential-bearing-error', { result: response() }])
    await assert.rejects(
      prepareCameraSource(camera, 'sd', async () => malformed),
      ProtocolError,
    );
});

test('invalid or low-order X25519 public keys and unbounded signatures are rejected without echoing secrets', async () => {
  for (const public_key of [
    undefined,
    123,
    'ab'.repeat(31),
    'ab'.repeat(33),
    'gg'.repeat(32),
    '00'.repeat(32),
    '01' + '00'.repeat(31),
  ])
    await assert.rejects(
      prepareCameraSource(camera, 'sd', async () => ({ ...response(), public_key })),
      (error: ProtocolError) =>
        error.kind === 'response' && !error.message.includes(String(public_key)),
    );
  for (const sign of [undefined, {}, '', 'private\nsign', 'private sign', '签名', 'x'.repeat(2049)])
    await assert.rejects(
      prepareCameraSource(camera, 'sd', async () => ({ ...response(), sign })),
      (error: ProtocolError) => error.kind === 'response' && !/private|2049/.test(error.message),
    );
});

test('request failures preserve actionable kinds while removing upstream credentials from messages', async () => {
  for (const kind of ['auth', 'timeout', 'cancelled', 'network', 'response'] as const)
    await assert.rejects(
      prepareCameraSource(camera, 'sd', async () => {
        throw new ProtocolError('serviceToken=private-secret', kind, -6);
      }),
      (error: ProtocolError) => error.kind === kind && !/private|serviceToken/.test(error.message),
    );
  await assert.rejects(
    prepareCameraSource(camera, 'sd', async () => {
      throw new Error('client_private=private-secret');
    }),
    (error: ProtocolError) => error.kind === 'network' && !/private|secret/.test(error.message),
  );
});
