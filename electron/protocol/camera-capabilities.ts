import { generateKeyPairSync } from 'node:crypto';
import { ProtocolError } from './types';
import type { CameraCapabilities } from '../../shared/types';
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export async function cameraCapabilities(
  did: string,
  local: boolean,
  request: (uri: string, payload: unknown, timeout: number) => Promise<unknown>,
): Promise<CameraCapabilities> {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(did))
    throw new ProtocolError('摄像头标识无效', 'validation');
  const { publicKey } = generateKeyPairSync('x25519');
  const key = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex');
  let response: unknown;
  try {
    response = await request(
      '/v2/device/miss_get_vendor',
      { did, app_pubkey: key, support_vendors: 'TUTK_CS2_MTP' },
      8000,
    );
  } catch (error) {
    const kind =
      error instanceof ProtocolError && ['auth', 'cancelled', 'timeout'].includes(error.kind)
        ? error.kind
        : 'network';
    throw new ProtocolError('摄像头连接能力检测失败，请检查登录与网络后重试。', kind);
  }
  const vendor = record(record(response).vendor),
    params = record(vendor.vendor_params);
  if (!Number.isInteger(vendor.vendor))
    throw new ProtocolError('未返回有效的视频协议信息。', 'response');
  const hasPeerId =
    typeof params.p2p_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(params.p2p_id);
  const hasRelayParameters =
    typeof params.init_string === 'string' &&
    params.init_string.length > 0 &&
    params.init_string.length <= 4096;
  return {
    protocol: vendor.vendor === 4 ? 'CS2' : vendor.vendor === 1 ? 'TUTK' : '其他',
    local,
    hasPeerId,
    hasRelayParameters,
    remote: vendor.vendor === 4 && hasPeerId ? 'unverified' : 'unsupported',
  };
}
