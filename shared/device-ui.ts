import type { PropertyView, Snapshot } from './types';

export const isBattery = (p: Pick<PropertyView, 'access' | 'name'>): boolean =>
  p.access.includes('read') &&
  /^(battery(-level|-percentage|-status|-voltage|-state)?|charging-state|low-battery)$/.test(
    p.name,
  );

export const isConsumable = (p: PropertyView): boolean =>
  p.access.includes('read') &&
  !/serial|factory|manufactur|production|date|type|sn$|rfid|tag|reset/i.test(p.name) &&
  /filter|brush|mop|consumable|滤芯|滤网|主刷|边刷|拖布|耗材/i.test(p.name + ' ' + p.description) &&
  /life|remain|left|used.*(time|percent)|寿命|剩余|已使用.*(时间|百分比)/i.test(
    p.name + ' ' + p.description,
  );

export function brightnessPercent(p: PropertyView, value: number): number {
  const [min, max] = p.range ?? [];
  return p.name === 'brightness' && min !== undefined && max > 100
    ? Math.round(((value - min) / (max - min)) * 100)
    : value;
}

export function switchValues(p: PropertyView): [unknown, unknown] | undefined {
  if (p.format === 'bool') return [false, true];
  const off = p.values?.find((v) => /^(off|disabled|关闭|关|禁用)$/i.test(v.description.trim()));
  const on = p.values?.find((v) => /^(on|enabled|开启|开|启用)$/i.test(v.description.trim()));
  if (off && on && p.values?.length === 2) return [off.value, on.value];
  if (
    /^(on|power|switch|switch-status|on-off)$/.test(p.name) &&
    /^u?int/.test(p.format) &&
    p.range?.[0] === 0 &&
    p.range[1] === 1
  )
    return [0, 1];
  return undefined;
}

export const orderScope = (s: Snapshot, deviceId?: string): string =>
  JSON.stringify([s.mode === 'demo' ? 'demo' : (s.account?.id ?? ''), deviceId ?? s.homeId]);

export function ordered<T>(items: T[], ids: string[], key: (item: T) => string): T[] {
  const positions = new Map(ids.map((id, index) => [id, index]));
  return [...items].sort(
    (a, b) => (positions.get(key(a)) ?? ids.length) - (positions.get(key(b)) ?? ids.length),
  );
}

export function moveBefore(ids: string[], source: string, target: string): string[] {
  if (source === target || !ids.includes(source) || !ids.includes(target)) return ids;
  const result = ids.filter((id) => id !== source);
  result.splice(result.indexOf(target), 0, source);
  return result;
}
