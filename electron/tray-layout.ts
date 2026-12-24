import { UserVisibleError } from '../shared/errors';
// SPDX-License-Identifier: GPL-3.0-or-later
/* 坐标使用 Electron 逻辑像素，允许负值。 */
export interface DesktopRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface DesktopPoint {
  x: number;
  y: number;
}
export interface TrayDisplay {
  bounds: DesktopRectangle;
  workArea: DesktopRectangle;
}
interface TrayLayoutOptions {
  displays: TrayDisplay[];
  trayBounds?: DesktopRectangle;
  cursor?: DesktopPoint;
  width?: number;
  height?: number;
  margin?: number;
}
type Edge = 'bottom' | 'top' | 'left' | 'right';
const EDGES: Edge[] = ['bottom', 'top', 'left', 'right'];
export const TRAY_PANEL_HEIGHT = 710;
function finite(value: number): boolean {
  return Number.isFinite(value);
}
function valid(rect: DesktopRectangle | undefined): rect is DesktopRectangle {
  return (
    !!rect &&
    [rect.x, rect.y, rect.width, rect.height].every(finite) &&
    rect.width > 0 &&
    rect.height > 0
  );
}
function pointValid(point: DesktopPoint | undefined): point is DesktopPoint {
  return !!point && finite(point.x) && finite(point.y);
}
function center(rect: DesktopRectangle): DesktopPoint {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}
function distanceSquared(point: DesktopPoint, rect: DesktopRectangle): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - rect.x - rect.width);
  const dy = Math.max(rect.y - point.y, 0, point.y - rect.y - rect.height);
  return dx * dx + dy * dy;
}
function workArea(display: TrayDisplay): DesktopRectangle {
  if (!valid(display.workArea)) return { ...display.bounds };
  const x = Math.max(display.bounds.x, display.workArea.x),
    y = Math.max(display.bounds.y, display.workArea.y);
  const right = Math.min(
    display.bounds.x + display.bounds.width,
    display.workArea.x + display.workArea.width,
  );
  const bottom = Math.min(
    display.bounds.y + display.bounds.height,
    display.workArea.y + display.workArea.height,
  );
  return right > x && bottom > y
    ? { x, y, width: right - x, height: bottom - y }
    : { ...display.bounds };
}
function taskbarEdge(
  bounds: DesktopRectangle,
  work: DesktopRectangle,
  anchor?: DesktopPoint,
): Edge {
  const gaps: Record<Edge, number> = {
    left: work.x - bounds.x,
    top: work.y - bounds.y,
    right: bounds.x + bounds.width - work.x - work.width,
    bottom: bounds.y + bounds.height - work.y - work.height,
  };

  if (anchor) {
    const inStrip: Record<Edge, boolean> = {
      left: anchor.x < work.x,
      right: anchor.x >= work.x + work.width,
      top: anchor.y < work.y,
      bottom: anchor.y >= work.y + work.height,
    };
    const candidates = EDGES.filter((edge) => gaps[edge] > 0 && inStrip[edge]);
    if (candidates.length) return candidates.sort((a, b) => gaps[b] - gaps[a])[0];
  }
  const reserved = EDGES.filter((edge) => gaps[edge] > 0);
  if (reserved.length) return reserved.sort((a, b) => gaps[b] - gaps[a])[0];

  if (anchor) {
    const distances: Record<Edge, number> = {
      left: Math.abs(anchor.x - bounds.x),
      right: Math.abs(bounds.x + bounds.width - anchor.x),
      top: Math.abs(anchor.y - bounds.y),
      bottom: Math.abs(bounds.y + bounds.height - anchor.y),
    };
    const edge = [...EDGES].sort((a, b) => distances[a] - distances[b])[0];
    if (distances[edge] <= 64) return edge;
  }
  return 'bottom';
}

export function trayLayout(options: TrayLayoutOptions): DesktopRectangle {
  const displays = options.displays.filter((display) => valid(display.bounds));
  if (!displays.length) throw new UserVisibleError('没有可用的显示器工作区');
  const actual = valid(options.trayBounds) ? center(options.trayBounds) : undefined;
  const location =
    actual ?? (pointValid(options.cursor) ? options.cursor : center(displays[0].bounds));
  const display = [...displays].sort(
    (a, b) => distanceSquared(location, a.bounds) - distanceSquared(location, b.bounds),
  )[0];
  const work = workArea(display);

  const edge = taskbarEdge(
    display.bounds,
    work,
    actual && distanceSquared(actual, display.bounds) === 0 ? actual : undefined,
  );
  const requestedMargin = finite(options.margin ?? 16) ? Math.max(0, options.margin ?? 16) : 16;
  const marginX = Math.min(requestedMargin, Math.max(0, Math.floor((work.width - 1) / 2)));
  const marginY = Math.min(requestedMargin, Math.max(0, Math.floor((work.height - 1) / 2)));
  const availableWidth = Math.max(1, Math.floor(work.width - 2 * marginX));
  const availableHeight = Math.max(1, Math.floor(work.height - 2 * marginY));
  const desiredWidth =
    finite(options.width ?? 860) && (options.width ?? 860) > 0 ? (options.width ?? 860) : 860;
  const desiredHeight =
    finite(options.height ?? TRAY_PANEL_HEIGHT) && (options.height ?? TRAY_PANEL_HEIGHT) > 0
      ? (options.height ?? TRAY_PANEL_HEIGHT)
      : TRAY_PANEL_HEIGHT;
  const width = Math.min(Math.max(1, Math.floor(desiredWidth)), availableWidth);
  const height = Math.min(Math.max(1, Math.floor(desiredHeight)), availableHeight);
  const x = edge === 'left' ? work.x + marginX : work.x + work.width - marginX - width;
  const y = edge === 'top' ? work.y + marginY : work.y + work.height - marginY - height;
  return { x: Math.round(x), y: Math.round(y), width, height };
}

export function desktopWindowBounds(saved: unknown, work: DesktopRectangle): DesktopRectangle {
  const candidate = saved && typeof saved === 'object' ? (saved as DesktopRectangle) : undefined;
  const rect = valid(candidate) ? candidate : undefined;
  const width = Math.min(work.width, Math.max(1024, Math.round(rect?.width ?? 1480)));
  const height = Math.min(work.height, Math.max(720, Math.round(rect?.height ?? 1020)));
  const overlap =
    !!rect &&
    rect.x + rect.width > work.x &&
    rect.x < work.x + work.width &&
    rect.y + rect.height > work.y &&
    rect.y < work.y + work.height;
  return {
    width,
    height,
    x: overlap
      ? Math.round(Math.min(work.x + work.width - width, Math.max(work.x, rect.x)))
      : Math.round(work.x + (work.width - width) / 2),
    y: overlap
      ? Math.round(Math.min(work.y + work.height - height, Math.max(work.y, rect.y)))
      : Math.round(work.y + (work.height - height) / 2),
  };
}
