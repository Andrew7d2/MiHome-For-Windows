import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createCipheriv } from 'node:crypto';
import { build } from 'esbuild';
import {
  cameraSharedKey,
  decodeCameraCommand,
  encodeCameraCommand,
  hsalsa20,
} from '../electron/camera-crypto';

test('X25519 and HSalsa20 match published NaCl agreement vector', () => {
  const secret = '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a';
  const peer = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f';
  const expected = '1b27556473e985d462cd51197a9a46c76009549eac6474f206c4ee0844f68389';
  assert.equal(cameraSharedKey(secret, peer).toString('hex'), expected);
  assert.equal(
    hsalsa20(
      Buffer.from('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742', 'hex'),
    ).toString('hex'),
    expected,
  );
  assert.throws(() => cameraSharedKey(secret, '00'.repeat(32)));
  assert.throws(() => cameraSharedKey('bad', peer));
});

test('camera encryption works in Electron without a native ChaCha20 cipher', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-crypto-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    await rm(directory, { recursive: true, force: true });
  });
  const file = path.join(directory, 'crypto.cjs');
  await build({
    entryPoints: ['electron/camera-crypto.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: file,
  });
  const electron = createRequire(import.meta.url)('electron') as string;
  const { stdout } = await promisify(execFile)(
    electron,
    [
      '-e',
      "const c=require(process.argv[1]);console.log(c.encodeCameraCommand(Buffer.alloc(64),Buffer.alloc(32),Buffer.alloc(8)).subarray(8).toString('hex'))",
      file,
    ],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      timeout: 15000,
    },
  );
  assert.equal(
    stdout.trim(),
    '76b8e0ada0f13d90405d6ae55386bd28bdd219b8a08ded1aa836efcc8b770dc7da41597c5157488d7724e03fb8d84a376a43b8f41518a11cc387b669b2ee6586',
  );
});

test('camera encryption matches the independent native cipher across block boundaries', () => {
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const nonce = Buffer.from('f1e2d3c4b5a69788', 'hex');
  for (const size of [0, 1, 63, 64, 65, 4097]) {
    const plain = Buffer.from(Array.from({ length: size }, (_, i) => i % 251));
    const cipher = createCipheriv('chacha20', key, Buffer.concat([Buffer.alloc(8), nonce]));
    const expected = Buffer.concat([cipher.update(plain), cipher.final()]);
    const encoded = encodeCameraCommand(plain, key, nonce);
    assert.deepEqual(encoded.subarray(8), expected);
    assert.deepEqual(decodeCameraCommand(encoded, key), plain);
  }
});

test('raw ChaCha20 counter zero matches the published zero-key block without an authentication tag', () => {
  const encoded = encodeCameraCommand(Buffer.alloc(64), Buffer.alloc(32), Buffer.alloc(8));
  assert.equal(
    encoded.toString('hex'),
    '000000000000000076b8e0ada0f13d90405d6ae55386bd28bdd219b8a08ded1aa836efcc8b770dc7da41597c5157488d7724e03fb8d84a376a43b8f41518a11cc387b669b2ee6586',
  );
  assert.deepEqual(decodeCameraCommand(encoded, Buffer.alloc(32)), Buffer.alloc(64));
  assert.throws(() => decodeCameraCommand(Buffer.alloc(7), Buffer.alloc(32)));
  assert.notDeepEqual(
    encodeCameraCommand(Buffer.alloc(8), Buffer.alloc(32)),
    encodeCameraCommand(Buffer.alloc(8), Buffer.alloc(32)),
  );
});
