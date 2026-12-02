import { errorMessage } from '../../shared/errors';
import { ArrowUpRight } from 'lucide-react';
import { choiceLabel } from '../../shared/property-labels';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { brightnessPercent, switchValues } from '../../shared/device-ui';
import { isReadOnlyAction, isReadOnlyTelemetry, supportsSlider } from '../../shared/control-policy';
import type { ActionView, Device, PropertyView } from '../../shared/types';
import { displayUnit, formatValue, propLabel, validatedValue } from '../lib/device';
import { Select } from './Select';

export function PropertyEditor({
  property: p,
  disabled,
  onSave,
}: {
  property: PropertyView;
  disabled: boolean;
  onSave: (value: unknown) => Promise<boolean>;
}) {
  const initial = () => String(p.value ?? '');
  const [raw, setRaw] = useState(initial);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    dirty.current = false;
  }, [p.key]);
  useEffect(() => {
    if (dirty.current) return;
    setRaw(initial());
    setError('');
  }, [p.value, p.key, p.updatedAt]);
  const numeric = /^(u?int(8|16|32)|float|double)$/.test(p.format);
  const switches = switchValues(p);
  const readOnly = isReadOnlyTelemetry(p) || !p.access.includes('write');
  const slider = !switches && supportsSlider(p);
  async function save(value: unknown) {
    if (disabled || readOnly || sending.current) return;
    sending.current = true;
    dirty.current = false;
    setError('');
    try {
      if (!(await onSave(value))) setRaw(initial());
    } catch (cause) {
      setRaw(initial());
      setError(errorMessage(cause));
    } finally {
      sending.current = false;
    }
  }
  function commit() {
    if (!dirty.current || disabled) return;
    dirty.current = false;
    try {
      void save(validatedValue(p, raw));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }
  const known =
    p.status !== 'unavailable' &&
    switches?.some((value) => value === p.value || String(value) === String(p.value));
  const on = switches && String(p.value) === String(switches[1]);
  const value = raw === '' ? (p.range?.[0] ?? 0) : Number(raw);
  const displayed = brightnessPercent(p, value);
  if (readOnly)
    return (
      <div className="read-only-property">
        <output>{formatValue(p)}</output>
        <small>只读</small>
      </div>
    );
  return (
    <div className="property-editor">
      <div className="property-editor-fields">
        {switches ? (
          known ? (
            <div className="switch-control">
              <span>
                {on ? '已开启' : '已关闭'}
                {p.status === 'stale' && <small> · 上次状态</small>}
              </span>
              <button
                type="button"
                role="switch"
                aria-label={propLabel(p)}
                aria-checked={!!on}
                disabled={disabled}
                className={`toggle ${on ? 'on' : ''}`}
                onClick={() => void save(on ? switches[0] : switches[1])}
              >
                <span />
              </button>
            </div>
          ) : (
            <div className="unknown-switch">
              <span>状态暂不可读</span>
              {switches.map((v, i) => (
                <button
                  key={i}
                  className="button secondary small"
                  disabled={disabled}
                  onClick={() => void save(v)}
                >
                  {i ? '开启' : '关闭'}
                </button>
              ))}
            </div>
          )
        ) : slider ? (
          <div
            className={`slider-control ${p.name === 'color-temperature' ? 'color-temperature-slider' : ''}`}
          >
            <output>
              {raw === '' ? '请选择' : displayed}
              <small>{p.name === 'brightness' ? '%' : displayUnit(p.unit)}</small>
            </output>
            <input
              type="range"
              aria-label={propLabel(p)}
              min={p.range![0]}
              max={p.range![1]}
              step={p.range![2] || (numeric && !['float', 'double'].includes(p.format) ? 1 : 'any')}
              value={value}
              disabled={disabled}
              style={
                {
                  '--slider-fill': `${Math.max(0, Math.min(100, ((value - p.range![0]) / (p.range![1] - p.range![0])) * 100))}%`,
                } as CSSProperties
              }
              onChange={(e) => {
                setRaw(e.target.value);
                dirty.current = true;
              }}
              onPointerUp={commit}
              onKeyUp={(e) => {
                if (
                  [
                    'ArrowLeft',
                    'ArrowRight',
                    'ArrowUp',
                    'ArrowDown',
                    'Home',
                    'End',
                    'PageUp',
                    'PageDown',
                  ].includes(e.key)
                )
                  commit();
              }}
              onBlur={commit}
              onPointerCancel={() => {
                setRaw(initial());
                dirty.current = false;
              }}
            />
            <div className="slider-extents">
              <span>
                {brightnessPercent(p, p.range![0])}
                {p.name === 'brightness' ? '%' : ` ${displayUnit(p.unit)}`}
              </span>
              <span>
                {brightnessPercent(p, p.range![1])}
                {p.name === 'brightness' ? '%' : ` ${displayUnit(p.unit)}`}
              </span>
            </div>
          </div>
        ) : (
          <>
            {p.values && p.values.length <= 8 ? (
              <div className="property-choices" role="group" aria-label={propLabel(p)}>
                {p.values.map((choice) => (
                  <button
                    key={String(choice.value)}
                    type="button"
                    aria-pressed={raw === String(choice.value)}
                    disabled={disabled}
                    onClick={() => {
                      const next = String(choice.value);
                      if (next === String(p.value ?? '') || sending.current) return;
                      try {
                        const value = validatedValue(p, next);
                        setRaw(next);
                        void save(value);
                      } catch (cause) {
                        setError(errorMessage(cause));
                      }
                    }}
                  >
                    {choiceLabel(p, choice.description)}
                  </button>
                ))}
              </div>
            ) : p.values ? (
              <Select
                label={propLabel(p)}
                value={raw}
                disabled={disabled}
                onChange={(next) => {
                  if (!next || next === String(p.value ?? '') || sending.current) return;
                  try {
                    const value = validatedValue(p, next);
                    setRaw(next);
                    void save(value);
                  } catch (cause) {
                    setError(errorMessage(cause));
                  }
                }}
                options={[
                  { value: '', label: '请选择', disabled: true },
                  ...p.values.map((v) => ({
                    value: String(v.value),
                    label: choiceLabel(p, v.description),
                  })),
                ]}
              />
            ) : (
              <input
                aria-label={propLabel(p)}
                type={numeric ? 'number' : 'text'}
                min={numeric ? p.range?.[0] : undefined}
                max={numeric ? p.range?.[1] : undefined}
                step={numeric ? p.range?.[2] || 'any' : undefined}
                value={raw}
                disabled={disabled}
                onChange={(e) => {
                  setRaw(e.target.value);
                  dirty.current = true;
                }}
              />
            )}
            {!p.values && (
              <button
                className="button small secondary"
                disabled={disabled}
                onClick={() => {
                  try {
                    void save(validatedValue(p, raw));
                  } catch (cause) {
                    setError(errorMessage(cause));
                  }
                }}
              >
                设置
              </button>
            )}
          </>
        )}
      </div>
      {error && (
        <small className="inline-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}

export function ActionControl({
  device: d,
  action: a,
  disabled,
  onAction,
}: {
  device: Device;
  action: ActionView;
  disabled: boolean;
  onAction: (d: Device, a: ActionView, input: unknown[]) => void;
}) {
  const [values, setValues] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  if (isReadOnlyAction(a, d.properties)) return <p className="drawer-empty-text">设备读数只读。</p>;
  return (
    <div className="action-control">
      <h4>{a.description || a.name}</h4>
      {a.in.map((piid) => {
        const p = d.properties.find((p) => p.siid === a.siid && p.piid === piid);
        return (
          <label key={piid}>
            <span>{p ? propLabel(p) : `参数 ${piid}`}</span>
            {p?.values ? (
              <Select
                label={propLabel(p)}
                value={values[piid] ?? ''}
                onChange={(value) => setValues({ ...values, [piid]: value })}
                options={[
                  { value: '', label: '请选择' },
                  ...p.values.map((v) => ({
                    value: String(v.value),
                    label: choiceLabel(p, v.description),
                  })),
                ]}
              />
            ) : p?.format === 'bool' ? (
              <Select
                label={propLabel(p)}
                value={values[piid] ?? ''}
                onChange={(value) => setValues({ ...values, [piid]: value })}
                options={[
                  { value: '', label: '请选择' },
                  { value: 'true', label: '开启' },
                  { value: 'false', label: '关闭' },
                ]}
              />
            ) : (
              <input
                type={p?.format === 'string' ? 'text' : 'number'}
                value={values[piid] ?? ''}
                onChange={(e) => setValues({ ...values, [piid]: e.target.value })}
              />
            )}
          </label>
        );
      })}
      <button
        className="button secondary small"
        disabled={
          disabled ||
          a.in.some((id) => !d.properties.some((p) => p.siid === a.siid && p.piid === id))
        }
        onClick={() => {
          try {
            const input = a.in.map((id) => {
              const p = d.properties.find((p) => p.siid === a.siid && p.piid === id)!;
              if (values[id] === undefined || values[id] === '') throw new Error('请填写全部参数');
              return validatedValue(p, values[id]);
            });
            setError('');
            onAction(d, a, input);
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        <ArrowUpRight size={14} />
        执行操作
      </button>
      {error && <p className="inline-error">{error}</p>}
      {a.in.some((id) => !d.properties.some((p) => p.siid === a.siid && p.piid === id)) && (
        <small>参数定义不可用，暂无法执行。</small>
      )}
    </div>
  );
}
