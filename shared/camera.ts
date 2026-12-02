import { canEditProperty } from './control-policy';
import type { ActionView, Device, PropertyView } from './types';

const knownCamera = (device: Device) =>
  /^(chuangmi\.camera\.81ac1|isa\.camera\.cw501d)$/.test(device.model);

function lensName(device: Device, property: PropertyView): string {
  if (device.model !== 'isa.camera.cw501d') return '';
  if ([13, 19].includes(property.siid)) return '球机镜头';
  if ([14, 20].includes(property.siid)) return '枪机镜头';
  return '';
}

export function cameraPropertyLabel(device: Device, property: PropertyView): string {
  const fallback = property.description || property.name;
  if (device.kind !== 'camera') return fallback;
  const lens = lensName(device, property);
  if (property.name === 'on') {
    if (lens) return `${lens}开关`;
    if (
      property.service === 'white-light' ||
      (device.model === 'isa.camera.cw501d' && property.siid === 21)
    )
      return '补光灯';
    if (property.service === 'indicator-light' || (knownCamera(device) && property.siid === 3))
      return '指示灯';
    if (property.service === 'camera-control' || (knownCamera(device) && property.siid === 2))
      return '摄像开关';
    return property.serviceDescription ? `${property.serviceDescription}开关` : fallback;
  }
  if (property.name === 'brightness' && property.service === 'white-light') return '补光灯亮度';
  const names: Record<string, string> = {
    'night-shot': '夜视模式',
    'image-rollover': '画面翻转',
    'recording-mode': '录制模式',
    'time-watermark': '时间水印',
    'human-tracking': '人形追踪',
    'motion-tracking': '移动追踪',
    'motion-detection': '移动侦测',
  };
  return `${lens ? `${lens} · ` : ''}${names[property.name] || fallback}`;
}

export function isCameraPrimaryControl(device: Device, property: PropertyView): boolean {
  if (device.kind !== 'camera' || !canEditProperty(property)) return false;
  const control =
    property.service === 'camera-control' || (knownCamera(device) && property.siid === 2);
  if (
    control &&
    /^(on|night-shot|image-rollover|recording-mode|time-watermark|human-tracking|motion-tracking)$/.test(
      property.name,
    )
  )
    return true;
  if (property.name === 'on') {
    return (
      !!lensName(device, property) ||
      ['indicator-light', 'white-light'].includes(property.service || '') ||
      (knownCamera(device) && property.siid === 3) ||
      (device.model === 'isa.camera.cw501d' && property.siid === 21)
    );
  }
  return (
    (property.name === 'motion-detection' &&
      (property.service === 'motion-detection' || (knownCamera(device) && property.siid === 5))) ||
    (property.name === 'brightness' && property.service === 'white-light')
  );
}

export function isCameraStreamAction(action: ActionView): boolean {
  return /^(start|stop)-(p2p-|hls-|rtsp-)?stream$/.test(action.name);
}

export function cameraPropertyView(device: Device, property: PropertyView): PropertyView {
  if (device.kind !== 'camera') return property;
  const choices: Record<string, string> = {
    'no record': '不录制',
    'motion record': '录制移动画面',
    'all record': '始终录制',
    low: '低',
    middle: '中',
    high: '高',
    auto: '自动',
  };
  return {
    ...property,
    description: cameraPropertyLabel(device, property),
    ...(property.values && {
      values: property.values.map((choice) => ({
        ...choice,
        description: choices[choice.description.trim().toLowerCase()] || choice.description,
      })),
    }),
  };
}

const defaultCameraError = '请确认摄像头已开启，网络正常后重试。';

export function cameraErrorMessage(cause?: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  const message = raw
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    .replace(/^(?:Error|ProtocolError):\s*/, '')
    .trim();
  const text = message.replace(/MiHome-Windows|Windows|Wi-Fi|App/g, '');
  if (
    message.length <= 160 &&
    /[\u3400-\u9fff]/.test(text) &&
    /^[\u3400-\u9fff\d ，。、：；！？（）“”「」《》·…—%-]+$/.test(text)
  )
    return message;
  return defaultCameraError;
}
