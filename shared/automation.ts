import { UserVisibleError } from './errors';
import { HOME_ACTIONS, type HomeAction } from './home-actions';
import { isPrimaryAction, isPrimaryControl, isReadOnlyAction } from './control-policy';
import type { Device, PropertyView } from './types';

export type AutomationAction =
  | { kind: 'scene'; sceneId: string }
  | { kind: 'home'; action: Exclude<HomeAction, 'scene'> }
  | {
      kind: 'property';
      did: string;
      model: string;
      siid: number;
      piid: number;
      value: boolean | number;
    }
  | { kind: 'action'; did: string; model: string; siid: number; aiid: number };
export type WindowsTrigger =
  | { kind: 'login' | 'lock' | 'unlock' | 'resume' }
  | { kind: 'idle'; seconds: number }
  | { kind: 'process-start' | 'process-exit'; exe: string };
export interface WindowsRule {
  id: string;
  accountId: string;
  homeId: string;
  name: string;
  enabled: boolean;
  trigger: WindowsTrigger;
  actions: AutomationAction[];
  cooldown: number;
}
export type TaskRepeat = 'daily' | 'weekdays' | 'weekends' | { days: number[] } | { date: string };

function automationId(value: unknown, max = 200): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw new UserVisibleError('自动化名称或标识无效');
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new UserVisibleError('自动化数值无效');
  return value;
}

function automationObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new UserVisibleError('自动化格式无效');
  return value as Record<string, unknown>;
}

export function validateAutomationActions(raw: unknown): AutomationAction[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 12)
    throw new UserVisibleError('每条规则须配置 1–12 个动作');
  return raw.map((value) => {
    const action = automationObject(value);
    if (action.kind === 'scene') return { kind: 'scene', sceneId: automationId(action.sceneId) };
    if (
      action.kind === 'home' &&
      typeof action.action === 'string' &&
      action.action !== 'scene' &&
      Object.hasOwn(HOME_ACTIONS, action.action)
    )
      return { kind: 'home', action: action.action as Exclude<HomeAction, 'scene'> };
    if (action.kind !== 'action' && action.kind !== 'property')
      throw new UserVisibleError('自动化动作不受支持');
    const did = automationId(action.did),
      model = automationId(action.model),
      siid = integer(action.siid, 1, 65535);
    if (action.kind === 'action')
      return { kind: 'action', did, model, siid, aiid: integer(action.aiid, 1, 65535) };
    if (
      typeof action.value !== 'boolean' &&
      !(typeof action.value === 'number' && Number.isFinite(action.value))
    )
      throw new UserVisibleError('属性值无效');
    return {
      kind: 'property',
      did,
      model,
      siid,
      piid: integer(action.piid, 1, 65535),
      value: action.value,
    };
  });
}

function validateTrigger(raw: unknown): WindowsTrigger {
  const trigger = automationObject(raw);
  if (
    trigger.kind === 'login' ||
    trigger.kind === 'lock' ||
    trigger.kind === 'unlock' ||
    trigger.kind === 'resume'
  )
    return { kind: trigger.kind };
  if (trigger.kind === 'idle')
    return { kind: 'idle', seconds: integer(trigger.seconds, 30, 86_400) };
  if (
    (trigger.kind === 'process-start' || trigger.kind === 'process-exit') &&
    typeof trigger.exe === 'string' &&
    /^[^\\/:*?"<>|\x00-\x1f]{1,100}\.exe$/i.test(trigger.exe)
  )
    return { kind: trigger.kind, exe: trigger.exe.trim().toLowerCase() };
  throw new UserVisibleError('自动化触发条件无效');
}

export function validateWindowsRules(raw: unknown): WindowsRule[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 100)
    throw new UserVisibleError('Windows 自动化规则格式无效');
  const ids = new Set<string>();
  return raw.map((value) => {
    const rule = automationObject(value);
    const id = automationId(rule.id, 100),
      accountId = automationId(rule.accountId),
      homeId = automationId(rule.homeId);
    const key = JSON.stringify([accountId, id]);
    if (ids.has(key) || typeof rule.enabled !== 'boolean')
      throw new UserVisibleError('自动化规则标识或状态无效');
    ids.add(key);
    return {
      id,
      accountId,
      homeId,
      name: automationId(rule.name, 100),
      enabled: rule.enabled,
      trigger: validateTrigger(rule.trigger),
      actions: validateAutomationActions(rule.actions),
      cooldown: integer(rule.cooldown, 30, 86400),
    };
  });
}

export function validateTaskRepeat(value: unknown): TaskRepeat {
  if (value === 'daily' || value === 'weekdays' || value === 'weekends') return value;
  const r = automationObject(value);
  if (typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) {
    const date = Date.parse(r.date);
    if (Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === r.date)
      return { date: r.date };
  }
  if (Array.isArray(r.days) && r.days.length && r.days.length <= 7)
    return { days: [...new Set(r.days.map((day) => integer(day, 0, 6)))].sort() };
  throw new UserVisibleError('任务重复日期无效');
}

export function taskMatchesDay(repeat: TaskRepeat | undefined, date: Date, day: string): boolean {
  if (!repeat || repeat === 'daily') return true;
  const week = date.getDay();
  if (repeat === 'weekdays') return week >= 1 && week <= 5;
  if (repeat === 'weekends') return week === 0 || week === 6;
  return 'date' in repeat ? repeat.date === day : repeat.days.includes(week);
}

export function automationProperty(device: Device, property: PropertyView): boolean {
  return (
    !['camera', 'lock', 'washer'].includes(device.kind) &&
    property.access.includes('read') &&
    isPrimaryControl(property) &&
    (property.format === 'bool' || !!property.values?.length || !!property.range?.length)
  );
}

export function automationActions(device: Device) {
  return device.actions.filter(
    (action) =>
      action.in.length === 0 &&
      isPrimaryAction(device.kind, action) &&
      !isReadOnlyAction(action, device.properties),
  );
}
