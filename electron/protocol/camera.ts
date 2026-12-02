// SPDX-License-Identifier: GPL-3.0-or-later
import { createPublicKey, diffieHellman, generateKeyPairSync } from 'node:crypto';
import { isIP } from 'node:net';
import { ProtocolError } from './types';
import type { CameraLens, CameraQuality } from '../../shared/types';

export type { CameraQuality } from '../../shared/types';
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function localIPv4(ip: unknown): ip is string {
  if (typeof ip !== 'string' || isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function safeRequestError(error: unknown): ProtocolError {
  if (error instanceof ProtocolError) {
    if (error.kind === 'auth')
      return new ProtocolError('米家登录已失效，请重新扫码后查看摄像头。', 'auth', error.code);
    if (error.kind === 'cancelled')
      return new ProtocolError('账号或家庭已变化，摄像头连接已取消。', 'cancelled');
    if (error.kind === 'timeout')
      return new ProtocolError('摄像头连接信息读取超时，请重试。', 'timeout');
    if (error.kind === 'network')
      return new ProtocolError('暂时无法连接米家云服务，请检查网络后重试。', 'network');
    return new ProtocolError('米家暂时未提供可用的摄像头连接信息。', 'response', error.code);
  }
  return new ProtocolError('摄像头连接信息读取失败，请稍后重试。', 'network');
}

export async function prepareCameraSource(
  device: { did: string; model: string; ip: string },
  quality: CameraQuality,
  request: (uri: string, payload: unknown, timeoutMs?: number) => Promise<unknown>,
  lens: CameraLens = 'primary',
  local = true,
): Promise<string> {
  if (!device || !/^[a-z0-9_-]+\.(camera|cateye)\.[a-z0-9_-]+$/i.test(device.model))
    throw new ProtocolError('暂不支持这台摄像头的视频连接。', 'unsupported');
  if (!['sd', 'hd', 'full'].includes(quality) || !['primary', 'secondary'].includes(lens))
    throw new ProtocolError('请选择有效的摄像头画质。', 'validation');
  if (typeof device.did !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(device.did))
    throw new ProtocolError('摄像头设备标识无效，请刷新设备列表。', 'validation');
  if (local && !localIPv4(device.ip))
    throw new ProtocolError('未读取到摄像头的局域网地址，请连接同一网络后刷新。', 'validation');

  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  // Curve25519 使用原始 32 字节密钥。
  const publicJwk = publicKey.export({ format: 'jwk' });
  const privateJwk = privateKey.export({ format: 'jwk' });
  const clientPublic = Buffer.from(publicJwk.x!, 'base64url');
  const clientPrivate = Buffer.from(privateJwk.d!, 'base64url');
  if (clientPublic.length !== 32 || clientPrivate.length !== 32)
    throw new ProtocolError('无法初始化摄像头安全连接，请重试。', 'response');

  let response: unknown;
  try {
    response = await request(
      '/v2/device/miss_get_vendor',
      {
        app_pubkey: clientPublic.toString('hex'),
        did: device.did,
        support_vendors: 'TUTK_CS2_MTP',
      },
      8000,
    );
  } catch (error) {
    throw safeRequestError(error);
  }
  const result = record(response);
  const vendor = record(result.vendor);
  const vendorName = vendor.vendor === 4 ? 'cs2' : vendor.vendor === 1 ? 'tutk' : '';
  if (!vendorName)
    throw new ProtocolError('这台摄像头的连接协议暂不支持，请使用米家 App 查看。', 'unsupported');
  if (!local && vendorName !== 'cs2')
    throw new ProtocolError('这台摄像头的协议目前需要局域网连接。', 'unsupported');
  if (
    typeof result.public_key !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(result.public_key) ||
    typeof result.sign !== 'string' ||
    !/^[\x21-\x7e]{1,2048}$/.test(result.sign)
  )
    throw new ProtocolError('米家返回的摄像头安全连接信息无效，请重试。', 'response');

  try {
    // 拒绝无效和低阶 Curve25519 公钥。

    diffieHellman({
      privateKey,
      publicKey: createPublicKey({
        key: {
          kty: 'OKP',
          crv: 'X25519',
          x: Buffer.from(result.public_key, 'hex').toString('base64url'),
        },
        format: 'jwk',
      }),
    });
  } catch {
    throw new ProtocolError('米家返回的摄像头安全密钥无效，请重试。', 'response');
  }

  const params = record(vendor.vendor_params);
  const uid = params.p2p_id;
  if (vendorName === 'tutk' && (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)))
    throw new ProtocolError('米家未提供有效的摄像头连接标识，请重试。', 'response');

  const source = new URL(`xiaomi://${local ? device.ip : '0.0.0.0'}`);
  source.searchParams.set('did', device.did);
  source.searchParams.set('model', device.model);
  source.searchParams.set('vendor', vendorName);
  source.searchParams.set('client_public', clientPublic.toString('hex'));
  source.searchParams.set('client_private', clientPrivate.toString('hex'));
  source.searchParams.set('device_public', result.public_key.toLowerCase());
  source.searchParams.set('sign', result.sign);
  source.searchParams.set('subtype', quality === 'full' ? '3' : quality);
  source.searchParams.set('audio', '0');
  if (vendorName === 'tutk') source.searchParams.set('uid', uid as string);
  if (vendorName === 'cs2') {
    source.searchParams.set('local', local ? '1' : '0');
    if (typeof uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(uid))
      source.searchParams.set('p2p_id', uid);
    if (
      typeof params.init_string === 'string' &&
      /^[A-P]{2,4096}(?::[\x21-\x7e]{0,256})?$/.test(params.init_string) &&
      params.init_string.split(':', 1)[0].length % 2 === 0
    )
      source.searchParams.set('init_string', params.init_string);
    if (!local && (!source.searchParams.has('p2p_id') || !source.searchParams.has('init_string')))
      throw new ProtocolError('摄像头未提供有效的异地连接信息，请刷新后重试。', 'response');
  }
  if (lens === 'secondary') source.searchParams.set('channel', '2');
  return source.href;
}
