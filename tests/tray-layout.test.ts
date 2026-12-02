import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { TRAY_PANEL_HEIGHT, trayLayout, type TrayDisplay } from '../electron/tray-layout';

const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
const display = (workArea = { x: 0, y: 0, width: 1920, height: 1040 }): TrayDisplay => ({
  bounds,
  workArea,
});

test('taller quick panel stays anchored and fits shorter work areas', () => {
  const normal = trayLayout({ displays: [display()] });
  assert.equal(normal.height, TRAY_PANEL_HEIGHT);
  assert.equal(normal.height, 710);
  assert.equal(normal.y + normal.height, 1024);
  const compact = trayLayout({
    displays: [
      {
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        workArea: { x: 0, y: 0, width: 1280, height: 680 },
      },
    ],
  });
  assert.equal(compact.height, 648);
  assert.equal(compact.y, 16);
  assert.equal(compact.y + compact.height, 664);
});

test('bottom and top taskbars pin to corresponding right corner', () => {
  assert.deepEqual(trayLayout({ displays: [display()], width: 500, height: 600 }), {
    x: 1404,
    y: 424,
    width: 500,
    height: 600,
  });
  assert.deepEqual(
    trayLayout({
      displays: [display({ x: 0, y: 40, width: 1920, height: 1040 })],
      width: 500,
      height: 600,
    }),
    { x: 1404, y: 56, width: 500, height: 600 },
  );
});

test('left and right taskbars pin to corresponding bottom corner', () => {
  assert.deepEqual(
    trayLayout({
      displays: [display({ x: 60, y: 0, width: 1860, height: 1080 })],
      width: 500,
      height: 600,
    }),
    { x: 76, y: 464, width: 500, height: 600 },
  );
  assert.deepEqual(
    trayLayout({
      displays: [display({ x: 0, y: 0, width: 1860, height: 1080 })],
      width: 500,
      height: 600,
    }),
    { x: 1344, y: 464, width: 500, height: 600 },
  );
});

test('actual tray monitor wins over cursor and supports negative coordinates', () => {
  const other = {
    bounds: { x: -1280, y: -200, width: 1280, height: 1024 },
    workArea: { x: -1280, y: -200, width: 1280, height: 984 },
  };
  const result = trayLayout({
    displays: [display(), other],
    trayBounds: { x: -100, y: 794, width: 24, height: 24 },
    cursor: { x: 1500, y: 800 },
    width: 500,
    height: 600,
  });
  assert.deepEqual(result, { x: -516, y: 168, width: 500, height: 600 });
});

test('unavailable icon bounds use cursor only to choose monitor, not horizontal placement', () => {
  const a = trayLayout({
    displays: [display()],
    trayBounds: { x: 0, y: 0, width: 0, height: 0 },
    cursor: { x: 100, y: 500 },
  });
  const b = trayLayout({ displays: [display()], cursor: { x: 1000, y: 300 } });
  assert.deepEqual(a, b);
});

test('content resizing keeps the same anchored corner and clamps within work area', () => {
  const a = trayLayout({ displays: [display()], height: 200 });
  const b = trayLayout({ displays: [display()], width: 10_000, height: 10_000 });
  assert.equal(a.y + a.height, 1024);
  assert.equal(b.y + b.height, 1024);
  assert.deepEqual(b, { x: 16, y: 16, width: 1888, height: 1008 });
});

test('mixed logical-scale monitor coordinates are used without rescaling', () => {
  const second = {
    bounds: { x: 1920, y: 0, width: 1536, height: 864 },
    workArea: { x: 1920, y: 0, width: 1536, height: 824 },
  };
  const result = trayLayout({
    displays: [display(), second],
    trayBounds: { x: 3400, y: 834, width: 20, height: 20 },
    width: 500,
    height: 600,
  });
  assert.deepEqual(result, { x: 2940, y: 208, width: 500, height: 600 });
});

test('actual anchor distinguishes taskbar from an unrelated larger toolbar', () => {
  const result = trayLayout({
    displays: [display({ x: 0, y: 80, width: 1920, height: 960 })],
    trayBounds: { x: 1810, y: 1050, width: 24, height: 24 },
    width: 500,
    height: 600,
  });
  assert.deepEqual(result, { x: 1404, y: 424, width: 500, height: 600 });
});

test('auto-hidden top taskbar uses available actual icon edge', () => {
  const result = trayLayout({
    displays: [display(bounds)],
    trayBounds: { x: 1810, y: 2, width: 24, height: 24 },
    width: 500,
    height: 600,
  });
  assert.deepEqual(result, { x: 1404, y: 16, width: 500, height: 600 });
});

test('disconnected anchor falls back to nearest surviving screen without guessed edge', () => {
  const result = trayLayout({
    displays: [display()],
    trayBounds: { x: -500, y: -300, width: 24, height: 24 },
    width: 500,
    height: 600,
  });
  assert.deepEqual(result, { x: 1404, y: 424, width: 500, height: 600 });
});

test('tiny work areas stay valid and missing monitors fail clearly', () => {
  const tiny = {
    bounds: { x: -20, y: 0, width: 20, height: 10 },
    workArea: { x: -20, y: 0, width: 20, height: 10 },
  };
  const result = trayLayout({ displays: [tiny] });
  assert.ok(result.width > 0 && result.height > 0);
  assert.ok(
    result.x >= -20 &&
      result.x + result.width <= 0 &&
      result.y >= 0 &&
      result.y + result.height <= 10,
  );
  assert.throws(() => trayLayout({ displays: [] }), /显示器/);
});
