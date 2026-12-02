import { useEffect, useState } from 'react';
import type { Device, Snapshot } from '../../shared/types';
import { hasDeviceHistory, type DeviceHistoryResult } from '../../shared/device-history';
import { errorMessage } from '../../shared/errors';
import { bridge } from '../bridge';

export function DeviceHistory({ device, mode }: { device: Device; mode: Snapshot['mode'] }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(1);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DeviceHistoryResult>();
  const [error, setError] = useState('');
  const eligible = hasDeviceHistory(device);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setError('');
    setLoading(false);
    if (!open || !eligible) return;
    if (mode !== 'live') {
      setResult({ status: 'unavailable', records: [], partial: false });
      return;
    }
    setLoading(true);
    void bridge
      .deviceHistory(device.did, days)
      .then((value) => {
        if (active) setResult(value);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause, '设备记录暂时无法读取。'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, eligible, device.did, device.homeId, device.model, mode, days, revision]);
  if (!eligible) return null;
  return (
    <details
      className="device-history"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>设备记录</summary>
      {open && (
        <>
          <div className="device-history-toolbar">
            <div role="group" aria-label="设备记录时间范围">
              {[1, 7, 30].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={days === value}
                  onClick={() => setDays(value)}
                >
                  近{value}天
                </button>
              ))}
            </div>
            <button
              type="button"
              className="button secondary small"
              disabled={loading || mode !== 'live'}
              onClick={() => setRevision((value) => value + 1)}
            >
              刷新记录
            </button>
          </div>
          <p className="muted">来源：米家云端。状态记录与按键事件按上报时间倒序显示。</p>
          {loading && <p role="status">正在读取云端记录…</p>}
          {error && <p role="alert">{error}</p>}
          {result?.partial && (
            <p className="muted">
              仅显示部分记录（最多 1000 条）；云端限制或读取失败可能造成缺失。
            </p>
          )}
          {result?.status === 'unsupported' && (
            <p className="muted">此设备未公开可读取的门窗状态或开关事件记录。</p>
          )}
          {result?.status === 'unavailable' && (
            <p className="muted">
              {mode === 'live'
                ? '云端记录暂不可用，请稍后刷新；部分型号不提供历史查询。'
                : '连接米家账号后可查询真实设备记录，演示模式不生成记录。'}
            </p>
          )}
          {result?.status === 'available' && !result.records.length && (
            <p className="muted">所选时段没有可读取的云端记录。</p>
          )}
          {!!result?.records.length && (
            <ol className="device-history-list">
              {result.records.map((record) => (
                <li key={record.id}>
                  <div>
                    <strong>{record.label}</strong>
                    <small>
                      {record.detail} · {record.kind === 'event' ? '云端事件' : '云端状态'}
                    </small>
                  </div>
                  <time dateTime={new Date(record.at).toISOString()}>
                    {new Date(record.at).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </time>
                </li>
              ))}
            </ol>
          )}
          <p className="muted">
            仅展示设备实际上传且云端仍保留的记录；当前状态不会补成历史，离线设备仍可查询。
          </p>
        </>
      )}
    </details>
  );
}
