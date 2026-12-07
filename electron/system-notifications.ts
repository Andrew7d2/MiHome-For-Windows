import { maintenancePercent } from '../shared/maintenance';
import { isBattery } from '../shared/device-ui';
import type { HomeMessage, Snapshot, Device } from '../shared/types';
import { washerRuntime } from '../shared/washer-state';

export interface SystemNotification {
  title: string;
  body: string;
}
/* 仅根据新读数触发通知。 */
export class SystemNotificationEvents {
  private scope = '';
  private maintenance = new Map<string, number>();
  private syncedAt: number | null = null;
  private devices = new Map<string, Device | null>();
  private offline = new Map<string, number>();
  private seenNotices = new Set<string>();
  private seenMessages = new Set<string>();
  private messageBaseline = false;
  private baselineAt = 0;

  snapshot(snapshot: Snapshot, now = Date.now()): SystemNotification[] {
    const scope =
      snapshot.mode === 'live' && snapshot.settings.systemNotifications !== false
        ? JSON.stringify([snapshot.account?.id, snapshot.homeId])
        : '';
    if (scope !== this.scope) {
      this.scope = scope;
      this.syncedAt = null;
      this.devices.clear();
      this.offline.clear();
      this.seenNotices.clear();
      this.seenMessages.clear();
      this.messageBaseline = false;
      this.baselineAt = now;
      for (const notice of snapshot.notices) this.seenNotices.add(notice.id);
    }
    if (!scope) return [];
    const events: SystemNotification[] = [];
    for (const notice of snapshot.notices) {
      if (
        !this.seenNotices.has(notice.id) &&
        notice.at >= this.baselineAt &&
        notice.at <= now &&
        (['warning', 'error'].includes(notice.level) || notice.title === '同步已恢复')
      )
        events.push({ title: notice.title, body: notice.body });
      this.seenNotices.add(notice.id);
    }
    this.trim(this.seenNotices);
    if (!snapshot.lastSync || snapshot.lastSync === this.syncedAt) return events;
    const previousSync = this.syncedAt;
    const first = this.syncedAt === null;
    this.syncedAt = snapshot.lastSync;
    for (const device of snapshot.devices) {
      if (device.homeId && device.homeId !== snapshot.homeId) continue;
      const previous = this.devices.get(device.did);
      if (previous === undefined || first) this.offline.set(device.did, device.online ? 0 : 2);
      if (!first && previous !== undefined && device.kind !== 'camera') {
        const misses = device.online ? 0 : (this.offline.get(device.did) ?? 0) + 1;
        this.offline.set(device.did, misses);
        if (!device.online && misses === 2)
          events.push({ title: '设备已离线', body: `${device.name}已连续两次同步确认离线。` });
        if (previous && device.kind === 'washer' && device.online) {
          const before = washerRuntime(previous, previousSync ?? now);
          const current = washerRuntime(device, now);
          if (
            before.running &&
            !before.stateStale &&
            !current.stateStale &&
            /^(?:finished|completed?|wash-complete|洗涤完成|洗衣完成|工作完成|运行完成|已完成|完成|结束)$/i.test(
              current.label,
            )
          )
            events.push({ title: '洗衣已完成', body: `${device.name}已完成工作。` });
        }
      }
      const thresholds = snapshot.settings.maintenanceAlerts ?? {
        enabled: true,
        battery: 20,
        consumable: 10,
      };
      if (thresholds.enabled && device.online) {
        for (const property of device.properties) {
          if (
            property.status !== 'ok' ||
            !property.updatedAt ||
            property.updatedAt > now ||
            now - property.updatedAt > 15 * 60_000
          )
            continue;
          const battery = isBattery(property);
          const value = maintenancePercent(property, battery);
          if (value === null) continue;
          const key = JSON.stringify([scope, device.did, property.key]);
          const threshold = battery ? thresholds.battery : thresholds.consumable;
          if (value > threshold + 5) this.maintenance.delete(key);
          if (value <= threshold && !this.maintenance.has(key)) {
            events.push({
              title: battery ? '电池电量较低' : '耗材需要关注',
              body: `${device.name} · ${property.description}剩余 ${value}%`,
            });
            this.maintenance.set(key, now);
          }
        }
      }
      this.devices.set(device.did, device.kind === 'washer' ? structuredClone(device) : null);
    }
    const ids = new Set(snapshot.devices.map((device) => device.did));
    for (const id of this.devices.keys())
      if (!ids.has(id)) {
        this.devices.delete(id);
        this.offline.delete(id);
      }
    while (this.maintenance.size > 2000)
      this.maintenance.delete(this.maintenance.keys().next().value!);
    return events;
  }

  messages(snapshot: Snapshot, messages: HomeMessage[], now = Date.now()): SystemNotification[] {
    if (
      snapshot.mode !== 'live' ||
      snapshot.settings.systemNotifications === false ||
      this.scope !== JSON.stringify([snapshot.account?.id, snapshot.homeId])
    )
      return [];
    const events: SystemNotification[] = [];
    for (const message of messages) {
      const device = snapshot.devices.find((device) => device.did === message.deviceId);
      const excluded =
        device?.kind === 'camera' ||
        (device?.online === false && (this.offline.get(device.did) ?? 0) >= 2) ||
        /camera|motion|battery|consumable|电池|耗材|滤芯|侦测|监控|摄像/i.test(
          `${message.category} ${message.title} ${message.body}`,
        );
      if (
        this.messageBaseline &&
        !this.seenMessages.has(message.id) &&
        message.read !== true &&
        !excluded &&
        message.homeId === snapshot.homeId &&
        message.at >= this.baselineAt &&
        message.at >= now - 10 * 60_000 &&
        message.at <= now &&
        ['warning', 'error'].includes(message.level)
      )
        events.push({ title: message.title, body: message.body });
      this.seenMessages.add(message.id);
    }
    this.messageBaseline = true;
    this.trim(this.seenMessages);
    return events;
  }

  private trim(values: Set<string>): void {
    while (values.size > 500) values.delete(values.values().next().value!);
  }
}
