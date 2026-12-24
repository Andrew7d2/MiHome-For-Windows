import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Device } from '../../shared/types';
import { visiblePoll } from '../lib/visible-poll';

export function useWasherSync(device: Device, disabled: boolean): number {
  const blocked = useRef(disabled);
  useLayoutEffect(() => {
    blocked.current = disabled;
  }, [disabled]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (device.kind !== 'washer') return;
    return visiblePoll({
      interval: 15_000,
      immediate: false,
      paused: () => blocked.current || !window.mihome,
      onTick: () => setNow(Date.now()),
      read: async () => window.mihome?.getDevice(device.did),
    }).stop;
  }, [device.did, device.kind]);
  return Math.max(now, Date.now());
}
