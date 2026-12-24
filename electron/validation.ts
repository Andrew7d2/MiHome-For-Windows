import { UserVisibleError } from '../shared/errors';
import { validateWeatherLocation } from '../shared/weather';
import type { PropertyView, Settings } from '../shared/types';
import { defaultSettings } from '../shared/demo';
import { validateElectricityTariff } from '../shared/tariff';
import { acceleratorKey, validateHomeActionShortcuts } from '../shared/home-actions';
import { normalizePageOrder } from '../shared/page-order';
import { validateDailyTasks } from '../shared/daily-tasks';
import { validateWindowsRules } from '../shared/automation';
import { validateTraySpeakerTargets } from '../shared/tray-speaker';
export function validateProperty(p: PropertyView, value: unknown): void {
  if (!p.access.includes('write')) throw new UserVisibleError('此属性只读');
  if (p.format === 'bool') {
    if (typeof value !== 'boolean') throw new UserVisibleError('开关值无效');
    return;
  }
  if (p.format === 'string') {
    if (typeof value !== 'string' || value.length > 1024) throw new UserVisibleError('文本值无效');
    return;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new UserVisibleError('数值无效');
  if (/^(u?int)/.test(p.format) && !Number.isInteger(value))
    throw new UserVisibleError('请输入整数');
  if (p.values && !p.values.some((v) => v.value === value)) throw new UserVisibleError('选项无效');
  if (p.range) {
    const [min, max, step] = p.range;
    if (value < min || value > max) throw new UserVisibleError('数值超出设备范围');
    if (step && Math.abs((value - min) / step - Math.round((value - min) / step)) > 1e-5)
      throw new UserVisibleError('数值不符合设备步长');
  }
}
export function validateSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new UserVisibleError('设置格式无效');
  const r = raw as Record<string, unknown>;
  const s = { ...defaultSettings };
  s.dailyTasks = validateDailyTasks(r.dailyTasks);
  s.windowsRules = validateWindowsRules(r.windowsRules);
  if (r.energyBudgets !== undefined) {
    const budgets = r.energyBudgets;
    if (
      !budgets ||
      typeof budgets !== 'object' ||
      Array.isArray(budgets) ||
      Object.keys(budgets).length > 500
    )
      throw new UserVisibleError('用电预算设置无效');
    s.energyBudgets = Object.fromEntries(
      Object.entries(budgets).map(([scope, value]) => {
        let key: unknown;
        try {
          key = JSON.parse(scope);
        } catch {}
        const { amount, threshold } = value ?? {};
        if (
          !Array.isArray(key) ||
          key.length !== 2 ||
          !key.every((id) => typeof id === 'string' && id.length <= 200 && id) ||
          typeof amount !== 'number' ||
          !Number.isFinite(amount) ||
          amount < 1 ||
          amount > 1_000_000 ||
          typeof threshold !== 'number' ||
          !Number.isInteger(threshold) ||
          threshold < 1 ||
          threshold > 100
        )
          throw new UserVisibleError('用电预算设置无效');
        return [scope, { amount, threshold }];
      }),
    );
  }
  if (r.dailyTasksEnabled !== undefined) {
    if (typeof r.dailyTasksEnabled !== 'boolean') throw new UserVisibleError('每日任务总开关无效');
    s.dailyTasksEnabled = r.dailyTasksEnabled;
  }
  s.traySpeakerTargets =
    r.traySpeakerTargets === undefined ? {} : validateTraySpeakerTargets(r.traySpeakerTargets);
  if (r.pageOrder !== undefined) {
    if (!Array.isArray(r.pageOrder) || r.pageOrder.length > 2000)
      throw new UserVisibleError('页面排序设置无效');
    s.pageOrder = normalizePageOrder(r.pageOrder);
  }
  if (r.hiddenPages !== undefined) {
    const hiddenPages = Array.isArray(r.hiddenPages)
      ? r.hiddenPages.filter((id) => id !== 'dashboard')
      : r.hiddenPages;
    const allowed = [
      'home',
      'rooms',
      'devices',
      'vacuum',
      'scenes',
      'security',
      'environment',
      'energy',
      'consumables',
    ];
    if (
      !Array.isArray(hiddenPages) ||
      hiddenPages.length > allowed.length ||
      hiddenPages.some((id) => typeof id !== 'string' || !allowed.includes(id))
    )
      throw new UserVisibleError('页面显示设置无效');
    s.hiddenPages = [...new Set(hiddenPages as string[])];
  }
  if (r.maintenanceAlerts !== undefined) {
    const value = r.maintenanceAlerts as Record<string, unknown>;
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      typeof value.enabled !== 'boolean' ||
      ![value.battery, value.consumable].every(
        (n) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 100,
      )
    )
      throw new UserVisibleError('耗材提醒阈值须为 1–100%');
    s.maintenanceAlerts = {
      enabled: value.enabled,
      battery: value.battery as number,
      consumable: value.consumable as number,
    };
  }
  if (r.scopedPreferences !== undefined) {
    const rawScopes = r.scopedPreferences as Record<string, unknown>;
    const entries = (value: unknown) => {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).length > 500
      )
        throw new UserVisibleError('家庭偏好设置无效');
      return Object.entries(value).map(([key, value]) => {
        if (
          !key ||
          key.length > 500 ||
          ['__proto__', 'constructor', 'prototype'].includes(key) ||
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value)
        )
          throw new UserVisibleError('家庭偏好设置无效');
        return [key, value as Record<string, unknown>] as const;
      });
    };
    const home = (value: Record<string, unknown>) => {
      const validated = validateSettings({
        electricityPrice: value.electricityPrice,
        electricityTariff: value.electricityTariff,
        favoriteIds: value.favoriteIds,
      });
      return {
        electricityPrice: validated.electricityPrice,
        electricityTariff: validated.electricityTariff,
        favoriteIds: validated.favoriteIds,
      };
    };
    if (!rawScopes || typeof rawScopes !== 'object' || Array.isArray(rawScopes))
      throw new UserVisibleError('家庭偏好设置无效');
    s.scopedPreferences = {
      accounts: Object.fromEntries(
        entries(rawScopes.accounts).map(([key, value]) => [
          key,
          {
            defaultHomeId: validateSettings({ defaultHomeId: value.defaultHomeId }).defaultHomeId,
            ...(value.initial ? { initial: home(value.initial as Record<string, unknown>) } : {}),
          },
        ]),
      ),
      homes: Object.fromEntries(entries(rawScopes.homes).map(([key, value]) => [key, home(value)])),
    };
  }
  if (r.weatherLocation !== undefined)
    s.weatherLocation = validateWeatherLocation(r.weatherLocation);
  if (r.electricityTariff !== undefined)
    s.electricityTariff = validateElectricityTariff(r.electricityTariff);
  if (r.trayColumns !== undefined) {
    if (r.trayColumns !== 1 && r.trayColumns !== 2)
      throw new UserVisibleError('托盘列数只能选择单列或双列');
    s.trayColumns = r.trayColumns;
  }
  if (r.region !== undefined) {
    if (r.region !== 'cn') throw new UserVisibleError('当前仅支持中国大陆服务区');
    s.region = 'cn';
  }
  for (const [key, min, max] of [
    ['refreshSeconds', 30, 3600],
    ['electricityPrice', 0, 100],
    ['zoom', 0.5, 2],
  ] as const) {
    if (r[key] !== undefined) {
      const v = r[key];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
        throw new UserVisibleError('设置数值超出范围');
      s[key] = v;
    }
  }
  if (r.theme !== undefined) {
    if (typeof r.theme !== 'string' || !['system', 'light', 'dark'].includes(r.theme))
      throw new UserVisibleError('主题设置无效');
    s.theme = r.theme as Settings['theme'];
  }
  for (const key of [
    'autoStart',
    'checkUpdatesOnStart',
    'windowsAutomationEnabled',
    'silentStart',
    'closeToTray',
    'systemNotifications',
    'returnHomeAfterCamera',
  ] as const)
    if (r[key] !== undefined) {
      if (typeof r[key] !== 'boolean') throw new UserVisibleError('设置开关无效');
      s[key] = r[key];
    }
  for (const key of ['defaultHomeId', 'weatherCity', 'trayShortcut'] as const)
    if (r[key] !== undefined) {
      if (typeof r[key] !== 'string' || r[key].length > 200)
        throw new UserVisibleError('设置文本无效');
      s[key] = r[key];
    }
  if (r.favoriteIds !== undefined) {
    if (
      !Array.isArray(r.favoriteIds) ||
      r.favoriteIds.length > 200 ||
      r.favoriteIds.some((x) => typeof x !== 'string' || x.length > 200)
    )
      throw new UserVisibleError('常用设备列表无效');
    s.favoriteIds = [...new Set(r.favoriteIds as string[])];
  }
  for (const key of [
    'deviceOrders',
    'energyOrders',
    'controlOrders',
    'roomOrders',
    'statusOrders',
    'traySceneIds',
    'trayCameraIds',
    'trayShortcutOrders',
    'sceneOrders',
  ] as const) {
    if (r[key] === undefined) continue;
    const orders = r[key];
    if (!orders || typeof orders !== 'object' || Array.isArray(orders))
      throw new UserVisibleError('排序设置无效');
    const entries = Object.entries(orders);
    if (entries.length > 500) throw new UserVisibleError('排序设置过多');
    s[key] = Object.fromEntries(
      entries.map(([scope, ids]) => {
        if (
          !scope ||
          scope.length > 500 ||
          ['__proto__', 'constructor', 'prototype'].includes(scope) ||
          !Array.isArray(ids) ||
          ids.length > 2000 ||
          ids.some(
            (id) =>
              typeof id !== 'string' ||
              !id ||
              id.length > (key === 'trayShortcutOrders' ? 210 : 200),
          ) ||
          (key === 'trayShortcutOrders' &&
            ids.some((id) => !/^(device|scene):[^\x00-\x1f\x7f]{1,200}$/.test(String(id))))
        )
          throw new UserVisibleError('排序设置无效');
        return [scope, [...new Set(ids as string[])]];
      }),
    );
  }
  if (r.environmentSources !== undefined) {
    const value = r.environmentSources;
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length > 500
    )
      throw new UserVisibleError('环境来源设置无效');
    s.environmentSources = Object.fromEntries(
      Object.entries(value).map(([scope, sources]) => {
        if (
          !scope ||
          scope.length > 500 ||
          ['__proto__', 'constructor', 'prototype'].includes(scope) ||
          !sources ||
          typeof sources !== 'object' ||
          Array.isArray(sources)
        )
          throw new UserVisibleError('环境来源设置无效');
        const values = sources as Record<string, unknown>;
        for (const key of ['temperature', 'humidity'])
          if (typeof values[key] !== 'string' || values[key].length > 500)
            throw new UserVisibleError('环境来源设置无效');
        return [
          scope,
          { temperature: values.temperature as string, humidity: values.humidity as string },
        ];
      }),
    );
  }
  acceleratorKey(s.trayShortcut, true);
  if (r.homeActionShortcuts !== undefined)
    s.homeActionShortcuts = validateHomeActionShortcuts(r.homeActionShortcuts, s.trayShortcut);
  return s;
}

/* 启动逐项恢复，保存与导入严格校验。 */
export function recoverSettings(raw: unknown): { settings: Settings; warnings: string[] } {
  const settings = validateSettings({});
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { settings, warnings: ['保存的设置格式无效，已使用默认设置。'] };
  const input = raw as Record<string, unknown>;
  const labels: Record<string, string> = {
    zoom: '界面缩放',
    refreshSeconds: '自动刷新间隔',
    electricityPrice: '单一电价',
    electricityTariff: '电费计费',
    trayShortcut: '托盘快捷键',
    favoriteIds: '常用设备',
    theme: '主题',
    systemNotifications: '系统通知',
    returnHomeAfterCamera: '查看摄像头后切回原家庭',
    weatherLocation: '天气城市',
    trayColumns: '托盘列数',
    homeActionShortcuts: '整屋快捷动作',
    pageOrder: '页面排序',
    dailyTasks: '每日定时任务',
    dailyTasksEnabled: '每日任务总开关',
    traySpeakerTargets: '托盘控制音箱',
  };
  for (const key of Object.keys(settings)) {
    if (input[key] === undefined) continue;
    try {
      const recovered = validateSettings({ [key]: input[key] });
      Object.assign(settings, { [key]: recovered[key as keyof Settings] });
    } catch {
      warnings.push(`${labels[key] ?? key}设置无效，已重置这一项，其余设置已保留。`);
    }
  }

  for (const key of [
    'electricityTariff',
    'scopedPreferences',
    'maintenanceAlerts',
    'theme',
    'hiddenPages',
    'pageOrder',
    'systemNotifications',
    'homeActionShortcuts',
    'weatherLocation',
  ]) {
    if (Object.hasOwn(settings, key) || input[key] === undefined) continue;
    try {
      const recovered = validateSettings({
        [key]: input[key],
        ...(key === 'homeActionShortcuts' ? { trayShortcut: settings.trayShortcut } : {}),
      });
      if (Object.hasOwn(recovered, key))
        Object.assign(settings, { [key]: recovered[key as keyof Settings] });
    } catch {
      warnings.push(`${labels[key]}设置无效，已重置这一项，其余设置已保留。`);
    }
  }
  return { settings, warnings };
}
