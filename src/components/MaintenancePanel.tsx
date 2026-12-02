import { Battery, ChevronRight, PackageCheck } from 'lucide-react';
import { maintenancePercent, maintenanceRows } from '../../shared/maintenance';
import type { Device, PropertyView } from '../../shared/types';
import { formatValue, propLabel } from '../lib/device';
import { Empty, KindIcon, SectionHeading } from './ui';

function batteryLabel(p: PropertyView) {
  if (/voltage/.test(p.name)) return '电池电压';
  if (/low-battery/.test(p.name)) return '低电量提醒';
  if (/charging/.test(p.name)) return '充电状态';
  if (/level|percentage|^battery$/.test(p.name)) return '电池电量';
  return '电池状态';
}

export function MaintenancePanel({
  devices,
  onOpen,
  battery = false,
}: {
  devices: Device[];
  onOpen: (device: Device) => Promise<void>;
  battery?: boolean;
}) {
  const rows = maintenanceRows(devices, battery);
  return (
    <section className="panel maintenance-panel">
      <SectionHeading
        title={battery ? '设备电池' : '耗材寿命'}
        subtitle={battery ? '无线开关、传感器与其他电池设备' : '滤芯、主刷、边刷与拖布'}
      >
        <span className="maintenance-count">{rows.length} 台设备</span>
      </SectionHeading>
      {rows.length ? (
        <div className="maintenance-grid">
          {rows.map(({ device: d, properties }) => (
            <button key={d.did} className="maintenance-card" onClick={() => void onOpen(d)}>
              <span className="maintenance-device">
                <span className={`device-symbol ${d.kind}`}>
                  <KindIcon kind={d.kind} device={d} />
                </span>
                <span>
                  <b>{d.name}</b>
                  <small>
                    {d.roomName || '未分配房间'} · {d.online ? '在线' : '离线'}
                  </small>
                </span>
                <ChevronRight size={16} />
              </span>
              <span className="maintenance-readings">
                {properties.map((p) => {
                  const percent = maintenancePercent(p, battery);
                  const low = percent !== null && percent <= 20;
                  const value =
                    p.name === 'low-battery' && typeof p.value === 'boolean'
                      ? p.value
                        ? '需要更换'
                        : '正常'
                      : formatValue(p);
                  return (
                    <span className={`maintenance-reading ${low ? 'low' : ''}`} key={p.key}>
                      <span>
                        <span>{battery ? batteryLabel(p) : propLabel(p)}</span>
                        <b>{value}</b>
                      </span>
                      {percent !== null && (
                        <span className="maintenance-progress">
                          <i style={{ width: `${percent}%` }} />
                        </span>
                      )}
                      {p.status === 'stale' && (
                        <small>
                          上次读数 ·{' '}
                          {p.updatedAt ? new Date(p.updatedAt).toLocaleString('zh-CN') : '时间未知'}
                        </small>
                      )}
                    </span>
                  );
                })}
                {!properties.length && (
                  <span className="maintenance-no-data">
                    {battery ? '设备未提供可读取的电池属性' : '设备未提供可读取的耗材寿命'}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <Empty
          icon={battery ? Battery : PackageCheck}
          title={battery ? '暂无电池设备' : '暂无耗材寿命数据'}
          body="支持相应属性的设备会自动显示在这里。"
        />
      )}
    </section>
  );
}
