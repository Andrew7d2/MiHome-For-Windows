import { RoomDeviceList } from './RoomDeviceList';
import { Droplets, Thermometer, X } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { Device } from '../../shared/types';
import { roomMetric } from '../lib/device';
import { DeviceControls } from './DeviceControls';
import { RoomIllustration } from './ui';

interface DetailDrawerProps extends Omit<
  ComponentProps<typeof DeviceControls>,
  'device' | 'loading' | 'onBack' | 'onRefresh'
> {
  selectedRoom: string | null;
  selectedDevice: Device | null;
  roomNames: string[];
  roomDevices: (room: string) => Device[];
  loading: boolean;
  openDevice: (device: Device) => Promise<void>;
  onClose: () => void;
  onRoomOrder: (ids: string[]) => void;
  onBack: () => void;
}
export function DetailDrawer({
  selectedRoom,
  selectedDevice,
  roomNames,
  roomDevices,
  loading,
  busy,
  mode,
  openDevice,
  onClose,
  onRoomOrder,
  onBack,
  onWrite,
  onAction,
  onWasher,
  onVoice,
  controlOrder,
  onControlOrder,
  cameraPreview,
}: DetailDrawerProps) {
  if (!selectedRoom && !selectedDevice) return null;
  return (
    <aside className="detail-drawer" aria-label={selectedDevice ? '设备控制详情' : '房间概览详情'}>
      <div className="drawer-header">
        <div>
          <span className="eyebrow">{selectedDevice ? '设备控制' : '房间概览'}</span>
          <h2>{selectedDevice?.name || selectedRoom}</h2>
        </div>
        <button className="icon-button" aria-label="关闭详情" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      <div className="drawer-body">
        {selectedRoom && !selectedDevice && (
          <>
            <div className="drawer-room-hero">
              <RoomIllustration variant={roomNames.indexOf(selectedRoom)} large />
              <div>
                <span>
                  <Thermometer size={14} />
                  {roomMetric(
                    roomDevices(selectedRoom),
                    /^(temperature|current-temperature|indoor-temperature)$|室内温度|环境温度/i,
                  )?.toFixed(1) ?? '—'}
                  °C
                </span>
                <span>
                  <Droplets size={14} />
                  {roomMetric(roomDevices(selectedRoom), /humidity|湿度/i)?.toFixed(0) ?? '—'}%
                </span>
                <span>{roomDevices(selectedRoom).length} 台设备</span>
              </div>
            </div>
            <RoomDeviceList
              room={selectedRoom}
              devices={roomDevices(selectedRoom)}
              busy={busy}
              onOpen={openDevice}
              onOrder={onRoomOrder}
              onWrite={onWrite}
            />
          </>
        )}
        {selectedDevice && (
          <DeviceControls
            cameraPreview={cameraPreview}
            device={selectedDevice}
            loading={loading}
            busy={busy}
            mode={mode}
            onBack={selectedRoom ? onBack : undefined}
            onRefresh={() => void openDevice(selectedDevice)}
            onWrite={onWrite}
            onAction={onAction}
            onWasher={onWasher}
            onVoice={onVoice}
            controlOrder={controlOrder}
            onControlOrder={onControlOrder}
          />
        )}
      </div>
    </aside>
  );
}
