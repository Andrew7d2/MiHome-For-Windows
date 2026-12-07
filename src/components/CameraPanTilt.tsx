import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraDirection } from '../../shared/types';
import { bridge } from '../bridge';

export function CameraPanTilt({
  sessionId,
  disabled,
  onError,
  canReturnHome = false,
}: {
  sessionId: string;
  disabled: boolean;
  onError: (cause: unknown) => void;
  canReturnHome?: boolean;
}) {
  const held = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const homeRequest = useRef(0);
  const homeBusy = useRef(false);
  const [returningHome, setReturningHome] = useState(false);
  const stop = useCallback(() => {
    held.current++;
    clearTimeout(timer.current);
    void bridge.moveCamera(sessionId, 'stop').catch(() => {});
  }, [sessionId]);
  useEffect(() => {
    const requests = homeRequest;
    homeBusy.current = false;
    setReturningHome(false);
    const hidden = () => {
      if (document.visibilityState === 'hidden') stop();
    };
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      requests.current++;
      homeBusy.current = false;
      stop();
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [stop]);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled, stop]);
  const begin = (direction: CameraDirection) => {
    if (disabled || homeBusy.current) return;
    clearTimeout(timer.current);
    const generation = ++held.current;
    const step = async () => {
      try {
        await bridge.moveCamera(sessionId, direction);
        if (held.current === generation) timer.current = setTimeout(() => void step(), 350);
      } catch (cause) {
        if (held.current === generation) {
          stop();
          onError(cause);
        }
      }
    };
    void step();
  };
  const restorePosition = async () => {
    if (disabled || !canReturnHome || homeBusy.current) return;
    stop();
    const revision = ++homeRequest.current;
    homeBusy.current = true;
    setReturningHome(true);
    try {
      await bridge.moveCamera(sessionId, 'home');
    } catch (cause) {
      if (revision === homeRequest.current) onError(cause);
    } finally {
      if (revision === homeRequest.current) {
        homeBusy.current = false;
        setReturningHome(false);
      }
    }
  };
  const directions = [
    ['up', '向上', ArrowUp],
    ['left', '向左', ArrowLeft],
    ['right', '向右', ArrowRight],
    ['down', '向下', ArrowDown],
  ] as const;
  return (
    <details className="camera-small-menu" open>
      <summary>云台控制</summary>
      <div className="camera-pan-tilt" role="group" aria-label="云台方向">
        {directions.map(([direction, label, Icon]) => (
          <button
            key={direction}
            type="button"
            className={`camera-direction ${direction}`}
            aria-label={label}
            disabled={disabled || returningHome}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              begin(direction);
            }}
            onPointerUp={stop}
            onPointerCancel={stop}
            onLostPointerCapture={stop}
            onBlur={stop}
            onKeyDown={(event) => {
              if ([' ', 'Enter'].includes(event.key) && !event.repeat) {
                event.preventDefault();
                begin(direction);
              }
            }}
            onKeyUp={(event) => {
              if ([' ', 'Enter'].includes(event.key)) stop();
            }}
          >
            <Icon size={18} />
          </button>
        ))}
        <button
          type="button"
          className="camera-direction home"
          aria-label="恢复米家默认位置"
          title={canReturnHome ? '恢复手机米家中保存的默认位置' : '当前连接暂不支持恢复保存位置'}
          disabled={disabled || !canReturnHome || returningHome}
          aria-busy={returningHome}
          onClick={() => void restorePosition()}
        >
          <RotateCcw size={15} />
        </button>
      </div>
    </details>
  );
}
