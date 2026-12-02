import { reorderSubset } from './dashboard';

/* 设备排序按家庭隔离。 */
export const trayFavoritesOrderId = (homeId: string): string =>
  JSON.stringify(['tray-favorites', homeId]);

/* 排序时保留暂时隐藏的设备。 */
export function trayFavoritesOrder(previous: string[], visible: string[]): string[] {
  return reorderSubset(Array.from(new Set([...previous, ...visible])), visible);
}

/* 优先独立排序，兼容旧混合顺序。 */
export function trayFavoriteDeviceOrder(legacy?: string[], combined?: string[]): string[] {
  return [
    ...new Set(
      legacy ??
        (combined ?? [])
          .filter((key) => key.startsWith('device:') && key.length > 7)
          .map((key) => key.slice(7)),
    ),
  ];
}
