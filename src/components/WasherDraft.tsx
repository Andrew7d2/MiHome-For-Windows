import { WashingMachine } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Device, PropertyView } from '../../shared/types';
import { propLabel, validatedValue } from '../lib/device';
import { Select } from './Select';

export const WASHER_DRAFT_KEYS = ['2.3', '2.11', '2.19', '2.6', '2.18'];

export function WasherDraft({
  device: d,
  disabled,
  onStart,
}: {
  device: Device;
  disabled: boolean;
  onStart: (draft: Record<string, unknown>) => void;
}) {
  const [raw, setRaw] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  useEffect(() => {
    setRaw({});
    setError('');
  }, [d.did]);
  const props = WASHER_DRAFT_KEYS.map((key) =>
    d.properties.find((p) => p.key === key && p.access.includes('write')),
  ).filter((p): p is PropertyView => !!p);
  const mode = props.find((p) => p.key === '2.3');
  const selectedMode = mode?.values?.find(
    (v) => String(v.value) === (raw[mode.key] ?? String(mode.value)),
  );
  const strong = selectedMode && /强力/.test(selectedMode.description);
  const visible = props.filter((p) => !(strong && p.key === '2.18'));
  return (
    <div className="washer-draft">
      <div className="control-section-heading">
        <h4>洗涤计划</h4>
        <span>本地草稿</span>
      </div>
      <p>
        先选择模式与参数，确认开始时一次提交。设备可能会按模式重设参数，应用会读取并核对后再启动。
      </p>
      {visible.map((p) => (
        <label key={p.key}>
          <span>{propLabel(p)}</span>
          {p.values ? (
            <Select
              label={`洗涤计划 ${propLabel(p)}`}
              value={raw[p.key] ?? String(p.value ?? '')}
              disabled={disabled}
              onChange={(value) => setRaw({ ...raw, [p.key]: value })}
              options={[
                { value: '', label: '请选择' },
                ...p.values.map((v) => ({ value: String(v.value), label: v.description })),
              ]}
            />
          ) : (
            <div className="washer-number">
              <input
                aria-label={`洗涤计划 ${propLabel(p)}`}
                type="number"
                min={p.range?.[0]}
                max={p.range?.[1]}
                step={p.range?.[2] || 1}
                value={raw[p.key] ?? String(p.value ?? '')}
                disabled={disabled}
                onChange={(e) => setRaw({ ...raw, [p.key]: e.target.value })}
              />
              {p.unit && p.unit !== 'none' && (
                <small>{p.unit === 'minute' ? '分钟' : p.unit}</small>
              )}
            </div>
          )}
        </label>
      ))}
      {strong && <small className="washer-mode-hint">强力洗的时长由设备模式决定。</small>}
      {error && <p className="inline-error">{error}</p>}
      <button
        className="button primary"
        disabled={disabled || !mode || !d.actions.some((a) => a.siid === 2 && a.aiid === 1)}
        onClick={() => {
          try {
            const draft: Record<string, unknown> = {};
            for (const p of visible) {
              const value =
                raw[p.key] ?? (p.status === 'ok' && p.value !== undefined ? String(p.value) : '');
              if (p.key === '2.3' && !value) throw new Error('请读取或选择洗涤模式');
              if (value) draft[p.key] = validatedValue(p, value);
            }
            if (!('2.3' in draft)) throw new Error('洗涤模式不可用');
            setError('');
            onStart(draft);
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        <WashingMachine size={16} />
        开始洗涤
      </button>
      <small className="washer-draft-note">更改这里的选项不会立即控制洗衣机。</small>
    </div>
  );
}
