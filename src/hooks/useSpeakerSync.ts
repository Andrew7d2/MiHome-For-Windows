import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Device } from '../../shared/types';
import { visiblePoll } from '../lib/visible-poll';

export function useSpeakerSync(device: Device, disabled: boolean): string {
  const blocked = useRef(disabled);
  useLayoutEffect(() => {
    blocked.current = disabled;
  }, [disabled]);
  const [error, setError] = useState('');
  useEffect(() => {
    const bridge = window.mihome;
    if (!bridge) return;
    setError('');
    return visiblePoll({
      interval: 5000,
      paused: () => blocked.current,
      read: () => bridge.getDevice(device.did),
      onValue: () => setError(''),
      onError: () => setError('状态同步暂不可用'),
    }).stop;
  }, [device.did]);
  return error;
}
