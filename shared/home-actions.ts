import { UserVisibleError } from './errors';
import { meterReading } from './meter';
import { ENERGY_MODELS } from './energy-sources';
import type { Device, PropertyView } from './types';
import { switchValues } from './device-ui';
export const HOME_ACTIONS = {
  'lights-off': '全关灯',
  'plugs-off': '关闭普通插座',
  'climate-off': '关闭空调与风扇',
  away: '离开家',
  scene: '米家场景',
} as const;
export type HomeAction = keyof typeof HOME_ACTIONS;
export interface HomeActionResult {
  succeeded: number;
  failed: number;
  message: string;
}
export interface HomeActionShortcut {
  shortcut: string;
  action: HomeAction;
  sceneId?: string;
}

export const MAX_HOME_SHORTCUTS = 50;
export function homeShortcutEntries(
  value?: HomeActionShortcut | HomeActionShortcut[],
): HomeActionShortcut[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

/* 仅选择灯具的实际电源开关。 */
export function lightPowerProperties(device: Device): PropertyView[] {
  if (device.kind !== 'light') return [];
  return device.properties.filter(
    (p) =>
      p.access.includes('write') &&
      p.access.includes('read') &&
      /^(?:on|power|switch|switch-status|on-off)$/.test(p.name) &&
      !/indicator|backlight|night-light|status-light/.test(p.service ?? '') &&
      (p.service === 'light' || p.service === 'switch' || (p.siid === 2 && p.name === 'on')) &&
      switchValues(p) !== undefined,
  );
}

export function homePowerProperties(device: Device, action: HomeAction): PropertyView[] {
  if (device.kind === 'light')
    return action === 'lights-off' || action === 'away' ? lightPowerProperties(device) : [];
  const target =
    device.kind === 'plug' ? 'plugs-off' : device.kind === 'climate' ? 'climate-off' : '';
  if (!target || (action !== target && action !== 'away')) return [];
  if (
    device.kind === 'plug' &&
    (Object.hasOwn(ENERGY_MODELS, device.model) ||
      device.model === 'xiaomi.plug.04' ||
      device.properties.some(
        (p) =>
          meterReading(p, device) ||
          /^(electric-power|power-consumption|electric-energy|electric-current|voltage|power-consumption-accumulation-way)$/.test(
            p.name,
          ),
      ))
  )
    return [];
  return device.properties.filter(
    (p) =>
      p.access.includes('write') &&
      p.access.includes('read') &&
      /^(on|power|switch|switch-status|on-off)$/.test(p.name) &&
      switchValues(p) !== undefined &&
      /^(outlet|socket|air-conditioner|air-conditioner-outlet|fan|heater|thermostat)$/.test(
        p.service ?? '',
      ),
  );
}

/* 全局快捷键必须包含修饰键。 */
export function acceleratorKey(raw: unknown, allowEmpty = false): string {
  if (raw === '' && allowEmpty) return '';
  if (typeof raw !== 'string' || raw.length > 100) throw new UserVisibleError('快捷键格式无效');
  const parts = raw.split('+').map((part) => part.trim());
  if (parts.length < 2 || parts.some((part) => !part))
    throw new UserVisibleError('请使用 Ctrl+Alt+L 等组合快捷键');
  const modifiers: Record<string, string> = {
    ctrl: 'ctrl',
    control: 'ctrl',
    cmd: 'command',
    command: 'command',
    commandorcontrol: 'ctrl',
    cmdorctrl: 'ctrl',
    alt: 'alt',
    option: 'alt',
    shift: 'shift',
    super: 'super',
    meta: 'super',
    win: 'super',
  };
  const prefix = parts.slice(0, -1).map((part) => modifiers[part.toLowerCase()]);
  if (
    prefix.some((part) => !part) ||
    new Set(prefix).size !== prefix.length ||
    !prefix.some((part) => part !== 'shift')
  )
    throw new UserVisibleError('快捷键至少包含 Ctrl、Alt 或 Win，且修饰键不能重复');
  const key = parts.at(-1)!;
  if (
    !/^(?:[a-z0-9]|f(?:[1-9]|1\d|2[0-4])|space|tab|enter|return|escape|esc|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right)$/i.test(
      key,
    )
  )
    throw new UserVisibleError('快捷键按键不支持');
  const normalized = /^(return)$/i.test(key)
    ? 'enter'
    : /^(escape|esc)$/i.test(key)
      ? 'escape'
      : key.toLowerCase();
  return [...prefix.sort(), normalized].join('+');
}

export function validateHomeActionShortcuts(
  raw: unknown,
  trayShortcut: string,
): Record<string, HomeActionShortcut | HomeActionShortcut[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length > 500)
    throw new UserVisibleError('整屋快捷动作设置无效');
  const tray = acceleratorKey(trayShortcut, true);
  return Object.fromEntries(
    Object.entries(raw).map(([scope, value]) => {
      if (
        !scope ||
        scope.length > 500 ||
        ['__proto__', 'constructor', 'prototype'].includes(scope) ||
        !value ||
        typeof value !== 'object'
      )
        throw new UserVisibleError('整屋快捷动作设置无效');
      const entries = Array.isArray(value) ? value : [value];
      if (entries.length > MAX_HOME_SHORTCUTS)
        throw new UserVisibleError('每个家庭最多配置 50 个快捷动作');
      const used = new Set<string>();
      const validated = entries.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
          throw new UserVisibleError('整屋快捷动作设置无效');
        const item = entry as Record<string, unknown>,
          shortcut = typeof item.shortcut === 'string' ? item.shortcut.trim() : '';
        const key = acceleratorKey(shortcut, true);
        if (key && key === tray) throw new UserVisibleError('整屋动作快捷键不能与托盘快捷键相同');
        if (key && used.has(key)) throw new UserVisibleError('同一家庭的动作快捷键不能重复');
        if (key) used.add(key);
        if (typeof item.action !== 'string' || !Object.hasOwn(HOME_ACTIONS, item.action))
          throw new UserVisibleError('整屋快捷动作无效');
        if (
          item.action === 'scene' &&
          (typeof item.sceneId !== 'string' || !item.sceneId || item.sceneId.length > 200)
        )
          throw new UserVisibleError('请选择要执行的米家场景');
        return {
          shortcut,
          action: item.action,
          ...(item.action === 'scene' ? { sceneId: item.sceneId as string } : {}),
        } as HomeActionShortcut;
      });
      return [scope, Array.isArray(value) ? validated : validated[0]];
    }),
  );
}
