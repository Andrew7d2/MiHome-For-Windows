import { reorderSubset } from './dashboard';
import { ordered } from './device-ui';
import type { Device, Scene } from './types';

export type TrayShortcut =
  { key: string; kind: 'device'; device: Device } | { key: string; kind: 'scene'; scene: Scene };

export const trayShortcutsOrderId = (homeId: string): string =>
  JSON.stringify(['tray-shortcuts', homeId]);

/* 排序时保留隐藏项位置。 */
export function trayShortcutsOrder(previous: string[], visible: string[]): string[] {
  return reorderSubset(Array.from(new Set([...previous, ...visible])), visible);
}

export function trayShortcuts(
  devices: Device[],
  scenes: Scene[],
  savedOrder: string[] = [],
  legacyFavoriteOrder: string[] = [],
): TrayShortcut[] {
  const shortcuts: TrayShortcut[] = [
    ...scenes.map((scene) => ({ key: `scene:${scene.id}`, kind: 'scene' as const, scene })),
    ...ordered(devices, legacyFavoriteOrder, (device) => device.did).map((device) => ({
      key: `device:${device.did}`,
      kind: 'device' as const,
      device,
    })),
  ];
  return ordered(shortcuts, savedOrder, (shortcut) => shortcut.key);
}
