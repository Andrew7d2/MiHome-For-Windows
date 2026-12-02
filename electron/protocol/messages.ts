import type { HomeMessage } from '../../shared/types';
import { createHash } from 'node:crypto';

function parameters(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    if (value.length > 16_384) return {};
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length <= 64
    ? (value as Record<string, unknown>)
    : {};
}

function identifier(value: unknown): string | null {
  if (value === undefined || value === null || value === 0) return '';
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (!id || id === '0') return '';
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(id) ? id : null;
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit).trim() : '';
}

function timestamp(value: unknown, now: number): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') || value === '') return null;
  const number = Number(value),
    at = number < 1e12 ? number * 1000 : number;
  return Number.isFinite(at) && at > 0 && at <= now + 60_000 ? at : null;
}

export function normalizeHomeMessages(
  raw: unknown,
  homeId: string,
  dids: string[],
  now = Date.now(),
): HomeMessage[] {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const records = Array.isArray(raw) ? raw : Array.isArray(data.messages) ? data.messages : [];
  const known = new Set(dids),
    result = new Map<string, HomeMessage>();
  for (const value of records.slice(0, 500)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const params = parameters(row.params),
      payload = parameters(params.body);
    const homes = [row.home_id, params.home_id, payload.home_id].map(identifier);
    const deviceIds = [row.did, params.did, payload.did].map(identifier);
    if (homes.includes(null) || deviceIds.includes(null)) continue;
    const scopes = new Set(homes.filter(Boolean)),
      devices = new Set(deviceIds.filter(Boolean));
    if (scopes.size > 1 || devices.size > 1) continue;
    const scope = [...scopes][0] ?? '';
    const did = [...devices][0] ?? '';
    if (scope ? scope !== homeId : !did || !known.has(did)) continue;
    const title = text(row.title, 200),
      body = text(row.content, 4000);
    const at = timestamp(row.ctime, now);
    if ((!title && !body) || at === null) continue;
    const identity =
      row.msg_id === undefined
        ? createHash('sha256')
            .update(JSON.stringify([homeId, did, at, title, body]))
            .digest('hex')
            .slice(0, 24)
        : String(row.msg_id).slice(0, 200);
    const id = `cloud:${homeId}:${identity}`;
    result.set(id, {
      id,
      homeId,
      deviceId: did || undefined,
      title: title || (did ? '设备通知' : '场景日志'),
      body,
      at,
      level: /报警|超标|未关|故障|离线|异常/.test(title + body) ? 'warning' : 'info',
      category: did ? '设备通知' : '场景日志',
      read:
        row.is_new === 0 || row.is_new === '0' || row.is_new === false
          ? true
          : row.is_new === 1 || row.is_new === '1' || row.is_new === true
            ? false
            : undefined,
    });
  }
  return [...result.values()].sort((a, b) => b.at - a.at);
}

/* 日志逐条校验所属家庭。 */
export function normalizeSceneHistory(
  raw: unknown,
  homeId: string,
  now = Date.now(),
): HomeMessage[] {
  const data = parameters(raw);
  const records = Array.isArray(data.history) ? data.history : [];
  const result = new Map<string, HomeMessage>();
  for (const value of records.slice(0, 500)) {
    const row = parameters(value);
    const homes = [row.homeId, row.home_id].map(identifier);
    if (homes.includes(null)) continue;
    const scopes = new Set(homes.filter(Boolean));
    if (scopes.size !== 1 || !scopes.has(homeId) || row.noRecordLog === true) continue;
    const title = text(row.name, 200),
      at = timestamp(row.time, now);
    if (!title || at === null) continue;
    const targets = Array.isArray(row.msg) ? row.msg.slice(0, 64).map(parameters) : [];
    const success = (value: unknown) => value === 0 || value === '0';
    const failedCode = (value: unknown) =>
      (typeof value === 'number' && Number.isFinite(value) && value !== 0) ||
      (typeof value === 'string' && /^-?\d+$/.test(value) && Number(value) !== 0);
    const failed =
      row.status === 'failed' ||
      row.status === 'error' ||
      targets.some((target) =>
        [target.error, target.local_error, target.origCode].some(failedCode),
      );
    const confirmed =
      targets.length > 0 &&
      targets.every(
        (target) =>
          success(target.error) &&
          [target.local_error, target.origCode].every(
            (code) => code === undefined || success(code),
          ),
      );
    const body = failed
      ? '执行失败或部分动作失败'
      : row.status === 'running'
        ? '正在执行'
        : confirmed
          ? '执行成功'
          : row.status === 'completed'
            ? '执行完成'
            : '执行记录';
    // 超大场景编号不单独用作身份。
    const identity = createHash('sha256')
      .update(JSON.stringify([homeId, row.userSceneId, at, title, row.status, targets]))
      .digest('hex')
      .slice(0, 24);
    const id = `cloud:${homeId}:scene:${identity}`;
    result.set(id, {
      id,
      homeId,
      title,
      body,
      at,
      level: failed ? 'warning' : 'info',
      category: '场景日志',
    });
  }
  return [...result.values()].sort((a, b) => b.at - a.at);
}

export function messageSourceWarning(
  homeId: string,
  source: '设备通知' | '场景日志',
  now: number,
): HomeMessage {
  return {
    id: `cloud:${homeId}:source-warning:${source}`,
    homeId,
    title: `${source}暂未同步`,
    body: '部分通知已同步，请刷新重试未同步的内容。',
    at: now,
    level: 'warning',
    category: '同步提示',
    read: true,
  };
}
