import type { Device } from './types';

export interface DeviceHistoryRecord {
  id: string;
  at: number;
  label: string;
  detail: string;
  kind: 'state' | 'event';
}
export interface DeviceHistoryResult {
  status: 'available' | 'unsupported' | 'unavailable';
  records: DeviceHistoryRecord[];
  partial: boolean;
}

export function hasDeviceHistory(device: Device): boolean {
  return (
    device.kind === 'switch' ||
    device.kind === 'plug' ||
    /switch|remote|magnet|contact|(?:^|\.)door(?:\.|$)/i.test(device.model) ||
    device.properties.some(
      (p) =>
        /^(contact-state|door-state)$/.test(p.name) &&
        /contact|door|window|magnet/.test(p.service ?? ''),
    )
  );
}
