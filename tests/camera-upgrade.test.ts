import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { prepareCameraSource } from '../electron/protocol/camera';

const publicKey = Buffer.from(
  generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x!,
  'base64url',
).toString('hex');
const negotiated = {
  vendor: { vendor: 4, vendor_params: { p2p_id: 'TEST-123456-CAM', init_string: 'ABCD' } },
  public_key: publicKey,
  sign: 'test-sign',
};
const device = { did: 'camera-fixture', model: 'chuangmi.camera.81ac1', ip: '192.168.2.10' };

test('original quality and the second lens are explicitly negotiated', async () => {
  const primary = new URL(await prepareCameraSource(device, 'full', async () => negotiated));
  assert.equal(primary.searchParams.get('subtype'), '3');
  assert.equal(primary.searchParams.has('channel'), false);
  const secondary = new URL(
    await prepareCameraSource(
      { ...device, model: 'isa.camera.cw501d' },
      'hd',
      async () => negotiated,
      'secondary',
    ),
  );
  assert.equal(secondary.searchParams.get('channel'), '2');
});
test('new camera models use the negotiated supported protocol', async () => {
  const source = new URL(
    await prepareCameraSource(
      { ...device, model: 'xiaomi.camera.newmodel' },
      'hd',
      async () => negotiated,
    ),
  );
  assert.equal(source.searchParams.get('vendor'), 'cs2');
});
test('remote provisioning preserves paired relay data and never dials a remote private address', async () => {
  const source = new URL(
    await prepareCameraSource(
      { ...device, ip: '' },
      'hd',
      async () => negotiated,
      'primary',
      false,
    ),
  );
  assert.equal(source.searchParams.get('local'), '0');
  assert.equal(source.hostname, '0.0.0.0');
  assert.equal(source.searchParams.get('p2p_id'), 'TEST-123456-CAM');
  assert.equal(source.searchParams.get('init_string'), 'ABCD');
  await assert.rejects(
    prepareCameraSource(
      { ...device, ip: '' },
      'hd',
      async () => ({ ...negotiated, vendor: { vendor: 1, vendor_params: { p2p_id: 'TEST' } } }),
      'primary',
      false,
    ),
    /局域网|协议/,
  );
});

test('relay provisioning accepts a bounded suffix without accepting malformed encoded data', async () => {
  const response = (init_string: string) => ({
    ...negotiated,
    vendor: { vendor: 4, vendor_params: { p2p_id: 'TEST-123456-CAM', init_string } },
  });
  const source = new URL(
    await prepareCameraSource(device, 'full', async () => response('ABCD:1'), 'primary', false),
  );
  assert.equal(source.searchParams.get('init_string'), 'ABCD:1');
  for (const encoded of ['ABC:1', 'ABCD:\n', 'ABCD:' + '1'.repeat(257)]) {
    await assert.rejects(
      prepareCameraSource(device, 'full', async () => response(encoded), 'primary', false),
      /异地连接信息/,
    );
  }
});
