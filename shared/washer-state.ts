import { ENVIRONMENT_GAP_MS, measurementName } from './environment';
import type { Device, PropertyView } from './types';

export const isWasherStateProperty = (name: string) =>
  /^(?:status|state|washer-status|working-state|run-status|running-status|wash-status|operation-status)$/.test(
    measurementName(name),
  );

function readTime(property: PropertyView, now: number): number | null {
  const at = property.updatedAt;
  return property.access.includes('read') &&
    ['ok', 'stale'].includes(property.status) &&
    typeof at === 'number' &&
    Number.isFinite(at) &&
    at >= 0 &&
    at <= now
    ? at
    : null;
}

function stale(device: Device, property: PropertyView, now: number): boolean {
  const at = readTime(property, now);
  return !device.online || property.status !== 'ok' || at === null || now - at > ENVIRONMENT_GAP_MS;
}

function latest(device: Device, now: number, accepts: (p: PropertyView) => boolean) {
  return device.properties
    .filter((p) => readTime(p, now) !== null && accepts(p))
    .sort(
      (a, b) =>
        Number(stale(device, a, now)) - Number(stale(device, b, now)) ||
        b.updatedAt! - a.updatedAt!,
    )[0];
}

/* 仅用剩余工作时间估算完成时刻。 */
function remainingMs(property: PropertyView): number | null {
  if (
    !/^(?:left-time|remaining-time|remain-time|work-left-time|left-work-time|remaining-work-time|remain-work-time|remaining-duration|remaining-work-duration)$/.test(
      measurementName(property.name),
    )
  )
    return null;
  if (!/^(?:float|double|u?int(?:8|16|32|64)?)$/.test(property.format) || property.values?.length)
    return null;
  const value = property.value;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (property.range && (value < property.range[0] || value > property.range[1])) return null;
  const unit = (property.unit ?? '').toLowerCase().trim();
  const factor = ['minute', 'minutes', 'min', '分钟'].includes(unit)
    ? 60_000
    : ['second', 'seconds', 's', '秒'].includes(unit)
      ? 1000
      : ['hour', 'hours', 'h', '小时'].includes(unit)
        ? 3_600_000
        : null;
  if (factor === null) return null;
  const duration = value * factor;
  return Number.isFinite(duration) && duration <= 7 * 86400_000 ? duration : null;
}

function labelOf(property: PropertyView): string | null {
  return (
    (
      property.values?.find((entry) => entry.value === property.value)?.description ??
      (property.format === 'string' && typeof property.value === 'string' ? property.value : '')
    )?.trim() || null
  );
}

const activeState = (label: string) =>
  /^(?:running|working|washing|rinsing|spinning|drying|prewash|soaking|cooling|sterilizing|weighing|运行中?|工作中?|洗涤中?|清洗中?|漂洗中?|脱水中?|烘干中?|称重中?|预洗中?|主洗中?|洗涤浸泡|防皱浸泡|烘干后冷却|蒸汽除菌|吹风抖散|衣物护理)$/i.test(
    label,
  );

export function formatWorkDuration(duration: number): string {
  return duration > 0 && duration < 60_000
    ? `${Math.ceil(duration / 1000)} 秒`
    : `${Math.ceil(duration / 60_000)} 分钟`;
}

export function formatWorkFinish(finish: number, now: number): string {
  const date = new Date(finish);
  const prefix =
    date.toDateString() !== new Date(now).toDateString()
      ? `${date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} `
      : '';
  return (
    prefix + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  );
}

/* 按规格枚举识别运行状态。 */
export function washerRuntime(device: Device, now = Date.now()) {
  const status = latest(
    device,
    now,
    (p) =>
      /^(?:status|state|washer-status|working-state)$/.test(measurementName(p.name)) &&
      labelOf(p) !== null,
  );
  const stage = latest(
    device,
    now,
    (p) =>
      /^(?:run-status|running-status|wash-status|operation-status)$/.test(
        measurementName(p.name),
      ) && labelOf(p) !== null,
  );
  const state =
    (status && !stale(device, status, now) ? status : null) ??
    (stage && !stale(device, stage, now) ? stage : null) ??
    status ??
    stage;
  const power = latest(
    device,
    now,
    (p) => p.siid === 2 && p.piid === 1 && p.name === 'on' && p.format === 'bool',
  );
  const poweredOff =
    !!power && !stale(device, power, now) && (power.value === false || power.value === 0);
  const label = poweredOff ? '已关闭' : state ? labelOf(state)! : '';
  const stateStale = poweredOff ? false : !state || stale(device, state, now);
  const running = activeState(label);
  const paused = /^(?:paused?|暂停中?|已暂停)$/i.test(label);
  const reserved = /^(?:scheduled|reserved|预约中?)$/i.test(label);
  const remaining = latest(device, now, (p) => remainingMs(p) !== null);
  const duration = remaining ? remainingMs(remaining)! : null;
  const finish = remaining && duration !== null ? remaining.updatedAt! + duration : null;
  const remainingStale =
    !remaining || stale(device, remaining, now) || (running && duration! > 0 && finish! <= now);
  const estimate = running && !stateStale && !remainingStale && duration! > 0 && finish! > now;
  return {
    label,
    running,
    paused,
    reserved,
    stateStale,
    duration,
    remainingStale,
    stage:
      running && stage && !stale(device, stage, now) && activeState(labelOf(stage)!)
        ? labelOf(stage)!
        : '',
    finish: estimate ? finish : null,
    remaining: estimate ? Math.max(0, finish! - now) : duration,
  };
}
