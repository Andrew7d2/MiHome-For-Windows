import { UserVisibleError } from '../shared/errors';
import { createPrivateKey, createPublicKey, diffieHellman, randomBytes } from 'node:crypto';

const invalid = () => new UserVisibleError('摄像头安全连接参数无效。');
const rotate = (word: number, bits: number) => ((word << bits) | (word >>> (32 - bits))) >>> 0;

export function hsalsa20(key: Buffer): Buffer {
  if (key.length !== 32) throw invalid();
  const state = new Uint32Array(16);
  const constant = Buffer.from('expand 32-byte k');
  [0, 5, 10, 15].forEach((position, index) => {
    state[position] = constant.readUInt32LE(index * 4);
  });
  [1, 2, 3, 4, 11, 12, 13, 14].forEach((position, index) => {
    state[position] = key.readUInt32LE(index * 4);
  });
  const quarter = (a: number, b: number, c: number, d: number) => {
    state[b] ^= rotate((state[a] + state[d]) >>> 0, 7);
    state[c] ^= rotate((state[b] + state[a]) >>> 0, 9);
    state[d] ^= rotate((state[c] + state[b]) >>> 0, 13);
    state[a] ^= rotate((state[d] + state[c]) >>> 0, 18);
  };
  for (let round = 0; round < 10; round++) {
    quarter(0, 4, 8, 12);
    quarter(5, 9, 13, 1);
    quarter(10, 14, 2, 6);
    quarter(15, 3, 7, 11);
    quarter(0, 1, 2, 3);
    quarter(5, 6, 7, 4);
    quarter(10, 11, 8, 9);
    quarter(15, 12, 13, 14);
  }
  const result = Buffer.alloc(32);
  [0, 5, 10, 15, 6, 7, 8, 9].forEach((position, index) =>
    result.writeUInt32LE(state[position], index * 4),
  );
  state.fill(0);
  return result;
}

export function cameraSharedKey(privateHex: string, publicHex: string): Buffer {
  if (!/^[a-f0-9]{64}$/i.test(privateHex) || !/^[a-f0-9]{64}$/i.test(publicHex)) throw invalid();
  let shared: Buffer | undefined;
  try {
    shared = diffieHellman({
      privateKey: createPrivateKey({
        key: Buffer.concat([
          Buffer.from('302e020100300506032b656e04220420', 'hex'),
          Buffer.from(privateHex, 'hex'),
        ]),
        format: 'der',
        type: 'pkcs8',
      }),
      publicKey: createPublicKey({
        key: Buffer.concat([
          Buffer.from('302a300506032b656e032100', 'hex'),
          Buffer.from(publicHex, 'hex'),
        ]),
        format: 'der',
        type: 'spki',
      }),
    });
    return hsalsa20(shared);
  } catch {
    throw invalid();
  } finally {
    shared?.fill(0);
  }
}

function transform(payload: Buffer, key: Buffer, nonce: Buffer): Buffer {
  if (key.length !== 32 || nonce.length !== 8 || payload.length > 1024 * 1024) throw invalid();
  // Electron 未提供原始 ChaCha20；此协议使用 64 位计数器和 64 位 nonce。
  const initial = new Uint32Array(16);
  const constant = Buffer.from('expand 32-byte k');
  for (let i = 0; i < 4; i++) initial[i] = constant.readUInt32LE(i * 4);
  for (let i = 0; i < 8; i++) initial[i + 4] = key.readUInt32LE(i * 4);
  initial[14] = nonce.readUInt32LE();
  initial[15] = nonce.readUInt32LE(4);
  const state = new Uint32Array(16);
  const quarter = (a: number, b: number, c: number, d: number) => {
    state[a] += state[b];
    state[d] = rotate(state[d] ^ state[a], 16);
    state[c] += state[d];
    state[b] = rotate(state[b] ^ state[c], 12);
    state[a] += state[b];
    state[d] = rotate(state[d] ^ state[a], 8);
    state[c] += state[d];
    state[b] = rotate(state[b] ^ state[c], 7);
  };
  const result = Buffer.alloc(payload.length);
  const block = Buffer.alloc(64);
  for (let offset = 0; offset < payload.length; offset += 64) {
    state.set(initial);
    for (let round = 0; round < 10; round++) {
      quarter(0, 4, 8, 12);
      quarter(1, 5, 9, 13);
      quarter(2, 6, 10, 14);
      quarter(3, 7, 11, 15);
      quarter(0, 5, 10, 15);
      quarter(1, 6, 11, 12);
      quarter(2, 7, 8, 13);
      quarter(3, 4, 9, 14);
    }
    for (let i = 0; i < 16; i++) block.writeUInt32LE((state[i] + initial[i]) >>> 0, i * 4);
    for (let i = 0; i < Math.min(64, payload.length - offset); i++)
      result[offset + i] = payload[offset + i] ^ block[i];
    initial[12]++;
  }
  initial.fill(0);
  state.fill(0);
  block.fill(0);
  return result;
}

export function encodeCameraCommand(
  payload: Buffer,
  key: Buffer,
  nonce: Buffer = randomBytes(8),
): Buffer {
  return Buffer.concat([nonce, transform(payload, key, nonce)]);
}

export function decodeCameraCommand(payload: Buffer, key: Buffer): Buffer {
  if (payload.length < 8) throw invalid();
  return transform(payload.subarray(8), key, payload.subarray(0, 8));
}
