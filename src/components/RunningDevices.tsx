import { X } from 'lucide-react';
import type { Device } from '../../shared/types';
import { isRunning } from '../../shared/dashboard';
import { statusDevices, statusLabel } from '../../shared/home-status';
import {
  environmentReadings,
  formatEnvironmentValue,
  ENVIRONMENT_METRICS,
  type EnvironmentKey,
} from '../../shared/environment';
import { DevicePowerToggle, type PowerWrite } from './DevicePowerToggle';
import { KindIcon, Empty } from './ui';

export function RunningDevices({
  group,
  devices,
  onClose,
  onOpen,
  busy,
  onWrite,
}: {
  group: string;
  devices: Device[];
  onClose: () => void;
  onOpen: (device: Device) => Promise<void>;
  busy: boolean;
  onWrite: PowerWrite;
}) {
  const rows = statusDevices(devices, group).sort(
    (a, b) => Number(isRunning(b)) - Number(isRunning(a)),
  );
  const readings = environmentReadings(devices);
  return (
    <aside className="detail-drawer running-devices" aria-label={statusLabel(group)}>
      <div className="running-heading">
        <div>
          <h2>{statusLabel(group)}</h2>
          <p>{rows.length} 台设备 · 随同步更新</p>
        </div>
        <button className="icon-button" aria-label="关闭运行设备" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <div className="running-list">
        {rows.map((device) => (
          <div className="drawer-device-item" key={device.did}>
            <button
              className="drawer-device-row"
              onClick={() => {
                onClose();
                void onOpen(device);
              }}
            >
              <span className={`device-symbol ${device.kind}`}>
                <KindIcon kind={device.kind} device={device} />
              </span>
              <span>
                <b>{device.name}</b>
                <small>
                  {device.roomName} ·{' '}
                  {device.online ? (isRunning(device) ? '运行中' : '在线') : '离线'}
                  {readings
                    .filter((r) => r.device.did === device.did && r.key === group)
                    .map(
                      (r) =>
                        ` · ${formatEnvironmentValue(r.value, r.key)}${ENVIRONMENT_METRICS[group as EnvironmentKey].unit}`,
                    )
                    .join('')}
                </small>
              </span>
            </button>
            <DevicePowerToggle device={device} busy={busy} onWrite={onWrite} />
          </div>
        ))}
      </div>
      {!rows.length && <Empty title="暂无设备" body="当前家庭没有此类设备。" />}
    </aside>
  );
}
