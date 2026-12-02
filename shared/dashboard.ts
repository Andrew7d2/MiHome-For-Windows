import {
  dedicatedTemperatureSensors,
  isAirMonitor,
  environmentReadings,
  type EnvironmentKey,
} from './environment';
import type { Device, Snapshot } from './types';
import { orderScope, switchValues } from './device-ui';
import { washerRuntime } from './washer-state';

export function headerReading(snapshot: Snapshot, key: 'temperature' | 'humidity') {
  const source = snapshot.settings.environmentSources[orderScope(snapshot)]?.[key];
  const readings = environmentReadings(snapshot.devices).filter((reading) => reading.key === key);
  const excluded = snapshot.devices.some(
    (device) =>
      isAirMonitor(device) &&
      device.properties.some((property) => source === JSON.stringify([device.did, property.key])),
  );
  if (source && !excluded)
    return readings.find(
      (reading) => source === JSON.stringify([reading.device.did, reading.property.key]),
    );
  const sensors = dedicatedTemperatureSensors(snapshot.devices);
  return (
    readings.find(
      (reading) => !reading.stale && sensors.some((d) => d.did === reading.device.did),
    ) ?? readings.find((reading) => sensors.some((d) => d.did === reading.device.did))
  );
}

export function isRunning(device: Device): boolean {
  if (!device.online) return false;
  if (device.kind === 'washer') {
    const runtime = washerRuntime(device);
    return runtime.running && !runtime.stateStale;
  }
  const active = /^(on|power|switch|switch-status|on-off|status|state|playing-state|motor-status)$/;
  return device.properties.some((p) => {
    if (!active.test(p.name) || p.status !== 'ok') return false;
    if (
      ['washer', 'vacuum', 'curtain', 'speaker'].includes(device.kind) &&
      /^(on|power|switch|switch-status|on-off)$/.test(p.name)
    )
      return false;
    if (/^(on|power|switch|switch-status|on-off)$/.test(p.name) && (!p.unit || p.unit === 'none')) {
      const values = switchValues(p);
      if (values) return p.value === values[1] || (p.format === 'bool' && p.value === 1);
    }
    if (p.format === 'bool' && /^(on|power|switch|on-off)$/.test(p.name))
      return p.value === true || p.value === 1;
    const label = p.values?.find((value) => value.value === p.value)?.description;
    return (
      !!label &&
      /^(on|running|playing|cleaning|washing|opening|closing|开启|开|运行中?|播放中?|清扫中?|洗涤中?|制冷|制热|打开中|关闭中)$/i.test(
        label,
      )
    );
  });
}

export function runningGroup(devices: Device[], group: string): Device[] {
  if (group === 'online') return devices.filter((device) => device.online);
  return devices.filter((device) => device.kind === group && isRunning(device));
}

export function reorderSubset(all: string[], subset: string[]): string[] {
  const wanted = new Set(subset);
  if (wanted.size !== subset.length || subset.some((id) => !all.includes(id))) return all;
  let index = 0;
  return all.map((id) => (wanted.has(id) ? subset[index++] : id));
}

export type HeaderMetric = Extract<EnvironmentKey, 'temperature' | 'humidity'>;
