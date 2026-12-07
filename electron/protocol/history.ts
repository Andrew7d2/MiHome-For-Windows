// SPDX-License-Identifier: GPL-3.0-or-later
import {
  ProtocolError,
  type PropertyHistoryQuery,
  type PropertyHistoryPoint,
  type PropertyValue,
  type EventHistoryQuery,
  type EventHistoryPoint,
  type BleDoorHistoryQuery,
} from './types';
import { identifier, positiveId } from './spec';
import { array } from './transport';

export const PROPERTY_HISTORY_PAGE_SIZE = 500;
const PROPERTY_HISTORY_MAX_PAGES = 4;
const PROPERTY_HISTORY_TIMEOUT_MS = 60000;
export function validateHistoryQuery(query: PropertyHistoryQuery, now: number) {
  positiveId(query.siid);
  positiveId(query.piid);
  validateHistoryRange(query, now);
}
export function validateHistoryRange(query: BleDoorHistoryQuery, now: number) {
  identifier(query.did);
  if (
    !Number.isSafeInteger(query.start) ||
    !Number.isSafeInteger(query.end) ||
    query.start < 0 ||
    query.end <= query.start ||
    query.end > now ||
    query.end - query.start > 90 * 86400_000 ||
    query.start < now - 90 * 86400_000 - 1000
  ) {
    throw new ProtocolError('云端属性历史仅支持过去 90 天内的有效时间范围。', 'validation');
  }
  if (
    query.budgetMs !== undefined &&
    (!Number.isFinite(query.budgetMs) ||
      query.budgetMs < 1 ||
      query.budgetMs > PROPERTY_HISTORY_TIMEOUT_MS)
  )
    throw new ProtocolError('历史读取时间预算无效。', 'validation');
}
function historyValue(value: unknown): PropertyValue | undefined {
  if (typeof value === 'string') {
    if (value.length > 8192) return undefined;
    const original = value;
    try {
      value = JSON.parse(value);
    } catch {
      return original;
    }
  }
  if (Array.isArray(value)) {
    if (value.length !== 1) return undefined;
    value = value[0];
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
/* 仅接收标识匹配的标量属性记录。 */
export function normalizePropertyHistory(
  raw: unknown,
  query: PropertyHistoryQuery,
): PropertyHistoryPoint[] {
  if (!Array.isArray(raw) || raw.length > 1000)
    throw new ProtocolError('云端属性历史列表格式异常。', 'response');
  const result = new Map<number, PropertyValue>();
  const conflicts = new Set<number>();
  for (const source of raw) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const row = source as Record<string, unknown>;
    if (
      (row.code !== undefined && row.code !== 0) ||
      (row.did !== undefined && String(row.did) !== query.did) ||
      (row.key !== undefined && row.key !== `${query.siid}.${query.piid}`) ||
      (row.type !== undefined && row.type !== 'prop')
    )
      continue;
    if (
      typeof row.time !== 'number' &&
      !(typeof row.time === 'string' && /^\d+(?:\.\d+)?$/.test(row.time))
    )
      continue;
    const at = Number(row.time) * 1000;
    if (!Number.isSafeInteger(at) || at < query.start || at > query.end) continue;
    const value = historyValue(row.value);
    if (value === undefined || conflicts.has(at)) continue;
    if (result.has(at) && !Object.is(result.get(at), value)) {
      result.delete(at);
      conflicts.add(at);
    } else result.set(at, value);
  }
  return [...result].sort((a, b) => a[0] - b[0]).map(([at, value]) => ({ at, value }));
}

/* 事件只保留发生时间，不传出原始参数。 */
export function normalizeEventHistory(raw: unknown, query: EventHistoryQuery): EventHistoryPoint[] {
  if (!Array.isArray(raw) || raw.length > 1000)
    throw new ProtocolError('云端事件历史列表格式异常。', 'response');
  const times = new Set<number>();
  for (const source of raw) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const row = source as Record<string, unknown>;
    if (
      (row.code !== undefined && row.code !== 0) ||
      (row.did !== undefined && String(row.did) !== query.did) ||
      (row.key !== undefined && row.key !== `${query.siid}.${query.eiid}`) ||
      (row.type !== undefined && row.type !== 'event') ||
      (typeof row.time !== 'number' &&
        !(typeof row.time === 'string' && /^\d+(?:\.\d+)?$/.test(row.time)))
    )
      continue;
    const at = Number(row.time) * 1000;
    if (Number.isSafeInteger(at) && at >= query.start && at <= query.end) times.add(at);
  }
  return [...times].sort((a, b) => a - b).map((at) => ({ at }));
}

export function normalizeBleDoorHistory(
  raw: unknown,
  query: BleDoorHistoryQuery,
): PropertyHistoryPoint[] {
  if (!Array.isArray(raw) || raw.length > 1000)
    throw new ProtocolError('云端蓝牙门窗历史列表格式异常。', 'response');
  const values = new Map<number, string>();
  const conflicts = new Set<number>();
  for (const source of raw) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const row = source as Record<string, unknown>;
    if (
      (row.code !== undefined && row.code !== 0) ||
      (row.did !== undefined && String(row.did) !== query.did) ||
      (row.key !== undefined && row.key !== '4121') ||
      (row.type !== undefined && row.type !== 'prop') ||
      (typeof row.time !== 'number' &&
        !(typeof row.time === 'string' && /^\d+(?:\.\d+)?$/.test(row.time)))
    )
      continue;
    const at = Number(row.time) * 1000;
    if (!Number.isSafeInteger(at) || at < query.start || at > query.end) continue;
    const value = historyValue(row.value);
    if (typeof value !== 'string' || !/^[0-9a-f]{2}$/i.test(value) || conflicts.has(at)) continue;
    const normalized = value.toLowerCase();
    if (values.has(at) && values.get(at) !== normalized) {
      values.delete(at);
      conflicts.add(at);
    } else values.set(at, normalized);
  }
  return [...values].sort((a, b) => a[0] - b[0]).map(([at, value]) => ({ at, value }));
}

export async function readPropertyPages(
  query: BleDoorHistoryQuery,
  readPage: (fromSeconds: number, toSeconds: number, timeoutMs: number) => Promise<unknown>,
  current: () => boolean,
  normalize: (raw: unknown) => PropertyHistoryPoint[],
  onPartial?: () => void,
): Promise<PropertyHistoryPoint[]> {
  const deadline = performance.now() + (query.budgetMs ?? PROPERTY_HISTORY_TIMEOUT_MS);
  const points = new Map<number, PropertyValue>(),
    conflicts = new Set<number>();
  let start = Math.floor(query.start / 1000),
    end = Math.ceil(query.end / 1000);
  let direction: 'older' | 'newer' | undefined;
  for (let page = 0; page < PROPERTY_HISTORY_MAX_PAGES && end > start; page++) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      onPartial?.();
      break;
    }
    if (!current()) throw new ProtocolError('账号已变化，历史读取已取消。', 'cancelled');
    let raw: unknown[];
    try {
      raw = array(await readPage(start, end, Math.min(10000, remaining)));
    } catch (error) {
      if (
        points.size &&
        error instanceof ProtocolError &&
        ['network', 'timeout'].includes(error.kind)
      ) {
        onPartial?.();
        break;
      }
      throw error;
    }
    if (!current()) throw new ProtocolError('账号已变化，历史读取已取消。', 'cancelled');
    const normalized = normalize(raw);
    for (const point of normalized) {
      if (conflicts.has(point.at)) continue;
      if (points.has(point.at) && !Object.is(points.get(point.at), point.value)) {
        points.delete(point.at);
        conflicts.add(point.at);
      } else points.set(point.at, point.value);
    }
    if (raw.length < PROPERTY_HISTORY_PAGE_SIZE) break;
    if (!normalized.length || page === PROPERTY_HISTORY_MAX_PAGES - 1) {
      onPartial?.();
      break;
    }
    // 按首屏排序方向推进单调游标。

    if (!direction) {
      const times = raw
        .map((row) => Number((row as Record<string, unknown>)?.time))
        .filter(Number.isFinite);
      direction = times.length > 1 && times[0] < times[times.length - 1] ? 'newer' : 'older';
    }
    if (direction === 'older') {
      const next = Math.floor(normalized[0].at / 1000) - 1;
      if (next >= end) {
        onPartial?.();
        break;
      }
      end = next;
    } else {
      const next = Math.floor(normalized[normalized.length - 1].at / 1000) + 1;
      if (next <= start) {
        onPartial?.();
        break;
      }
      start = next;
    }
  }
  return [...points].sort((a, b) => a[0] - b[0]).map(([at, value]) => ({ at, value }));
}
