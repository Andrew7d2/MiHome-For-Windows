import type { Device, HistoryPoint, PropertyView } from './types';

export const ENVIRONMENT_METRICS = {
  temperature: { label: '温度', unit: '°C', digits: 1 },
  humidity: { label: '湿度', unit: '%', digits: 1 },
  'pm2.5': { label: 'PM2.5', unit: 'μg/m³', digits: 0 },
  dust: { label: '粉尘', unit: '', digits: 0 },
  co2: { label: 'CO₂', unit: 'ppm', digits: 0 },
  formaldehyde: { label: '甲醛', unit: 'mg/m³', digits: 3 },
  tvoc: { label: 'TVOC', unit: 'mg/m³', digits: 3 },
} as const;
export type EnvironmentKey = keyof typeof ENVIRONMENT_METRICS;
export const ENVIRONMENT_GAP_MS = 15 * 60_000;

export function measurementName(name: string): string {
  const parts = name.toLowerCase().split(':');
  return (parts[0] === 'urn' && parts.length > 3 ? parts[3] : name.toLowerCase())
    .replace(/_/g, '-')
    .replace(/(?:-\d+)+$/, '');
}

function unitName(property: PropertyView): string {
  return (property.unit ?? '')
    .toLowerCase()
    .replace(/[µμ]/g, 'u')
    .replace(/³/g, '3')
    .replace(/\s/g, '')
    .replace(/_/g, '-');
}

export function isAirMonitor(device: Device): boolean {
  return (
    /air[-_]?monitor|airquality|air[-_]?quality|(?:^|\.)(?:airm|monitor)(?:\.|$)/i.test(
      device.model,
    ) ||
    (device.kind === 'sensor' &&
      device.properties.some((property) =>
        /^(?:carbon-dioxide-density|co2(?:-density)?|tvoc(?:-density)?|hcho-density|formaldehyde(?:-density)?)$/.test(
          measurementName(property.name),
        ),
      ))
  );
}

/* 仅匹配实际测量值。 */
export function environmentMetric(device: Device, property: PropertyView): EnvironmentKey | null {
  if (
    !property.access.includes('read') ||
    !/^(?:float|double|u?int(?:8|16|32|64)?)$/.test(property.format)
  )
    return null;
  const name = measurementName(property.name);
  const unit = unitName(property);
  if (device.kind === 'sensor' && !isAirMonitor(device)) {
    if (
      ['temperature', 'current-temperature', 'indoor-temperature'].includes(name) &&
      ['celsius', 'degree-celsius', '°c', '℃', 'fahrenheit', '°f'].includes(unit)
    )
      return 'temperature';
    if (
      ['relative-humidity', 'humidity'].includes(name) &&
      ['percentage', 'percent', '%', 'ratio', 'fraction'].includes(unit)
    )
      return 'humidity';
  }
  if (!['sensor', 'purifier'].includes(device.kind)) return null;
  // 该型号缺少单位；粉尘保留原始读数。
  if (device.model === 'xiaomi.airp.mp5' && ['', 'none'].includes(unit)) {
    if (name === 'pm2.5-density') return 'pm2.5';
    if (name === 'pm10-density') return 'dust';
  }
  if (
    ['pm2.5-density', 'pm25-density', 'pm25', 'pm2.5', 'pm-2.5', 'pm2-5-density'].includes(name) &&
    ['ug/m3', 'microgram-per-cubic-meter', 'mg/m3', 'milligram-per-cubic-meter'].includes(unit)
  )
    return 'pm2.5';
  if (
    ['carbon-dioxide-density', 'co2-density', 'co2'].includes(name) &&
    ['ppm', 'parts-per-million'].includes(unit)
  )
    return 'co2';
  if (!['ug/m3', 'microgram-per-cubic-meter', 'mg/m3', 'milligram-per-cubic-meter'].includes(unit))
    return null;
  if (['tvoc-density', 'tvoc'].includes(name)) return 'tvoc';
  if (['hcho-density', 'hcho', 'formaldehyde-density', 'formaldehyde'].includes(name))
    return 'formaldehyde';
  return null;
}

export function environmentValue(property: PropertyView, key: EnvironmentKey): number | null {
  if (typeof property.value !== 'number' || !Number.isFinite(property.value)) return null;
  if (property.range && (property.value < property.range[0] || property.value > property.range[1]))
    return null;
  let value = property.value;
  const unit = unitName(property);
  if (key === 'temperature' && ['fahrenheit', '°f'].includes(unit)) value = ((value - 32) * 5) / 9;
  if (key === 'humidity' && ['ratio', 'fraction'].includes(unit)) value *= 100;
  if (key === 'pm2.5' && ['mg/m3', 'milligram-per-cubic-meter'].includes(unit)) value *= 1000;
  if (
    ['tvoc', 'formaldehyde'].includes(key) &&
    ['ug/m3', 'microgram-per-cubic-meter'].includes(unit)
  )
    value /= 1000;
  if (!Number.isFinite(value)) return null;
  if (key === 'temperature') return value >= -100 && value <= 150 ? value : null;
  if (key === 'humidity') return value >= 0 && value <= 100 ? value : null;
  return value >= 0 ? value : null;
}

export interface EnvironmentReading {
  device: Device;
  property: PropertyView;
  key: EnvironmentKey;
  value: number;
  at: number;
  stale: boolean;
}

/* 缓存保留原采样时间。 */
export function environmentReadings(devices: Device[], now = Date.now()): EnvironmentReading[] {
  if (!Number.isFinite(now)) return [];
  const readings = new Map<string, EnvironmentReading>();
  for (const device of devices)
    for (const property of device.properties) {
      const key = environmentMetric(device, property);
      const at = property.updatedAt;
      if (
        !key ||
        !['ok', 'stale'].includes(property.status) ||
        typeof at !== 'number' ||
        !Number.isFinite(at) ||
        at < 0 ||
        at > now
      )
        continue;
      const value = environmentValue(property, key);
      if (value === null) continue;
      const id = `${device.did}\0${key}`;
      if ((readings.get(id)?.at ?? -1) >= at) continue;
      readings.set(id, {
        device,
        property,
        key,
        value,
        at,
        stale: !device.online || property.status === 'stale' || now - at > ENVIRONMENT_GAP_MS,
      });
    }
  return [...readings.values()];
}

export function dedicatedTemperatureSensors(devices: Device[]): Device[] {
  return devices.filter(
    (device) =>
      device.kind === 'sensor' &&
      !isAirMonitor(device) &&
      device.properties.some((property) =>
        ['temperature', 'humidity'].includes(environmentMetric(device, property) ?? ''),
      ),
  );
}

export function formatEnvironmentValue(value: number, key: EnvironmentKey): string {
  return String(Number(value.toFixed(ENVIRONMENT_METRICS[key].digits)));
}

export interface EnvironmentSeries {
  device: Device;
  points: HistoryPoint[];
  segments: HistoryPoint[][];
}

/* 统一时间轴，缺测区间留空。 */
export function environmentSeries(
  devices: Device[],
  history: HistoryPoint[],
  key: EnvironmentKey,
  start: number,
  end: number,
): EnvironmentSeries[] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return [];
  return devices.flatMap((device) => {
    if (!device.properties.some((property) => environmentMetric(device, property) === key))
      return [];
    const deduped = new Map<number, HistoryPoint>();
    for (const point of history) {
      if (
        point.did !== device.did ||
        point.key !== key ||
        !Number.isFinite(point.at) ||
        !Number.isFinite(point.value) ||
        point.at < start ||
        point.at > end ||
        !['local', 'cloud'].includes(point.source)
      )
        continue;
      if (
        (key === 'temperature' && (point.value < -100 || point.value > 150)) ||
        (key === 'humidity' && (point.value < 0 || point.value > 100)) ||
        (!['temperature', 'humidity'].includes(key) && point.value < 0)
      )
        continue;
      const previous = deduped.get(point.at);
      if (previous && previous.value !== point.value)
        deduped.set(point.at, { ...point, value: NaN });
      else if (!previous) deduped.set(point.at, point);
    }
    const points = [...deduped.values()]
      .filter((point) => Number.isFinite(point.value))
      .sort((a, b) => a.at - b.at);
    const segments: HistoryPoint[][] = [];
    for (const point of points) {
      const last = segments.at(-1);
      if (!last || point.at - last.at(-1)!.at > ENVIRONMENT_GAP_MS) segments.push([point]);
      else last.push(point);
    }
    return points.length ? [{ device, points, segments }] : [];
  });
}
