// SPDX-License-Identifier: GPL-3.0-or-later
import type { Device, HistoryPoint, PropertyView } from '../shared/types';
import { collectSamples, retention } from '../shared/analytics';
import { ProtocolError, type MijiaClient } from './protocol';

const ENVIRONMENT_KEYS = new Set([
  'temperature',
  'humidity',
  'pm2.5',
  'co2',
  'tvoc',
  'formaldehyde',
]);
const CACHE_MS = 5 * 60_000;
const MAX_PROPERTIES = 24;
const ENVIRONMENT_BUDGET_MS = 20000;
const cache = new WeakMap<MijiaClient, Map<string, { at: number; points: HistoryPoint[] }>>();
const inFlight = new WeakMap<MijiaClient, Map<string, Promise<HistoryPoint[]>>>();
interface HistoryTask {
  device: Device;
  property: PropertyView;
}

function tasksFor(devices: Device[], now: number): HistoryTask[] {
  const tasks: HistoryTask[] = [];
  for (const device of devices)
    for (const property of device.properties) {
      if (
        !property.access.includes('read') ||
        !/^(float|u?int(?:8|16|32|64)?)$/.test(property.format)
      )
        continue;
      // 零值仅用于匹配元数据，不作为采样。

      const probe = { ...property, status: 'ok' as const, value: 0, updatedAt: now };
      const points = collectSamples([{ ...device, online: true, properties: [probe] }], now);
      if (points.some((point) => ENVIRONMENT_KEYS.has(point.key))) tasks.push({ device, property });
    }
  return tasks.slice(0, MAX_PROPERTIES);
}

export async function environmentHistory(
  client: MijiaClient,
  devices: Device[],
  days: number,
  now = Date.now(),
): Promise<HistoryPoint[]> {
  if (![1, 7, 30].includes(days) || !Number.isSafeInteger(now) || now < days * 86400_000)
    throw new ProtocolError('环境历史仅支持 1、7 或 30 天。', 'validation');
  const account = client.accountKey();
  if (!account) throw new ProtocolError('请先登录后读取云端历史。', 'auth');
  const snapshot = structuredClone(devices);
  const tasks = tasksFor(snapshot, now);
  const key = JSON.stringify([
    account,
    days,
    tasks.map((task) => [
      task.device.did,
      task.device.homeId,
      task.device.model,
      task.device.kind,
      task.property.siid,
      task.property.piid,
      task.property.name,
      task.property.unit,
      task.property.description,
    ]),
  ]);
  let entries = cache.get(client);
  if (!entries) {
    entries = new Map();
    cache.set(client, entries);
  }
  const cached = entries.get(key);
  if (cached && now >= cached.at && now - cached.at < CACHE_MS)
    return structuredClone(cached.points);
  let active = inFlight.get(client);
  if (!active) {
    active = new Map();
    inFlight.set(client, active);
  }
  const running = active.get(key);
  if (running) return structuredClone(await running);
  const work = (async () => {
    let cursor = 0;
    const points: HistoryPoint[] = [];
    const deadline = performance.now() + ENVIRONMENT_BUDGET_MS;
    await Promise.all(
      Array.from({ length: Math.min(3, tasks.length) }, async () => {
        while (cursor < tasks.length) {
          const remaining = deadline - performance.now();
          if (remaining < 1) break;
          if (client.accountKey() !== account)
            throw new ProtocolError('账号已变化，云端历史读取已取消。', 'cancelled');
          const task = tasks[cursor++];
          try {
            const records = await client.getPropertyHistory({
              did: task.device.did,
              siid: task.property.siid,
              piid: task.property.piid,
              start: now - days * 86400_000,
              end: now,
              budgetMs: Math.min(10000, remaining),
            });
            for (const record of records) {
              if (typeof record.value !== 'number' || !Number.isFinite(record.value)) continue;
              const property = {
                ...task.property,
                value: record.value,
                status: 'ok' as const,
                updatedAt: record.at,
              };
              // 按历史观测时间校验读数。

              for (const point of collectSamples(
                [{ ...task.device, online: true, properties: [property] }],
                record.at,
              )) {
                if (ENVIRONMENT_KEYS.has(point.key)) points.push({ ...point, source: 'cloud' });
              }
            }
          } catch (error) {
            if (error instanceof ProtocolError && ['auth', 'cancelled'].includes(error.kind))
              throw error;
          }
        }
      }),
    );
    if (client.accountKey() !== account)
      throw new ProtocolError('账号已变化，云端历史读取已取消。', 'cancelled');
    const normalized = retention(points, now);
    entries!.set(key, { at: now, points: normalized });
    while (entries!.size > 8) entries!.delete(entries!.keys().next().value!);
    return normalized;
  })();
  active.set(key, work);
  try {
    return structuredClone(await work);
  } finally {
    if (active.get(key) === work) active.delete(key);
  }
}
export function clearEnvironmentHistoryCache(client: MijiaClient) {
  cache.delete(client);
  inFlight.delete(client);
}
