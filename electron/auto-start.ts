import { stat } from 'node:fs/promises';
import path from 'node:path';
import { defaultSettings } from '../shared/demo';
import type { Settings } from '../shared/types';
import { APP_NAME } from '../shared/version';

export interface StartupContext {
  platform: NodeJS.Platform;
  executable: string;
  testDataDirectory?: string;
}

export interface StartupItem {
  name: string;
  path: string;
  args: string[];
  scope: 'user' | 'machine';
  enabled: boolean;
}

export interface StartupSystem {
  getLoginItemSettings(options: { path: string; args: string[] }): {
    launchItems: readonly StartupItem[];
  };
  setLoginItemSettings(settings: {
    name: string;
    path: string;
    args: string[];
    openAtLogin: boolean;
  }): void;
}

function allowed(context: StartupContext): boolean {
  return context.platform === 'win32' && !context.testDataDirectory;
}

function sameExecutable(left: string, right: string): boolean {
  return (
    path.win32.isAbsolute(left) &&
    path.win32.isAbsolute(right) &&
    path.win32.normalize(left).toLowerCase() === path.win32.normalize(right).toLowerCase()
  );
}

function ownStartupItem(system: StartupSystem, executable: string): StartupItem | undefined {
  const { launchItems } = system.getLoginItemSettings({ path: executable, args: [] });
  return launchItems.find(
    (item) =>
      item.scope === 'user' &&
      item.name.toLowerCase() === APP_NAME.toLowerCase() &&
      sameExecutable(item.path, executable) &&
      (item.args.length === 0 ||
        (item.args[0] === '--start-minimized' &&
          (item.args.length === 1 ||
            (item.args.length === 2 && item.args[1] === '--windows-login')))),
  );
}

export async function hasSavedSettings(directory: string): Promise<boolean> {
  try {
    await stat(path.join(directory, 'settings.json'));
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

/* 仅新建配置继承系统启动项。 */
export async function initializeAutoStartPreference(
  system: StartupSystem,
  context: StartupContext,
  settingsExist: boolean,
  save: (settings: Settings) => Promise<void>,
): Promise<boolean> {
  if (settingsExist || !allowed(context)) return false;
  const item = ownStartupItem(system, context.executable);
  await save({ ...defaultSettings, autoStart: item?.enabled === true });
  return true;
}

/* 仅禁用当前安装的启动项。 */
export function applyAutoStartPreference(
  system: StartupSystem,
  context: StartupContext,
  autoStart: boolean,
  tagWindowsLogin = false,
): void {
  if (!allowed(context)) return;
  const item = ownStartupItem(system, context.executable);
  if (
    item
      ? item.enabled === autoStart &&
        (!autoStart || !tagWindowsLogin || item.args.includes('--windows-login'))
      : !autoStart
  )
    return;
  system.setLoginItemSettings({
    name: APP_NAME,
    path: context.executable,
    args:
      autoStart && tagWindowsLogin
        ? ['--start-minimized', '--windows-login']
        : item
          ? [...item.args]
          : ['--start-minimized'],
    openAtLogin: autoStart,
  });
}
