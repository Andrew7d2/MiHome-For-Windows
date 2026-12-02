import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Device } from '../../shared/types';
import { moveBefore } from '../../shared/device-ui';
import { formatValue, matchingProperty } from '../lib/device';
import { Empty, KindIcon } from './ui';
import { DevicePowerToggle, type PowerWrite } from './DevicePowerToggle';
import { OrderButtons } from './OrderButtons';

export function RoomDeviceList({
  room,
  devices,
  busy,
  onOpen,
  onOrder,
  onWrite,
}: {
  room: string;
  devices: Device[];
  busy: boolean;
  onOpen: (device: Device) => Promise<void>;
  onOrder: (ids: string[]) => void;
  onWrite: PowerWrite;
}) {
  const [sorting, setSorting] = useState(false),
    [dragged, setDragged] = useState('');
  useEffect(() => {
    setSorting(false);
    setDragged('');
  }, [room]);
  return (
    <>
      <div className="room-list-heading">
        <h3>房间设备</h3>
        <button
          className="order-toggle room-order-toggle"
          disabled={busy}
          onClick={() => setSorting(!sorting)}
        >
          {sorting ? '完成排序' : '调整顺序'}
        </button>
      </div>
      <div className="drawer-room-list">
        {devices.map((device, index) => (
          <div
            key={device.did}
            className={`room-order-item ${sorting ? 'sorting' : ''}`}
            draggable={sorting && !busy}
            onDragStart={(e) => {
              setDragged(device.did);
              e.dataTransfer.setData('text/plain', device.did);
            }}
            onDragOver={(e) => {
              if (sorting && dragged && !busy) e.preventDefault();
            }}
            onDragEnd={() => setDragged('')}
            onDrop={(e) => {
              e.preventDefault();
              if (sorting && dragged && !busy)
                onOrder(
                  moveBefore(
                    devices.map((d) => d.did),
                    dragged,
                    device.did,
                  ),
                );
              setDragged('');
            }}
          >
            {sorting && (
              <OrderButtons
                name={device.name}
                index={index}
                count={devices.length}
                disabled={busy}
                onMove={(offset) => {
                  const ids = devices.map((d) => d.did);
                  [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
                  onOrder(ids);
                }}
              />
            )}
            <div className="drawer-device-item">
              <button
                className="drawer-device-row"
                disabled={sorting}
                onClick={() => void onOpen(device)}
              >
                <span className={`device-symbol ${device.kind}`}>
                  <KindIcon kind={device.kind} device={device} />
                </span>
                <span>
                  <b>{device.name}</b>
                  <small>
                    {device.online ? '在线' : '离线'}
                    {matchingProperty(device, /temperature|brightness|position|battery/i)
                      ? ` · ${formatValue(matchingProperty(device, /temperature|brightness|position|battery/i)!)}`
                      : ''}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
              {!sorting && <DevicePowerToggle device={device} busy={busy} onWrite={onWrite} />}
            </div>
          </div>
        ))}
        {!devices.length && (
          <Empty title="这个房间还没有设备" body="在米家 App 中分配设备后刷新。" />
        )}
      </div>
    </>
  );
}
