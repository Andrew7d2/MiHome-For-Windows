import { meterReading, cumulativeEnergy } from './meter';
import { isHistoryPoint } from './history-data';
import type { Device, DeviceKind, HistoryPoint } from './types';
import { environmentMetric, environmentValue } from './environment';

const DAY = 86_400_000;
export const MAX_METER_GAP_MS = 15 * 60_000;
const ENERGY_PREFIX = 'energy-cumulative:kwh:';

export function classifyDevice(
  model: string,
  serviceNames: string[] = [],
  deviceName = '',
): DeviceKind {
  const services: [RegExp, DeviceKind][] = [
    [/^(camera|ip-camera|video-camera)$/, 'camera'],
    [/^(robot-cleaner|vacuum-cleaner)$/, 'vacuum'],
    [/^(air-purifier)$/, 'purifier'],
    [/^(washing-machine)$/, 'washer'],
    [/^(speaker|smart-speaker)$/, 'speaker'],
    [/^(air-conditioner|air-conditioner-outlet|thermostat|heater|fan)$/, 'climate'],
    [/^(curtain|window-covering)$/, 'curtain'],
    [/^(outlet|socket)$/, 'plug'],
  ];
  const modelName = model.toLowerCase();
  if (
    /(?:^|\.)(?:camera|ipcamera|webcam|doorbell)(?:\.|$)/.test(modelName) ||
    serviceNames.some((name) => /^(camera|ip-camera|video-camera)$/.test(name))
  )
    return 'camera';
  if (
    /(?:^|\.)switch(?:\.|$)/.test(modelName) &&
    /(?:灯|灯带|照明)$/.test(deviceName.trim()) &&
    !/无线|遥控|按钮|传感器/.test(deviceName)
  )
    return 'light';
  if (/sensor_switch|(?:^|\.)(remote|switch)(?:\.|$)/.test(modelName)) return 'switch';
  if (
    /sensor(?:_|\.)|magnet|thermometer|thermohygro|weather|airmonitor|airquality|(?:^|\.)airm(?:\.|$)/.test(
      modelName,
    )
  )
    return 'sensor';
  for (const [pattern, kind] of services)
    if (serviceNames.some((name) => pattern.test(name.toLowerCase()))) return kind;
  const text = `${model} ${serviceNames.join(' ')}`.toLowerCase();
  const matches = (pattern: RegExp) => pattern.test(text);
  if (matches(/(?:air[-_]?purifier|airpurifier|(?:^|\.)airp(?:\.|\s|$))/)) return 'purifier';
  if (matches(/(?:wifispeaker|speaker|smart[-_]?speaker)/)) return 'speaker';
  if (matches(/(?:washer|washing[-_]?machine)/)) return 'washer';
  if (matches(/(?:vacuum|robot[-_]?cleaner)/)) return 'vacuum';
  if (matches(/(?:curtain|window[-_]?covering)/)) return 'curtain';
  if (
    matches(
      /(?:acpartner|air[-_]?conditioner|aircondition|(?:^|\.)airc(?:\.|\s|$)|thermostat|heater|fan)/,
    )
  )
    return 'climate';
  if (matches(/(?:plug|socket|outlet)/)) return 'plug';
  if (
    /(?:light|lamp|bulb|ceiling)/.test(modelName) ||
    serviceNames.some((name) => /^(light|lamp|night-light|ceiling-light)$/.test(name))
  )
    return 'light';
  if (matches(/(?:switch|remote|wireless[-_]?button)/)) return 'switch';
  if (
    matches(
      /(?:sensor|thermometer|thermohygro|temperature[-_]?humidity|weather|air[-_]?monitor|airmonitor|airquality|air[-_]?quality[-_]?monitor)/,
    )
  )
    return 'sensor';
  return 'other';
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/* 仅采样当前有效读数，并统一单位。 */
export function collectSamples(devices: Device[], at: number): HistoryPoint[] {
  if (!finite(at) || at < 0) return [];
  const result: HistoryPoint[] = [];
  for (const device of devices) {
    if (!device.online || !device.did) continue;
    const standbyAt = device.properties
      .filter(
        (p) =>
          /^(status|working-status|work-status|running-status|operation-state|power-state)$/.test(
            p.name,
          ) &&
          p.status === 'ok' &&
          p.access.includes('read') &&
          p.values?.some(
            (item) =>
              item.value === p.value &&
              /^(stand[ -]?by|待机|待机中)$/i.test(item.description.trim()),
          ) &&
          finite(p.updatedAt) &&
          p.updatedAt <= at &&
          at - p.updatedAt <= MAX_METER_GAP_MS,
      )
      .map((p) => p.updatedAt!);
    const seen = new Set<string>();
    for (const prop of device.properties) {
      if (prop.status !== 'ok' || !prop.access.includes('read') || !finite(prop.value)) continue;
      // 采样须有成功读取的时间戳。

      if (!finite(prop.updatedAt) || prop.updatedAt > at || at - prop.updatedAt > MAX_METER_GAP_MS)
        continue;
      let key: string | undefined;
      let value = prop.value;
      const environmentKey = environmentMetric(device, prop);
      if (environmentKey) {
        const canonical = environmentValue(prop, environmentKey);
        if (canonical === null) continue;
        value = canonical;
        key = environmentKey;
      } else {
        const reading = meterReading(prop, device);
        if (!reading || reading.value === null) continue;
        value = reading.value;
        if (reading.label === '当前功率') key = 'power';
        if (reading.label === '累计用电') key = `${ENERGY_PREFIX}${prop.siid}.${prop.piid}`;
      }
      if (!key || seen.has(key) || !Number.isFinite(value)) continue;
      seen.add(key);
      result.push({ at: prop.updatedAt, did: device.did, key, value, source: 'local' });
      if (
        key === 'power' &&
        value >= 0 &&
        standbyAt.some((time) => Math.abs(time - prop.updatedAt!) <= 5000)
      )
        result.push({
          at: prop.updatedAt,
          did: device.did,
          key: 'power-standby',
          value,
          source: 'local',
        });
    }
  }
  return result;
}

/* 过滤未来、无效及重复记录。 */
export function retention(history: HistoryPoint[], now: number): HistoryPoint[] {
  if (!finite(now)) return [];
  const records = new Map<string, HistoryPoint>();
  for (const point of history) {
    if (
      !isHistoryPoint(point) ||
      !finite(point.at) ||
      !finite(point.value) ||
      point.at > now ||
      !point.did ||
      !point.key ||
      !['local', 'cloud'].includes(point.source)
    )
      continue;
    const keep = point.key.startsWith('energy-') ? 400 : 35;
    if (point.at < now - keep * DAY) continue;
    const id = `${point.did}\0${point.key}\0${point.at}`;
    const old = records.get(id);
    // 同时间冲突读数不参与计算。

    if (old && old.value !== point.value) records.set(id, { ...point, value: NaN });
    else if (!old) records.set(id, { ...point });
  }
  return [...records.values()].filter((p) => finite(p.value)).sort((a, b) => a.at - b.at);
}

export interface EnergyDeviceSummary {
  did: string;
  name: string;
  roomName: string;
  kwh: number | null;
  cost: number | null;
  observedMs: number;
  intervals: number;
  partial: boolean;
  reason?: string;
}
export interface EnergySummary {
  from: number;
  to: number;
  kwh: number | null;
  cost: number | null;
  partial: boolean;
  devices: EnergyDeviceSummary[];
  daily: { day: string; kwh: number; devices: number }[];
  message: string;
}

interface MeterInterval {
  start: number;
  end: number;
  kwh: number;
}
export function meterIntervals(points: HistoryPoint[]): MeterInterval[] {
  const result: MeterInterval[] = [];
  let run: HistoryPoint[] = [];
  const finish = () => {
    // 连续三次采样用于确认计量区间。

    if (run.length >= 3)
      for (let index = 1; index < run.length; index++) {
        result.push({
          start: run[index - 1].at,
          end: run[index].at,
          kwh: run[index].value - run[index - 1].value,
        });
      }
    run = [];
  };
  for (const point of points) {
    const previous = run.at(-1);
    if (
      previous &&
      (point.at <= previous.at ||
        point.at - previous.at > MAX_METER_GAP_MS ||
        point.value < previous.value)
    )
      finish();
    run.push(point);
  }
  finish();
  return result;
}

function localDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/* 仅统计已观测区间的本地用电。 */
export function summarizeEnergy(
  history: HistoryPoint[],
  devices: Device[],
  options: { days: number; price: number; now?: number },
): EnergySummary {
  const now = finite(options.now) ? options.now : Date.now();
  const days = finite(options.days) ? Math.min(400, Math.max(1, options.days)) : 1;
  const price = finite(options.price) && options.price >= 0 ? options.price : null;
  const from = now - days * DAY;
  const valid = retention(history, now).filter(
    (p) => p.at >= from && p.key.startsWith(ENERGY_PREFIX) && p.value >= 0,
  );
  const daily = new Map<string, { kwh: number; dids: Set<string> }>();
  const rows: EnergyDeviceSummary[] = devices.map((device) => {
    const counters = new Map<string, HistoryPoint[]>();
    for (const point of valid)
      if (
        point.did === device.did &&
        cumulativeEnergy(device, point.key.slice(ENERGY_PREFIX.length))
      ) {
        const points = counters.get(point.key) ?? [];
        points.push(point);
        counters.set(point.key, points);
      }
    // 多电量属性取最完整的计量来源。

    const intervals =
      [...counters.values()]
        .map(meterIntervals)
        .sort(
          (a, b) =>
            b.reduce((s, p) => s + p.end - p.start, 0) - a.reduce((s, p) => s + p.end - p.start, 0),
        )[0] ?? [];
    const observedMs = intervals.reduce((sum, item) => sum + item.end - item.start, 0);
    const kwh = intervals.length ? intervals.reduce((sum, item) => sum + item.kwh, 0) : null;
    for (const interval of intervals) {
      const day = localDay(interval.end);
      if (localDay(interval.start) !== day) continue;
      const bucket = daily.get(day) ?? { kwh: 0, dids: new Set<string>() };
      bucket.kwh += interval.kwh;
      bucket.dids.add(device.did);
      daily.set(day, bucket);
    }
    return {
      did: device.did,
      name: device.name,
      roomName: device.roomName,
      kwh,
      cost: kwh !== null && price !== null ? kwh * price : null,
      observedMs,
      intervals: intervals.length,
      partial: observedMs < now - from,
      ...(kwh === null ? { reason: '没有足够连续且单位明确的电量读数' } : {}),
    };
  });
  const known = rows.filter(
    (row): row is EnergyDeviceSummary & { kwh: number } => row.kwh !== null,
  );
  const kwh = known.length ? known.reduce((sum, row) => sum + row.kwh, 0) : null;
  const partial = !rows.length || rows.some((row) => row.partial);
  return {
    from,
    to: now,
    kwh,
    cost: kwh !== null && price !== null ? kwh * price : null,
    partial,
    devices: rows,
    daily: [...daily.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, bucket]) => ({ day, kwh: bucket.kwh, devices: bucket.dids.size })),
    message:
      kwh === null
        ? '暂无足够的真实电量采样。'
        : partial
          ? '仅统计连续采样覆盖的已知用电量；未采样时段和缺失设备不按零计算。'
          : '按连续采样差值统计，电费采用当前单一电价。',
  };
}
