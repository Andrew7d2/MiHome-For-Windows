import type { Settings } from './types';

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
export function settingsEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => settingsEqual(value, b[index]))
    );
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return (
    keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every((key) => Object.hasOwn(b, key) && settingsEqual(a[key], b[key]))
  );
}
/* 仅用本地改动覆盖最新设置。 */
export function mergeSettingsDraft(
  base: Settings,
  draft: Settings,
  latest: Settings,
): { settings: Settings; conflicts: string[] } {
  const conflicts: string[] = [];
  const merge = (before: unknown, local: unknown, remote: unknown, path: string): unknown => {
    if (settingsEqual(local, before)) return remote;
    if (settingsEqual(remote, before) || settingsEqual(local, remote)) return local;
    const atomic =
      path === 'weatherLocation' ||
      path === 'electricityTariff.openingUsage' ||
      path.startsWith('homeActionShortcuts.');
    if (!atomic && (object(before) || before === undefined) && object(local) && object(remote)) {
      const result: Record<string, unknown> = {};
      for (const key of new Set([
        ...Object.keys(before ?? {}),
        ...Object.keys(local),
        ...Object.keys(remote),
      ])) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
        const value = merge(before?.[key], local[key], remote[key], path ? `${path}.${key}` : key);
        if (value !== undefined) result[key] = value;
      }
      return result;
    }
    conflicts.push(path);
    return local;
  };
  return { settings: merge(base, draft, latest, '') as Settings, conflicts };
}

export function settingFieldName(path: string): string {
  const labels: Record<string, string> = {
    electricityPrice: '单一电价',
    electricityTariff: '电费计费',
    theme: '界面主题',
    refreshSeconds: '刷新间隔',
    zoom: '界面缩放',
    trayColumns: '托盘布局',
    traySpeakerTargets: '托盘控制音箱',
    dailyTasks: '每日定时任务',
    dailyTasksEnabled: '每日任务总开关',
    homeActionShortcuts: '家庭快捷动作',
    environmentSources: '顶部读数来源',
    autoStart: '开机启动',
    silentStart: '静默启动',
    closeToTray: '关闭进托盘',
    trayShortcut: '托盘快捷键',
    systemNotifications: '系统通知',
    returnHomeAfterCamera: '查看摄像头后切回原家庭',
    weatherLocation: '天气城市',
    defaultHomeId: '默认家庭',
    hiddenPages: '页面显示',
    pageOrder: '页面排序',
  };
  return labels[path.split('.')[0]] ?? '应用设置';
}
