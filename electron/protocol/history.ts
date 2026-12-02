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

export const PROPERTY_HISTORY_PAGE_SIZE = 500;
export const PROPERTY_HISTORY_MAX_PAGES = 4;
export const PROPERTY_HISTORY_TIMEOUT_MS = 60000;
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
