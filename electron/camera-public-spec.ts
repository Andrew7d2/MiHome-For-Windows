import type { DeviceSpec, SpecProperty } from './protocol';

function identifier(value: string): string {
  return value
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase();
}

const SECRET_NAMES = new Set([
  'clock-key',
  'secret-key',
  'signing-key',
  'aes-key',
  'symmetric-key',
  'encryption-key',
  'decrypt-key',
  'decryption-key',
  'auth-key',
  'authentication-key',
  'authorization-key',
  'p2p-key',
  'stream-key',
  'client-private',
]);
const STREAM_SERVICES = new Set([
  'p2p-stream',
  'video-stream',
  'audio-stream',
  'live-stream',
  'real-time-stream',
  'streaming',
  'rtsp',
  'rtmp',
  'hls',
  'webrtc',
]);

function sensitive(property: SpecProperty): boolean {
  const name = identifier(property.name);
  const service = identifier(property.service);
  if (SECRET_NAMES.has(name)) return true;
  if (
    /^(?:(?:access|auth|authentication|authorization|bearer|camera|client|device|p2p|refresh|security|service|session|stream|user)-)*(?:password|passwd|passphrase|token|secret|secret-key|private-key|credentials?)$/.test(
      name,
    )
  )
    return true;
  if (
    /^(?:stream|live-stream|video-stream|audio-stream|p2p-stream|camera-stream|playback-stream|live|playback|p2p|rtsp|rtmp|hls|webrtc)-(?:url|uri|address|endpoint)$/.test(
      name,
    )
  )
    return true;
  if (
    STREAM_SERVICES.has(service) &&
    /^(?:url|uri|address|endpoint|key|sign|signature|auth|authorization)$/.test(name)
  )
    return true;

  const label = property.description.replace(/\s+/g, '').toLowerCase();
  return (
    property.format === 'string' &&
    (/^(?:(?:设备|摄像头|摄像机|视频流|音频流|p2p|直播|鉴权|认证|访问|用户|管理员)[：:]?)?(?:密码|口令|密钥|私钥|私有密钥|令牌|认证凭据)$/.test(
      label,
    ) ||
      /^(?:p2p|视频|音频|实时|直播|rtsp|hls)(?:流)?(?:播放)?(?:地址|url|uri|密钥|私钥|密码|令牌)$/.test(
        label,
      ))
  );
}

export function publicCameraSpec(spec: DeviceSpec): DeviceSpec {
  const hidden = new Set(
    spec.properties.filter(sensitive).map((property) => `${property.siid}.${property.piid}`),
  );
  return structuredClone({
    ...spec,
    properties: spec.properties.filter(
      (property) => !hidden.has(`${property.siid}.${property.piid}`),
    ),
    actions: spec.actions.filter((action) =>
      [...action.in, ...action.out].every((piid) => !hidden.has(`${action.siid}.${piid}`)),
    ),
  });
}
