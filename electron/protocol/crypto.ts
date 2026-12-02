// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { ProtocolError } from './types';

export function decodeBase64(value: string): Buffer {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value) ||
    value.length % 4 !== 0
  ) {
    throw new ProtocolError('登录凭据或加密响应无效，请重新登录。', 'response');
  }
  return Buffer.from(value, 'base64');
}

/* 每字段独立 RC4 流，丢弃前 1024 字节。 */
export function rc4(key: Uint8Array, payload: Uint8Array, drop = 1024): Buffer {
  if (!key.length || key.length > 256 || !Number.isInteger(drop) || drop < 0)
    throw new ProtocolError('加密参数无效。', 'validation');
  const state = Uint8Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + state[i] + key[i % key.length]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
  }
  let i = 0;
  j = 0;
  const next = () => {
    i = (i + 1) & 255;
    j = (j + state[i]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
    return state[(state[i] + state[j]) & 255];
  };
  for (let offset = 0; offset < drop; offset++) next();
  const result = Buffer.alloc(payload.length);
  for (let offset = 0; offset < payload.length; offset++) result[offset] = payload[offset] ^ next();
  state.fill(0);
  return result;
}

export function generateNonce(now = Date.now(), random = randomBytes(8)): string {
  if (random.length !== 8) throw new ProtocolError('随机参数无效。', 'validation');
  const minute = Buffer.alloc(4);
  minute.writeUInt32BE(Math.floor(now / 60000));
  return Buffer.concat([random, minute]).toString('base64');
}
export function signedNonce(security: string, nonce: string): string {
  return createHash('sha256')
    .update(decodeBase64(security))
    .update(decodeBase64(nonce))
    .digest('base64');
}
export function encryptionSignature(
  uri: string,
  method: string,
  signed: string,
  fields: Record<string, string>,
): string {
  // 签名保留参数插入顺序。
  const material = [
    method.toUpperCase(),
    uri,
    ...Object.entries(fields).map(([key, value]) => `${key}=${value}`),
    signed,
  ].join('&');
  return createHash('sha1').update(material).digest('base64');
}
export function encryptParameters(
  uri: string,
  payload: unknown,
  security: string,
  nonce = generateNonce(),
): Record<string, string> {
  const signed = signedNonce(security, nonce);
  const plain = { data: JSON.stringify(payload) };
  const hash = encryptionSignature(uri, 'POST', signed, plain);
  const key = decodeBase64(signed);
  const encrypted = {
    data: rc4(key, Buffer.from(plain.data)).toString('base64'),
    rc4_hash__: rc4(key, Buffer.from(hash)).toString('base64'),
  };
  return {
    ...encrypted,
    signature: encryptionSignature(uri, 'POST', signed, encrypted),
    ssecurity: security,
    _nonce: nonce,
  };
}
export function decryptResponse(security: string, nonce: string, payload: string): string {
  let bytes = rc4(decodeBase64(signedNonce(security, nonce)), decodeBase64(payload.trim()));
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: 8 * 1024 * 1024 });
    } catch {
      throw new ProtocolError('云端压缩响应无效。', 'response');
    }
  }
  return bytes.toString('utf8');
}
