import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { defaultSettings } from '../shared/demo';
import { acceleratorKey } from '../shared/home-actions';
import { selectSettings } from '../shared/scoped-settings';
import { settingsEqual } from '../shared/settings-draft';
import type { HomeActionShortcut, Settings } from '../shared/types';
import {
  createSettingsBackup,
  MAX_SETTINGS_BACKUP_BYTES,
  parseSettingsBackup,
  readSettingsBackupFile,
} from './settings-backup';
import { Store } from './store';

const SLOTS = [
  'settings-1.json',
  'settings-2.json',
  'settings-3.json',
  'settings-4.json',
  'settings-5.json',
];

function assertAccountId(accountId: unknown): asserts accountId is string {
  if (
    typeof accountId !== 'string' ||
    !/^[a-z0-9_-]{1,200}$/i.test(accountId) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|__proto__|constructor|prototype)$/i.test(accountId)
  )
    throw new Error('设置备份账号标识无效');
}

export function settingsBackupAccount(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, 'accountId')) return undefined;
  const { accountId } = raw as { accountId: unknown };
  assertAccountId(accountId);
  return accountId;
}

export function mergeAccountSettings(
  local: Settings,
  backup: Settings,
  accountId: string,
  restoreGlobals: boolean,
): Settings {
  const ownedScope = (key: string) => {
    try {
      const parts: unknown = JSON.parse(key);
      return (
        Array.isArray(parts) &&
        parts.length === 2 &&
        parts[0] === accountId &&
        typeof parts[1] === 'string'
      );
    } catch {
      return false;
    }
  };
  const scoped = <T>(current: Record<string, T> = {}, saved: Record<string, T> = {}) =>
    Object.fromEntries([
      ...Object.entries(current).filter(([key]) => !ownedScope(key)),
      ...Object.entries(saved).filter(([key]) => ownedScope(key)),
    ]);
  const imported = selectSettings(backup, accountId);
  const globals = restoreGlobals ? imported : local;
  const homeActionShortcuts = scoped(local.homeActionShortcuts, imported.homeActionShortcuts);
  const tray = acceleratorKey(globals.trayShortcut, true);
  if (tray && !restoreGlobals) {
    const keepAction = (entry: HomeActionShortcut) =>
      acceleratorKey(entry.shortcut, true) === tray ? { ...entry, shortcut: '' } : entry;
    for (const [key, value] of Object.entries(homeActionShortcuts)) {
      if (ownedScope(key))
        homeActionShortcuts[key] = Array.isArray(value) ? value.map(keepAction) : keepAction(value);
    }
  }
  return {
    ...globals,
    defaultHomeId: imported.defaultHomeId,
    favoriteIds: imported.favoriteIds,
    electricityPrice: imported.electricityPrice,
    electricityTariff: imported.electricityTariff,
    scopedPreferences: {
      accounts: {
        ...local.scopedPreferences?.accounts,
        [accountId]: imported.scopedPreferences!.accounts[accountId],
      },
      homes: scoped(local.scopedPreferences?.homes, imported.scopedPreferences?.homes),
    },
    roomOrders: scoped(local.roomOrders, imported.roomOrders),
    statusOrders: scoped(local.statusOrders, imported.statusOrders),
    traySceneIds: scoped(local.traySceneIds, imported.traySceneIds),
    trayCameraIds: scoped(local.trayCameraIds, imported.trayCameraIds),
    sceneOrders: scoped(local.sceneOrders, imported.sceneOrders),
    trayShortcutOrders: scoped(local.trayShortcutOrders, imported.trayShortcutOrders),
    deviceOrders: scoped(local.deviceOrders, imported.deviceOrders),
    energyOrders: scoped(local.energyOrders, imported.energyOrders),
    energyBudgets: scoped(local.energyBudgets, imported.energyBudgets),
    controlOrders: scoped(local.controlOrders, imported.controlOrders),
    environmentSources: scoped(local.environmentSources, imported.environmentSources),
    traySpeakerTargets: scoped(local.traySpeakerTargets, imported.traySpeakerTargets),
    homeActionShortcuts,
    dailyTasks: [
      ...(local.dailyTasks ?? []).filter((task) => task.accountId !== accountId),
      ...(imported.dailyTasks ?? []).filter((task) => task.accountId === accountId),
    ],
    windowsRules: [
      ...(local.windowsRules ?? []).filter((rule) => rule.accountId !== accountId),
      ...(imported.windowsRules ?? []).filter((rule) => rule.accountId === accountId),
    ],
  };
}

async function fileInfo(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export class AutomaticSettingsBackups {
  constructor(private directory: string) {}

  private async readSlots(accountId: string) {
    assertAccountId(accountId);
    const directory = path.join(this.directory, accountId);
    for (const folder of [this.directory, directory]) {
      const info = await fileInfo(folder);
      if (info && !info.isDirectory()) throw new Error('设置备份目录无效');
    }
    const slots = await Promise.all(
      SLOTS.map(async (name) => {
        const file = path.join(directory, name);
        const info = await fileInfo(file);
        if (!info) return { name, exists: false };
        if (!info.isFile() || info.size > MAX_SETTINGS_BACKUP_BYTES) return { name, exists: true };
        try {
          const raw = await readSettingsBackupFile(file);
          const { revision } = raw as { revision?: unknown };
          if (
            settingsBackupAccount(raw) === accountId &&
            typeof revision === 'number' &&
            Number.isSafeInteger(revision) &&
            revision > 0 &&
            revision < Number.MAX_SAFE_INTEGER
          )
            return {
              name,
              exists: true,
              backup: { revision, settings: parseSettingsBackup(raw) },
            };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code) throw error;
        }
        return { name, exists: true };
      }),
    );
    const saved = slots
      .flatMap(({ name, backup }) => (backup ? [{ name, ...backup }] : []))
      .sort((a, b) => b.revision - a.revision);
    return { directory, slots, saved };
  }

  async load(accountId: string): Promise<Settings | undefined> {
    const { slots, saved } = await this.readSlots(accountId);
    if (!saved.length && slots.some((slot) => slot.exists)) throw new Error('设置备份已损坏');
    return saved[0]?.settings;
  }

  async save(accountId: string, settings: Settings): Promise<void> {
    const { directory, slots, saved } = await this.readSlots(accountId);
    const document = createSettingsBackup(
      mergeAccountSettings(defaultSettings, settings, accountId, true),
    );
    if (saved[0] && settingsEqual(saved[0].settings, document.settings)) return;
    const name = slots.find((slot) => !slot.backup)?.name ?? saved.at(-1)!.name;
    const bytes = JSON.stringify(
      {
        ...document,
        accountId,
        revision: (saved[0]?.revision ?? 0) + 1,
      },
      null,
      2,
    );
    if (Buffer.byteLength(bytes) > MAX_SETTINGS_BACKUP_BYTES) throw new Error('设置备份文件过大');
    await new Store(directory).atomic(name, bytes);
  }
}
