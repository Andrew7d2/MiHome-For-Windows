import type { Device } from '../shared/types';
import type { DeviceHistoryRecord, DeviceHistoryResult } from '../shared/device-history';
import { ProtocolError, type MijiaClient, type DeviceSpec, type SpecProperty } from './protocol';

const MAX_SOURCES = 8;
const MAX_RECORDS = 1000;
const BUDGET_MS = 15000;
const bleDoorLabels: Record<string, string> = {
  '00': '门窗已打开',
  '01': '门窗已关闭',
  '02': '门窗长时间未关闭',
  '03': '传感器已重置',
};
const doorService = /^(contact-sensor|door-sensor|window-sensor|door-window-sensor|magnet-sensor)$/;
const switchService =
  /^(switch|outlet|socket|relay|light|wireless-switch|switch-sensor(?:-for-ble)?|button|remote-control)$/;
const eventLabels: Record<string, string> = {
  'single-click': '单击',
  click: '单击',
  'single-press': '单击',
  'double-click': '双击',
  'double-press': '双击',
  'triple-click': '三击',
  'long-press': '长按',
  'long-click': '长按',
  hold: '长按',
  press: '按下',
  release: '松开',
};
const doorEvents: Record<string, string> = {
  open: '门窗已打开',
  opened: '门窗已打开',
  'door-open': '门窗已打开',
  close: '门窗已关闭',
  closed: '门窗已关闭',
  'door-close': '门窗已关闭',
};
function stateLabel(property: SpecProperty, value: unknown, door: boolean): string {
  if (!door && property.format === 'bool') {
    if (value === true || value === 1) return '已开启';
    if (value === false || value === 0) return '已关闭';
  }
  const label = property.values?.find((entry) => entry.value === value)?.description.trim();
  if (!label) return '未知状态';
  if (door) {
    if (/^(open|opened|打开|已打开|开启|开)$/i.test(label)) return '门窗已打开';
    if (/^(close|closed|关闭|已关闭|闭合|已闭合|关)$/i.test(label)) return '门窗已关闭';
  } else {
    if (/^(on|enabled|开启|已开启|开|启用)$/i.test(label)) return '已开启';
    if (/^(off|disabled|关闭|已关闭|关|禁用)$/i.test(label)) return '已关闭';
  }
  return /\p{Script=Han}/u.test(label) ? label.slice(0, 80) : '未知状态';
}
function sourceDetail(description: string, service: string, fallback: string, siid: number) {
  return (
    [...new Set([service, description].filter((text) => /\p{Script=Han}/u.test(text)))]
      .join(' · ')
      .slice(0, 100) || `${fallback} ${siid}`
  );
}

export async function readDeviceHistory(
  client: MijiaClient,
  device: Device,
  spec: DeviceSpec,
  days: number,
  now = Date.now(),
  isCurrent: () => boolean = () => true,
): Promise<DeviceHistoryResult> {
  if (![1, 7, 30].includes(days) || !Number.isSafeInteger(now) || now < days * 86400_000)
    throw new ProtocolError('设备记录仅支持 1、7 或 30 天。', 'validation');
  if (spec.model !== device.model)
    throw new ProtocolError('设备型号已变化，请重新打开。', 'cancelled');
  const account = client.accountKey();
  if (!account) throw new ProtocolError('请先登录后读取云端设备记录。', 'auth');
  const check = () => {
    if (!isCurrent() || client.accountKey() !== account)
      throw new ProtocolError('账号或家庭已变化，设备记录读取已取消。', 'cancelled');
  };
  check();
  const switchDevice =
    device.kind === 'switch' || device.kind === 'plug' || /switch|remote/.test(device.model);
  const start = now - days * 86400_000;
  const tasks: (() => Promise<void>)[] = [];
  const records = new Map<string, DeviceHistoryRecord>();
  const deadline = performance.now() + BUDGET_MS;
  let partial = false,
    succeeded = 0;
  const bleDoor =
    device.model === 'isa.magnet.dw2hl' &&
    device.did.startsWith('blt.') &&
    spec.properties.some(
      (p) =>
        p.siid === 2 &&
        p.piid === 2 &&
        p.service === 'magnet-sensor' &&
        p.name === 'contact-state' &&
        p.format === 'bool',
    );
  if (bleDoor)
    tasks.push(async () => {
      const points = await client.getBleDoorHistory(
        {
          did: device.did,
          start,
          end: now,
          budgetMs: Math.max(1, Math.min(10000, deadline - performance.now())),
        },
        () => {
          partial = true;
        },
      );
      check();
      for (const point of points) {
        if (!Number.isSafeInteger(point.at) || point.at < start || point.at > now) continue;
        const id = `ble-door:${point.at}`;
        records.set(id, {
          id,
          at: point.at,
          kind: 'state',
          label: bleDoorLabels[String(point.value)] ?? '未知状态',
          detail: '蓝牙门窗传感器 · 网关上报',
        });
      }
    });
  for (const property of spec.properties) {
    const door =
      doorService.test(property.service) &&
      /^(contact-state|door-state|status)$/.test(property.name);
    const power =
      switchDevice &&
      switchService.test(property.service) &&
      /^(on|power|switch|switch-status|on-off)$/.test(property.name);
    if (bleDoor && door) continue;
    if ((!door && !power) || !property.access.some((a) => a === 'read' || a === 'notify')) continue;
    tasks.push(async () => {
      const points = await client.getPropertyHistory(
        {
          did: device.did,
          siid: property.siid,
          piid: property.piid,
          start,
          end: now,
          budgetMs: Math.max(1, Math.min(10000, deadline - performance.now())),
        },
        () => {
          partial = true;
        },
      );
      check();
      if (points.length >= 2000) partial = true;
      const values = new Map<number, unknown>(),
        conflicts = new Set<number>();
      for (const point of points) {
        if (!Number.isSafeInteger(point.at) || point.at < start || point.at > now) continue;
        if (values.has(point.at) && !Object.is(values.get(point.at), point.value))
          conflicts.add(point.at);
        else values.set(point.at, point.value);
      }
      for (const [at, value] of values) {
        if (conflicts.has(at)) continue;
        const id = `prop:${property.siid}.${property.piid}:${at}`;
        records.set(id, {
          id,
          at,
          kind: 'state',
          label: stateLabel(property, value, door),
          detail: sourceDetail(
            property.description,
            property.serviceDescription,
            door ? '门窗状态' : '开关状态',
            property.siid,
          ),
        });
      }
    });
  }
  for (const event of spec.events ?? []) {
    const label =
      doorService.test(event.service) && Object.hasOwn(doorEvents, event.name)
        ? doorEvents[event.name]
        : switchDevice &&
            switchService.test(event.service) &&
            Object.hasOwn(eventLabels, event.name)
          ? eventLabels[event.name]
          : undefined;
    if (!label) continue;
    tasks.push(async () => {
      const page = await client.getEventHistory({
        did: device.did,
        siid: event.siid,
        eiid: event.eiid,
        start,
        end: now,
        budgetMs: Math.max(1, Math.min(10000, deadline - performance.now())),
      });
      check();
      partial ||= page.truncated;
      for (const point of page.records) {
        if (!Number.isSafeInteger(point.at) || point.at < start || point.at > now) continue;
        const id = `event:${event.siid}.${event.eiid}:${point.at}`;
        records.set(id, {
          id,
          at: point.at,
          kind: 'event',
          label,
          detail: sourceDetail('', event.serviceDescription, '设备事件', event.siid),
        });
      }
    });
  }
  if (!tasks.length) return { status: 'unsupported', records: [], partial: false };
  partial = tasks.length > MAX_SOURCES;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, tasks.length) }, async () => {
      while (cursor < Math.min(tasks.length, MAX_SOURCES)) {
        check();
        if (performance.now() >= deadline) {
          partial = true;
          break;
        }
        const task = tasks[cursor++];
        try {
          await task();
          succeeded++;
        } catch (error) {
          check();
          if (error instanceof ProtocolError && ['auth', 'cancelled'].includes(error.kind))
            throw error;
          partial = true;
        }
      }
    }),
  );
  check();
  const sorted = [...records.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  return {
    status: succeeded ? 'available' : 'unavailable',
    records: sorted.slice(0, MAX_RECORDS),
    partial: partial || sorted.length > MAX_RECORDS,
  };
}
