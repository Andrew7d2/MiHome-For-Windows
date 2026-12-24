import { UserVisibleError } from './errors';
import type { Device, Snapshot } from './types';
import { orderScope } from './device-ui';
import { isSpeakerDevice } from './speaker';

const safeId = (value: unknown, empty = false): value is string =>
  typeof value === 'string' &&
  (empty || !!value) &&
  value.length <= 200 &&
  !/[\x00-\x20\x7f;]/.test(value) &&
  !['__proto__', 'constructor', 'prototype'].includes(value);

export function validateTraySpeakerTargets(raw: unknown): Record<string, string> {
  const invalid = () => new UserVisibleError('托盘音箱设置无效');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) throw invalid();
  const descriptors = Object.getOwnPropertyDescriptors(raw);
  if (Reflect.ownKeys(raw).length > 500 || Object.getOwnPropertySymbols(raw).length)
    throw invalid();
  return Object.fromEntries(
    Object.entries(descriptors).map(([scope, descriptor]) => {
      if (
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value') ||
        scope.length > 500 ||
        !safeId(descriptor.value, true)
      )
        throw invalid();
      let parts: unknown;
      try {
        parts = JSON.parse(scope);
      } catch {
        throw invalid();
      }
      if (
        !Array.isArray(parts) ||
        parts.length !== 2 ||
        !parts.every((part) => safeId(part)) ||
        JSON.stringify(parts) !== scope
      )
        throw invalid();
      return [scope, descriptor.value];
    }),
  );
}

export function traySpeakerDevices(snapshot: Pick<Snapshot, 'devices' | 'homeId'>): Device[] {
  return snapshot.devices.filter(
    (device) => device.homeId === snapshot.homeId && isSpeakerDevice(device),
  );
}

export interface TraySpeakerSelection {
  target: string;
  speakers: Device[];
  speaker?: Device;
  unavailable: boolean;
}

export function selectTraySpeaker(
  snapshot: Snapshot,
  targets: Record<string, string> = {},
): TraySpeakerSelection {
  const scope = orderScope(snapshot),
    target = Object.hasOwn(targets, scope) ? targets[scope] : '',
    speakers = traySpeakerDevices(snapshot),
    speaker = target
      ? speakers.find((device) => device.did === target)
      : (speakers.find((device) => device.online) ?? speakers[0]);
  return { target, speakers, speaker, unavailable: !!target && (!speaker || !speaker.online) };
}

export const traySpeakerLabel = (device: Device): string =>
  `${device.name}${device.roomName ? ` · ${device.roomName}` : ''}${device.online ? '' : ' · 离线'}`;
