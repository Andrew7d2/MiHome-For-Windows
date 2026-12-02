import { Clock3, WashingMachine } from 'lucide-react';
import type { Device } from '../../shared/types';
import { formatWorkDuration, formatWorkFinish, washerRuntime } from '../../shared/washer-state';

export function WasherRunningNotice({ device, now }: { device: Device; now: number }) {
  const runtime = washerRuntime(device, now);
  if (!runtime.running && !runtime.paused) return null;
  const current = !runtime.stateStale;
  return (
    <div
      className={`washer-running-notice ${!current ? 'cached' : ''}`}
      role="status"
      aria-label="洗衣机运行状态"
    >
      <div className="washer-running-heading">
        <span className="washer-running-icon">
          <WashingMachine size={21} />
        </span>
        <div>
          <strong>{!current ? '上次状态' : runtime.paused ? '已暂停' : '正在运行'}</strong>
          <span>{current ? runtime.stage || runtime.label : `${runtime.label} · 请刷新确认`}</span>
        </div>
        <span className={`status-dot ${!current || runtime.paused ? 'muted' : ''}`} />
      </div>
      <div className="washer-running-times">
        <div>
          <span>
            <Clock3 size={12} />
            预计剩余
          </span>
          <strong>
            {runtime.remaining !== null && !runtime.remainingStale && current
              ? formatWorkDuration(runtime.remaining)
              : '暂不可读'}
          </strong>
        </div>
        <div>
          <span>预计结束时间</span>
          <strong>
            {runtime.finish !== null
              ? formatWorkFinish(runtime.finish, now)
              : runtime.paused && current
                ? '恢复运行后更新'
                : '等待设备更新'}
          </strong>
        </div>
      </div>
    </div>
  );
}
