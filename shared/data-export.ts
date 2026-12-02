import { retention } from './analytics';
import { energyDashboard, dayStart } from './energy';
import type { Snapshot, HistoryPoint, DailyEnergyPoint } from './types';

export function csv(rows: unknown[][]): string {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((value) => {
            let text = value === null || value === undefined ? '' : String(value);
            if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
            return '"' + text.replaceAll('"', '""') + '"';
          })
          .join(','),
      )
      .join('\r\n') +
    '\r\n'
  );
}

export function environmentCsv(
  snapshot: Snapshot,
  history: HistoryPoint[],
  now = Date.now(),
): string {
  const devices = new Map(snapshot.devices.map((d) => [d.did, d]));
  const rows: unknown[][] = [['设备', '房间', '时间', '指标', '数值', '来源', '记录状态']];
  const last = new Map<string, number>();
  for (const point of retention(history, now)) {
    const device = devices.get(point.did);
    if (!device || point.key.startsWith('energy-') || point.key === 'power') continue;
    const key = JSON.stringify([point.did, point.key]);
    const previous = last.get(key);
    if (previous !== undefined && point.at - previous > 15 * 60_000)
      rows.push([
        device.name,
        device.roomName,
        `${new Date(previous).toISOString()} / ${new Date(point.at).toISOString()}`,
        point.key,
        null,
        null,
        '缺失时段',
      ]);
    rows.push([
      device.name,
      device.roomName,
      new Date(point.at).toISOString(),
      point.key,
      point.value,
      point.source === 'cloud' ? '云端' : '本地采集',
      '已采集',
    ]);
    last.set(key, point.at);
  }
  return csv(rows);
}

export function energyCsv(
  snapshot: Snapshot,
  daily: DailyEnergyPoint[],
  history: HistoryPoint[],
  days: number,
  now = Date.now(),
): string {
  const data = energyDashboard(
    snapshot.devices,
    daily,
    snapshot.settings.electricityPrice,
    now,
    snapshot.settings.electricityTariff,
    history,
    JSON.stringify([snapshot.account?.id ?? snapshot.mode, snapshot.homeId]),
  );
  const since =
    days === 1
      ? dayStart(now)
      : days === 30
        ? new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime()
        : now - days * 86_400_000;
  const rows: unknown[][] = [
    ['设备', '房间', '日期', '用电量（度）', '估算电费（元）', '来源', '完整性'],
  ];
  for (const device of data.devices) {
    for (let at = since; at <= now;) {
      const point = data.pricedDaily.find(
        (p) => p.did === device.did && dayStart(p.at) === dayStart(at),
      );
      const date = new Date(at);
      rows.push([
        device.name,
        device.roomName,
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
        point?.kwh,
        point?.cost,
        point ? (point.source === 'cloud' ? '云端日报' : '本地累计差值') : '',
        !point ? '缺失' : point.source === 'local' ? '仅已采集区间' : '云端记录',
      ]);
      date.setDate(date.getDate() + 1);
      at = date.getTime();
    }
  }
  return csv(rows);
}
