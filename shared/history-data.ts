import type { HistoryPoint, DailyEnergyPoint } from './types';

const DAY_MS = 86_400_000;
export const DAILY_ENERGY_RETENTION_MS = 401 * DAY_MS;
export const SAMPLE_RETENTION_MS = 400 * DAY_MS;
export const sampleRetentionMs = (key: string) =>
  key.startsWith('energy-') ? SAMPLE_RETENTION_MS : 35 * DAY_MS;

const text = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 500 && !/[\x00-\x1f]/.test(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const base = (v: Record<string, unknown>) =>
  finite(v.at) && v.at >= 0 && text(v.did) && (v.source === 'local' || v.source === 'cloud');

export function isHistoryPoint(v: unknown): v is HistoryPoint {
  return record(v) && base(v) && text(v.key) && finite(v.value);
}
export function isDailyEnergyPoint(v: unknown): v is DailyEnergyPoint {
  return record(v) && base(v) && finite(v.kwh) && v.kwh >= 0 && v.kwh <= Number.MAX_SAFE_INTEGER;
}
