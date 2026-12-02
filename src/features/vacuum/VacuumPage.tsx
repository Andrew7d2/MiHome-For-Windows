import { Bot, ChevronRight } from 'lucide-react';
import type { Device } from '../../../shared/types';
import { Empty, KindIcon } from '../../components/ui';
import { VacuumSummary } from './VacuumSummary';

export function VacuumPage({
  devices,
  onOpen,
  connected,
}: {
  devices: Device[];
  onOpen: (device: Device) => Promise<void>;
  connected: boolean;
}) {
  const vacuums = devices.filter((device) => device.kind === 'vacuum');
  return (
    <>
      <div className="page-intro">
        <h2>清扫与回充，一处掌握</h2>
        <p>打开设备可使用规格提供的清扫、暂停和回充操作。地图暂不提供。</p>
      </div>
      <div className="vacuum-grid">
        {vacuums.map((device) => (
          <section className="panel vacuum-card" key={device.did}>
            <button className="vacuum-title" onClick={() => void onOpen(device)}>
              <span className="device-symbol">
                <KindIcon kind="vacuum" device={device} />
              </span>
              <span>
                <b>{device.name}</b>
                <small>
                  {device.roomName} · {device.online ? '在线' : '离线'}
                </small>
              </span>
              <ChevronRight size={18} />
            </button>
            <VacuumSummary device={device} />
            <button className="button secondary small" onClick={() => void onOpen(device)}>
              清扫与设备控制
            </button>
          </section>
        ))}
      </div>
      {!vacuums.length && (
        <section className="panel">
          <Empty
            icon={Bot}
            title={connected ? '当前家庭没有扫地机' : '连接家庭后查看扫地机'}
            body="仅显示米家账号中已添加的设备。"
          />
        </section>
      )}
    </>
  );
}
