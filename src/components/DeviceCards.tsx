import { memo } from 'react';
import { ChevronRight, Power, Star } from 'lucide-react';
import type { Device, DeviceKind } from '../../shared/types';
import { deviceSummary } from '../../shared/device-summary';
import { switchValues } from '../../shared/device-ui';
import { isOn, KIND_NAMES, powerProperty, quickPowerValue, roomMetric } from '../lib/device';
import { KindIcon, RoomIllustration } from './ui';
import { specStatusText } from '../../shared/spec-status';

export function RoomCard({
  name,
  devices,
  index,
  selected,
  onOpen,
  onDevice,
}: {
  name: string;
  devices: Device[];
  index: number;
  selected: boolean;
  onOpen: () => void;
  onDevice: (d: Device) => Promise<void>;
}) {
  const temp = roomMetric(
    devices,
    /^(temperature|current-temperature|indoor-temperature)$|室内温度|环境温度/i,
  );
  const hum = roomMetric(devices, /humidity|湿度/i);
  return (
    <article className={`room-card ${selected ? 'selected' : ''}`}>
      <button className="room-card-main" onClick={onOpen}>
        <RoomIllustration variant={index} />
        <div className="room-card-copy">
          <span className="room-name">
            <span className="room-title" title={name}>
              {name}
            </span>
            <ChevronRight size={15} />
          </span>
          <div className="room-temp">
            {temp !== null ? (
              <>
                {temp.toFixed(1)}
                <sup>°C</sup>
              </>
            ) : (
              <span className="no-temp">{devices.length} 台设备</span>
            )}
          </div>
          <div className="room-meta">
            <span>{devices.filter((d) => d.online).length} 在线</span>
            <span>{hum !== null ? `湿度 ${hum.toFixed(0)}%` : '暂无湿度'}</span>
          </div>
        </div>
      </button>
      <div className="room-shortcuts">
        {(['light', 'climate', 'curtain'] as DeviceKind[]).map((kind) => {
          const d = devices.find((x) => x.kind === kind);
          return (
            <button
              key={kind}
              disabled={!d}
              onClick={() => d && void onDevice(d)}
              title={d ? d.name : `无${KIND_NAMES[kind]}设备`}
            >
              <KindIcon kind={kind} device={d} />
              <span>{KIND_NAMES[kind]}</span>
              {d && isOn(d) && <i />}
            </button>
          );
        })}
      </div>
    </article>
  );
}

export const DeviceCard = memo(function DeviceCard({
  device: d,
  favorite,
  compact,
  busy,
  onOpen,
  onFavorite,
  onPower,
}: {
  device: Device;
  favorite: boolean;
  compact: boolean;
  busy: boolean;
  onOpen: (device: Device) => void;
  onFavorite: (did: string) => void;
  onPower: (device: Device) => void;
}) {
  const p = powerProperty(d);
  const canToggle = p !== undefined && quickPowerValue(p) !== undefined;
  const summary = deviceSummary(d);
  const powered = isOn(d);
  const status = !d.online
    ? '离线'
    : p && p.status === 'ok'
      ? powered
        ? '已开启'
        : '已关闭'
      : '在线';
  if (compact) {
    const showSwitch = !!p?.access.includes('write') && !!switchValues(p);
    return (
      <article
        className={`device-card compact ${powered ? 'powered' : ''} ${!d.online ? 'offline' : ''}`}
      >
        <button
          className="favorite-button"
          aria-label={`${favorite ? '取消收藏' : '收藏'} ${d.name}`}
          title={favorite ? '取消收藏' : '收藏'}
          disabled={busy}
          onClick={() => onFavorite(d.did)}
        >
          <Star size={13} fill={favorite ? 'currentColor' : 'none'} />
        </button>
        <button
          className="device-card-main"
          aria-label={`查看 ${d.name}`}
          onClick={() => onOpen(d)}
        >
          <span className={`device-symbol ${d.kind}`} aria-hidden="true">
            <KindIcon kind={d.kind} device={d} />
          </span>
          <span className="compact-device-copy">
            <b className="compact-device-name" title={d.name}>
              {d.name}
            </b>
            <span
              className="compact-device-location"
              title={`${d.roomName || '未分配房间'} · ${status}`}
            >
              {d.roomName || '未分配房间'} · {status}
            </span>
            {summary.map((line, index) => (
              <span className="compact-device-summary" key={index} title={line.text}>
                {line.text}
              </span>
            ))}
            {d.specIssue && (
              <span
                className="compact-device-summary spec-status-hint"
                title={specStatusText(d.specIssue)}
              >
                {specStatusText(d.specIssue)}
              </span>
            )}
          </span>
        </button>
        {showSwitch ? (
          <button
            className={`device-power-toggle ${powered ? 'on' : ''}`}
            type="button"
            role="switch"
            aria-label={`${d.name}电源`}
            aria-checked={powered}
            title={
              !d.online ? '设备离线' : !canToggle ? '电源状态暂不可读' : powered ? '关闭' : '开启'
            }
            disabled={!d.online || !canToggle || busy}
            onClick={() => onPower(d)}
          >
            <span />
          </button>
        ) : (
          <button
            className="compact-device-disclosure"
            aria-label={`查看 ${d.name}详情`}
            onClick={() => onOpen(d)}
          >
            <ChevronRight size={17} />
          </button>
        )}
      </article>
    );
  }
  return (
    <article className={`device-card ${powered ? 'powered' : ''} ${!d.online ? 'offline' : ''}`}>
      <button
        className="favorite-button"
        aria-label={`${favorite ? '取消收藏' : '收藏'} ${d.name}`}
        title={favorite ? '取消收藏' : '收藏'}
        disabled={busy}
        onClick={() => onFavorite(d.did)}
      >
        <Star size={15} fill={favorite ? 'currentColor' : 'none'} />
      </button>
      <button className="device-card-main" onClick={() => onOpen(d)}>
        <span className={`device-symbol ${d.kind}`}>
          <KindIcon kind={d.kind} device={d} />
        </span>
        <h3>{d.name}</h3>
        <p>{d.roomName || '未分配房间'}</p>
        <span className="device-card-readings" aria-label="设备信息">
          {summary.length ? (
            summary.map((line, index) => (
              <span className="device-card-reading" key={index} title={line.text}>
                {line.text}
              </span>
            ))
          ) : (
            <span className="device-card-reading muted">
              {d.specIssue ? specStatusText(d.specIssue) : '暂无可读信息'}
            </span>
          )}
        </span>
        <small>{KIND_NAMES[d.kind]}</small>
        {d.specIssue && summary.length > 0 && (
          <span className="device-card-reading spec-status-hint">
            {specStatusText(d.specIssue)}
          </span>
        )}
      </button>
      <div className="device-card-bottom">
        <span>
          <i className={`status-dot ${!d.online ? 'muted' : isOn(d) ? '' : 'idle'}`} />
          {status}
        </span>
        <button
          className={`power-button ${isOn(d) ? 'on' : ''}`}
          aria-label={canToggle ? `${isOn(d) ? '关闭' : '开启'} ${d.name}` : `查看 ${d.name}`}
          disabled={!d.online || busy}
          onClick={() => onPower(d)}
        >
          {canToggle ? <Power size={17} /> : <ChevronRight size={17} />}
        </button>
      </div>
    </article>
  );
});
