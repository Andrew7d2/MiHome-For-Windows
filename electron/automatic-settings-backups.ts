import { UserVisibleError } from '../shared/errors';
import { lstat, mkdir, readdir, unlink } from 'node:fs/promises';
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
  writeSettingsBackupFile,
} from './settings-backup';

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
    throw new UserVisibleError('设置备份账号标识无效');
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
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    private directory: string,
    private legacyDirectory?: string,
    private now: () => number = Date.now,
  ) {}

  private async readSlots(accountId: string) {
    assertAccountId(accountId);
    const directory = path.join(this.legacyDirectory!, accountId);
    for (const folder of [this.legacyDirectory!, directory]) {
      const info = await fileInfo(folder);
      if (info && !info.isDirectory()) throw new UserVisibleError('设置备份目录无效');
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
    assertAccountId(accountId);
    await this.tail.catch(() => {});
    const current = (await this.entries()).find((entry) => entry.accountId === accountId);
    if (current) return current.settings;
    if (!this.legacyDirectory) return undefined;
    const { slots, saved } = await this.readSlots(accountId);
    if (!saved.length && slots.some((slot) => slot.exists))
      throw new UserVisibleError('设置备份已损坏');
    return saved[0]?.settings;
  }

  private timestamp(at: number) {
    const date = new Date(at);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}：${pad(date.getMinutes())}`;
  }

  private async entries() {
    const info = await fileInfo(this.directory);
    if (!info) return [];
    if (!info.isDirectory()) throw new UserVisibleError('设置备份目录无效');
    const saved = [];
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        !/^备份-\d{4}-\d{2}-\d{2}-\d{2}：\d{2}(?:-\d+)?\.json$/.test(entry.name)
      )
        continue;
      try {
        const file = path.join(this.directory, entry.name);
        const identity = await fileInfo(file);
        if (!identity?.isFile()) continue;
        const raw = await readSettingsBackupFile(file);
        const { automatic, revision, savedAt, stamp } = raw as Record<string, unknown>;
        if (
          automatic !== true ||
          typeof revision !== 'number' ||
          !Number.isSafeInteger(revision) ||
          revision < 1 ||
          typeof savedAt !== 'number' ||
          !Number.isSafeInteger(savedAt) ||
          typeof stamp !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}-\d{2}：\d{2}$/.test(stamp) ||
          !entry.name.startsWith(`备份-${stamp}`)
        )
          continue;
        saved.push({
          name: entry.name,
          identity,
          revision,
          stamp,
          accountId: settingsBackupAccount(raw),
          settings: parseSettingsBackup(raw),
        });
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code &&
          (error as NodeJS.ErrnoException).code !== 'ENOENT'
        )
          throw error;
        // A damaged or foreign file is not a recognized automatic backup.
      }
    }
    return saved.sort((a, b) => b.revision - a.revision);
  }

  private async prune(
    saved: Awaited<ReturnType<AutomaticSettingsBackups['entries']>>,
    stamp: string,
  ) {
    const remaining = saved.slice(9);
    const historical = remaining.find((entry) => entry.stamp.slice(0, 10) < stamp.slice(0, 10));
    for (const entry of remaining) {
      if (entry === historical) continue;
      const file = path.join(this.directory, entry.name);
      const current = await fileInfo(file);
      if (
        current?.isFile() &&
        current.ino === entry.identity.ino &&
        current.dev === entry.identity.dev &&
        current.mtimeMs === entry.identity.mtimeMs &&
        current.size === entry.identity.size
      )
        await unlink(file);
    }
  }

  save(accountId: string | undefined, settings: Settings): Promise<void> {
    const task = this.tail
      .catch(() => {})
      .then(async () => {
        if (accountId !== undefined) assertAccountId(accountId);
        const saved = await this.entries();
        const document = createSettingsBackup(
          accountId ? mergeAccountSettings(defaultSettings, settings, accountId, true) : settings,
        );
        const latest = saved[0];
        const at = this.now(),
          stamp = this.timestamp(at);
        if (
          latest &&
          latest.accountId === accountId &&
          settingsEqual(latest.settings, document.settings)
        )
          return this.prune(saved, stamp);
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const revision = (saved[0]?.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision)) throw new UserVisibleError('备份编号无效');
        let name = `备份-${stamp}.json`;
        for (let index = 2; ; index++) {
          try {
            await writeSettingsBackupFile(
              path.join(this.directory, name),
              {
                ...document,
                ...(accountId ? { accountId } : {}),
                automatic: true,
                revision,
                savedAt: at,
                stamp,
              },
              true,
            );
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || index > 10000) throw error;
            name = `备份-${stamp}-${index}.json`;
          }
        }
        await this.prune(await this.entries(), stamp);
      });
    this.tail = task;
    return task;
  }
}
