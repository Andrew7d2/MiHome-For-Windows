import type { Device, ActionView } from './types';

export const isSpeakerDevice = (device: Device) =>
  device.kind === 'speaker' && !/(?:camera|doorbell|webcam)/i.test(device.model);

export const isPlaybackState = (name: string) =>
  /^(playing-state|playback-state|play-status|play-state|player-state|status)$/.test(name);
export function playbackLabel(label: string): boolean | null {
  if (/^(play|playing|播放中|播放|正在播放)$/i.test(label.trim())) return true;
  return /^(pause|paused|stop|stopped|idle|暂停|已暂停|停止|已停止|空闲)$/i.test(label.trim())
    ? false
    : null;
}
export const playbackTarget = (action: ActionView): boolean | null =>
  action.name === 'play' ? true : action.name === 'pause' ? false : null;

export function speakerPlaying(device: Device): boolean | null {
  if (!device.online) return null;
  if (device.speakerPlaying !== undefined) return device.speakerPlaying;
  for (const property of device.properties.filter(
    (p) => isPlaybackState(p.name) && p.status === 'ok',
  )) {
    const label = property.values?.find((option) => option.value === property.value)?.description;
    const state = label ? playbackLabel(label) : null;
    if (state !== null) return state;
  }
  return null;
}
