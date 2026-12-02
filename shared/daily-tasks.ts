import type { Device, PropertyView } from './types';
import { switchValues } from './device-ui';

export interface DailyTask {
  id: string;
  accountId: string;
  homeId: string;
  did: string;
  model: string;
  siid: number;
  piid: number;
  time: string;
  action: 'on' | 'off';
  enabled: boolean;
  createdAt: number;
  name?: string;
  deviceName?: string;
}
export const MAX_DAILY_TASKS = 100;
export function validateDailyTasks(raw: unknown): DailyTask[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_DAILY_TASKS) throw new Error('每日定时任务格式无效');
  const ids = new Set<string>();
  return raw.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('每日定时任务格式无效');
    const task = value as Record<string, unknown>;
    const text = (key: string, max = 200) => {
      const value = task[key];
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > max ||
        /[\u0000-\u001f\u007f]/.test(value)
      )
        throw new Error('每日定时任务标识无效');
      return value;
    };
    const id = text('id', 100),
      accountId = text('accountId'),
      homeId = text('homeId');
    const identity = JSON.stringify([accountId, id]);
    if (ids.has(identity)) throw new Error('每日定时任务标识重复');
    ids.add(identity);
    if (
      typeof task.time !== 'string' ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(task.time) ||
      !['on', 'off'].includes(task.action as string) ||
      typeof task.enabled !== 'boolean' ||
      !Number.isSafeInteger(task.siid) ||
      Number(task.siid) < 1 ||
      Number(task.siid) > 65535 ||
      !Number.isSafeInteger(task.piid) ||
      Number(task.piid) < 1 ||
      Number(task.piid) > 65535 ||
      typeof task.createdAt !== 'number' ||
      !Number.isSafeInteger(task.createdAt) ||
      task.createdAt < 0 ||
      task.createdAt > 8_640_000_000_000_000
    )
      throw new Error('每日定时任务时间或动作无效');
    const result: DailyTask = {
      id,
      accountId,
      homeId,
      did: text('did'),
      model: text('model', 160),
      siid: Number(task.siid),
      piid: Number(task.piid),
      time: task.time,
      action: task.action as DailyTask['action'],
      enabled: task.enabled,
      createdAt: task.createdAt,
    };
    for (const key of ['name', 'deviceName'] as const)
      if (task[key] !== undefined) result[key] = text(key, 100);
    return result;
  });
}

export function scheduledPowerProperties(device: Device): PropertyView[] {
  if (!['light', 'plug', 'climate', 'purifier', 'switch', 'camera'].includes(device.kind))
    return [];
  return device.properties.filter(
    (property) =>
      property.access.includes('read') &&
      property.access.includes('write') &&
      /^(on|power|switch|switch-status|on-off)$/.test(property.name) &&
      /^(light|switch|outlet|socket|air-conditioner|air-conditioner-outlet|fan|heater|thermostat|air-purifier|humidifier|dehumidifier|camera-control)$/.test(
        property.service ?? '',
      ) &&
      !/indicator|backlight|night-light|lock|door|alarm|motor/.test(property.service ?? '') &&
      switchValues(property) !== undefined,
  );
}
