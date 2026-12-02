import { isRunning } from './dashboard';
import { canEditProperty, isReadOnlyAction } from './control-policy';
import { isBattery, isConsumable } from './device-ui';
import {
  environmentMetric,
  environmentReadings,
  ENVIRONMENT_METRICS,
  formatEnvironmentValue,
  type EnvironmentKey,
} from './environment';
import { isSpeakerDevice, speakerPlaying } from './speaker';
import type { Device } from './types';
import { washerRuntime } from './washer-state';

const categories = {
  light: '照明',
  climate: '空调与采暖',
  fan: '风扇',
  curtain: '窗帘',
  purifier: '净化器',
  speaker: '音箱',
  washer: '洗衣机',
  vacuum: '清扫设备',
  plug: '插座',
  switch: '开关',
} as const;
export const statusLabel = (key: string): string =>
  key in ENVIRONMENT_METRICS
    ? ENVIRONMENT_METRICS[key as EnvironmentKey].label
    : key in categories
      ? categories[key as keyof typeof categories]
      : key === 'battery'
        ? '电池状态'
        : key === 'consumables'
          ? '耗材状态'
          : '在线设备';
const fan = (d: Device) => /(?:^|\.)(?:fan|airfan)(?:\.|$)/i.test(d.model);
const controllable = (d: Device) =>
  d.properties.some(canEditProperty) || d.actions.some((a) => !isReadOnlyAction(a, d.properties));

export function statusDevices(devices: Device[], key: string): Device[] {
  if (key in ENVIRONMENT_METRICS)
    return devices.filter((d) => d.properties.some((p) => environmentMetric(d, p) === key));
  if (key === 'battery' || key === 'consumables')
    return devices.filter((d) => d.properties.some(key === 'battery' ? isBattery : isConsumable));
  if (key === 'online') return devices.filter((d) => d.online);
  return devices.filter(
    (d) =>
      controllable(d) &&
      (key === 'fan'
        ? fan(d)
        : key === 'climate'
          ? d.kind === 'climate' && !fan(d)
          : key === 'speaker'
            ? isSpeakerDevice(d)
            : d.kind === key),
  );
}

export function homeStatusTiles(devices: Device[]) {
  const readings = environmentReadings(devices);
  const tiles: { key: string; label: string; value: string; unit?: string; cached?: boolean }[] =
    [];
  for (const key of Object.keys(ENVIRONMENT_METRICS) as EnvironmentKey[]) {
    if (!statusDevices(devices, key).length) continue;
    const values = readings.filter((r) => r.key === key);
    const min = Math.min(...values.map((r) => r.value)),
      max = Math.max(...values.map((r) => r.value));
    tiles.push({
      key,
      label: statusLabel(key),
      value: values.length
        ? formatEnvironmentValue(min, key) +
          (max !== min ? `–${formatEnvironmentValue(max, key)}` : '')
        : '—',
      unit: ENVIRONMENT_METRICS[key].unit,
      cached: values.some((r) => r.stale),
    });
  }
  for (const [key, label] of Object.entries(categories)) {
    const rows = statusDevices(devices, key);
    if (!rows.length) continue;
    const activeRows = rows.filter((device) => {
      if (key === 'washer') return device.online && washerRuntime(device).running;
      const known = {
        ...device,
        properties: device.properties.map((property) =>
          property.status === 'stale' ? { ...property, status: 'ok' as const } : property,
        ),
      };
      return key === 'speaker' ? speakerPlaying(known) === true : isRunning(known);
    });
    const active = activeRows.length;
    if (!active) continue;
    tiles.push({
      key,
      label,
      cached: activeRows.some((device) =>
        key === 'washer'
          ? washerRuntime(device).stateStale
          : device.properties.some((property) => property.status === 'stale'),
      ),
      value:
        key === 'light'
          ? `${active} 盏开启`
          : `${active} 台${key === 'speaker' ? '播放中' : ['plug', 'switch'].includes(key) ? '开启' : '运行中'}`,
    });
  }
  for (const key of ['battery']) {
    const rows = statusDevices(devices, key);
    if (!rows.length) continue;
    const properties = rows
      .flatMap((d) => d.properties.filter(key === 'battery' ? isBattery : isConsumable))
      .filter(
        (p) =>
          ['percentage', 'percent', '%'].includes(p.unit ?? '') &&
          typeof p.value === 'number' &&
          p.status !== 'unavailable',
      );
    const low = properties.filter((p) => (p.value as number) < 20).length;
    tiles.push({
      key,
      label: statusLabel(key),
      value: low ? `${low} 项需关注` : properties.length ? `${rows.length} 台设备` : '暂不可读',
      cached: properties.some((p) => p.status === 'stale'),
    });
  }
  if (devices.length)
    tiles.push({
      key: 'online',
      label: '在线设备',
      value: `${devices.filter((d) => d.online).length} 台在线`,
    });
  return tiles;
}
