import { useRef, useState } from 'react';
import type { Device, PropertyView } from '../../shared/types';
import { isOn, powerProperty, quickPowerValue } from '../lib/device';

export type PowerWrite = (
  device: Device,
  property: PropertyView,
  value: unknown,
) => Promise<boolean>;

export function DevicePowerToggle({
  device,
  busy,
  onWrite,
}: {
  device: Device;
  busy: boolean;
  onWrite: PowerWrite;
}) {
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const property = powerProperty(device);
  if (!property || !property.access.includes('write')) return null;
  const value = quickPowerValue(property);
  const disabled = busy || pending || !device.online || value === undefined;
  return (
    <button
      type="button"
      role="switch"
      className="device-power-toggle"
      aria-label={`${device.name}电源`}
      aria-checked={isOn(device)}
      title={
        !device.online
          ? '设备离线'
          : value === undefined
            ? '请先刷新设备状态'
            : isOn(device)
              ? '关闭'
              : '开启'
      }
      disabled={disabled}
      onClick={async () => {
        if (lock.current || disabled || value === undefined) return;
        lock.current = true;
        setPending(true);
        try {
          await onWrite(device, property, value);
        } finally {
          lock.current = false;
          setPending(false);
        }
      }}
    >
      <span />
    </button>
  );
}
