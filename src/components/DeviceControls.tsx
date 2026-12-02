import { DeviceDiagnostics } from './DeviceDiagnostics';
import { DeviceHistory } from './DeviceHistory';
import { VacuumSummary } from '../features/vacuum/VacuumSummary';
import {
  AlertCircle,
  ArrowLeft,
  Droplets,
  Minus,
  Plus,
  Pause,
  Square,
  RefreshCw,
  Snowflake,
  WifiOff,
  Wind,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ActionView, Device, PropertyView, Snapshot } from '../../shared/types';
import {
  canEditProperty,
  isReadOnlyAction,
  isPrimaryAction,
  isPrimaryControl,
  isReadOnlyTelemetry,
} from '../../shared/control-policy';
import { displayUnit, formatValue, number, propLabel } from '../lib/device';
import { ActionControl, PropertyEditor } from './PropertyEditor';
import { ordered, moveBefore } from '../../shared/device-ui';
import { OrderButtons } from './OrderButtons';
import { KindIcon } from './ui';
import { WASHER_DRAFT_KEYS, WasherDraft } from './WasherDraft';
import { SpeakerControls } from './SpeakerControls';
import { WasherRunningNotice } from './WasherRunningNotice';
import { useWasherSync } from '../hooks/useWasherSync';
import { washerRuntime } from '../../shared/washer-state';
import {
  cameraPropertyView,
  isCameraPrimaryControl,
  isCameraStreamAction,
} from '../../shared/camera';
import { CameraControls } from './CameraControls';
import { choiceLabel } from '../../shared/property-labels';
import { specStatusText } from '../../shared/spec-status';

export function DeviceControls({
  device: d,
  loading,
  busy,
  mode,
  onBack,
  onRefresh,
  onWrite,
  onAction,
  onWasher,
  onVoice,
  controlOrder,
  onControlOrder,
  cameraPreview = true,
}: {
  device: Device;
  loading: boolean;
  busy: boolean;
  mode: Snapshot['mode'];
  onBack?: () => void;
  onRefresh: () => void;
  onWrite: (d: Device, p: PropertyView, v: unknown) => Promise<boolean>;
  controlOrder: string[];
  onControlOrder: (ids: string[]) => void;
  cameraPreview?: boolean;
  onAction: (d: Device, a: ActionView, input: unknown[]) => void;
  onWasher: (d: Device, draft: Record<string, unknown>) => void;
  onVoice: (d: Device, text: string) => Promise<boolean>;
}) {
  const [sorting, setSorting] = useState(false);
  const [dragged, setDragged] = useState('');
  useEffect(() => {
    setSorting(false);
    setDragged('');
  }, [d.did]);
  const specialWasher = d.model === 'mibx2.washer.t19';
  const writable = ordered(
    d.properties.filter(
      (p) => canEditProperty(p) && !(specialWasher && WASHER_DRAFT_KEYS.includes(p.key)),
    ),
    controlOrder,
    (p) => p.key,
  );
  const primaryControl = (property: PropertyView) =>
    d.kind === 'camera' ? isCameraPrimaryControl(d, property) : isPrimaryControl(property);
  const primary = writable.filter(primaryControl);
  const other = writable.filter((p) => !primaryControl(p));
  const readable = d.properties.filter((p) => p.access.includes('read'));
  const actions = d.actions.filter(
    (a) =>
      !(specialWasher && a.siid === 2 && a.aiid === 1) &&
      !(d.kind === 'camera' && isCameraStreamAction(a)) &&
      !isReadOnlyAction(a, d.properties),
  );
  const primaryActions = actions.filter((a) => isPrimaryAction(d.kind, a));
  const otherActions = actions.filter((a) => !isPrimaryAction(d.kind, a));
  const disabled = !d.online || busy || loading || sorting;
  const now = useWasherSync(d, disabled);
  const washer = d.kind === 'washer' ? washerRuntime(d, now) : null;
  const washerActive = !!(
    washer &&
    !washer.stateStale &&
    (washer.running || washer.paused || washer.reserved)
  );
  const washerDraft = specialWasher && (
    <WasherDraft
      device={d}
      disabled={disabled || washerActive}
      onStart={(draft) => onWasher(d, draft)}
    />
  );
  const washerActions = d.kind === 'washer' ? primaryActions.filter((a) => a.in.length === 0) : [];
  const remainingActions = primaryActions.filter((a) => !washerActions.includes(a));
  const ExtraSettings = d.kind === 'camera' ? 'div' : 'details';

  function saveGroupOrder(items: PropertyView[], ids: string[]) {
    const members = new Set(items.map((p) => p.key));
    let index = 0;
    onControlOrder(writable.map((p) => (members.has(p.key) ? ids[index++] : p.key)));
  }

  function propertyControls(items: PropertyView[]) {
    return items.map((p, i) => {
      let view = cameraPropertyView(d, p);
      if (d.kind === 'purifier' && /^(fan-level|fan-speed|speed-level)$/.test(p.name)) {
        view = {
          ...view,
          description: p.values?.some((choice) => /\d+\s*-\s*\d+/.test(choice.description))
            ? '风速范围'
            : '风机档位',
        };
      }
      return (
        <div
          key={p.key}
          className={`writable-property ${sorting ? 'sorting' : ''} ${dragged === p.key ? 'dragging' : ''}`}
          draggable={sorting && !busy}
          onDragStart={(e) => {
            setDragged(p.key);
            e.dataTransfer.setData('text/plain', p.key);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            if (sorting && items.some((p) => p.key === dragged) && !busy) e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (sorting && dragged && !busy)
              saveGroupOrder(
                items,
                moveBefore(
                  items.map((p) => p.key),
                  dragged,
                  p.key,
                ),
              );
            setDragged('');
          }}
          onDragEnd={() => setDragged('')}
        >
          {sorting && (
            <OrderButtons
              name={propLabel(view)}
              index={i}
              count={items.length}
              disabled={busy}
              onMove={(offset) => {
                const ids = items.map((p) => p.key);
                [ids[i], ids[i + offset]] = [ids[i + offset], ids[i]];
                saveGroupOrder(items, ids);
              }}
            />
          )}
          <label>
            {propLabel(view)}
            <small>{p.unit && p.unit !== 'none' ? displayUnit(p.unit) : ''}</small>
          </label>
          <PropertyEditor
            key={d.did}
            property={view}
            disabled={disabled || !/^(bool|string|u?int(8|16|32)|float|double)$/.test(p.format)}
            onSave={(v) => onWrite(d, p, v)}
          />
        </div>
      );
    });
  }
  return (
    <section className="device-controls">
      {onBack && (
        <button className="text-button back-button" onClick={onBack}>
          <ArrowLeft size={14} />
          房间设备
        </button>
      )}
      {washer && <WasherRunningNotice device={d} now={now} />}
      <div className="control-device-title">
        <span className={`device-symbol big ${d.kind}`}>
          <KindIcon kind={d.kind} device={d} />
        </span>
        <div>
          <h3>{d.name}</h3>
          <p>
            <span className={`status-dot ${!d.online ? 'muted' : ''}`} />
            {d.online ? '在线' : '离线'}
            {mode === 'demo' && ' · 模拟设备'}
          </p>
        </div>
        <button
          className={`icon-button ${loading ? 'spinning' : ''}`}
          aria-label="刷新设备属性"
          disabled={loading || busy}
          onClick={onRefresh}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="control-device-separator" aria-hidden="true" />
      {d.kind === 'camera' && cameraPreview && <CameraControls device={d} disabled={disabled} />}
      {d.kind === 'vacuum' && <VacuumSummary device={d} />}
      {d.kind === 'climate' && (
        <ClimateControl
          device={d}
          disabled={!d.online || busy || loading || sorting}
          onWrite={onWrite}
        />
      )}{' '}
      {loading && (
        <div className="loading-line">
          <span className="loader" />
          读取设备能力与最新状态…
        </div>
      )}
      {!d.online && (
        <p className="device-warning">
          <WifiOff size={15} />
          设备离线，暂时无法操作
        </p>
      )}
      {(!d.specLoaded || d.specIssue) && !loading && (
        <div className="device-warning">
          <AlertCircle size={15} />
          {specStatusText(d.specIssue)}
        </div>
      )}
      {washerDraft &&
        (washerActive ? (
          <details className="washer-plan-details">
            <summary>查看洗涤计划</summary>
            {washerDraft}
          </details>
        ) : (
          washerDraft
        ))}{' '}
      {writable.length > 0 && (
        <>
          <div className="control-section-heading">
            <h4>控制设备</h4>
            <button
              className="order-toggle"
              disabled={busy || loading}
              onClick={() => setSorting(!sorting)}
            >
              {sorting ? '完成排序' : '调整顺序'}
            </button>
          </div>
          {sorting && <p className="order-hint">拖动控制项，或用上下箭头调整。顺序自动保存。</p>}
          {propertyControls(primary)}
        </>
      )}
      {d.kind !== 'speaker' && primaryActions.length > 0 && (
        <>
          <div className="control-section-heading">
            <h4>设备操作</h4>
          </div>
          {washerActions.length > 0 && (
            <div className="washer-operation-row">
              {washerActions.map((action) => {
                const pause = action.name === 'pause';
                const Icon = pause ? Pause : Square;
                return (
                  <button
                    key={`${action.siid}.${action.aiid}`}
                    type="button"
                    className={`button secondary ${pause ? '' : 'washer-stop'}`}
                    disabled={disabled}
                    onClick={() => onAction(d, action, [])}
                  >
                    <Icon size={16} />
                    {pause ? '暂停' : '停止运行'}
                  </button>
                );
              })}
            </div>
          )}
          {remainingActions.map((action) => (
            <ActionControl
              key={`${action.siid}.${action.aiid}`}
              device={d}
              action={action}
              disabled={disabled}
              onAction={onAction}
            />
          ))}
        </>
      )}
      {d.kind === 'speaker' && (
        <SpeakerControls
          device={d}
          disabled={disabled}
          onAction={onAction}
          onVoice={onVoice}
          voice={false}
        />
      )}
      <ExtraSettings key={d.did} className="device-status-details other-functions">
        {d.kind !== 'camera' && (
          <summary>
            其他功能
            <span>
              {other.length + otherActions.length} 项设置 · {readable.length} 项读数
            </span>
          </summary>
        )}
        {other.length > 0 && (
          <>
            <div className="control-section-heading">
              <h4>更多设置</h4>
            </div>
            {propertyControls(other)}
          </>
        )}
        {otherActions.length > 0 && (
          <>
            <div className="control-section-heading">
              <h4>更多操作</h4>
            </div>
            {otherActions.map((action) => (
              <ActionControl
                key={`${action.siid}.${action.aiid}`}
                device={d}
                action={action}
                disabled={disabled}
                onAction={onAction}
              />
            ))}
          </>
        )}
        <div className="control-section-heading">
          <h4>设备状态</h4>
          <span>只读</span>
        </div>
        {readable.map((p) => (
          <div key={p.key} className="property-status">
            <span>
              {propLabel(cameraPropertyView(d, p))}
              {isReadOnlyTelemetry(p) && <small> · 只读</small>}
            </span>
            <b className={p.status === 'ok' ? '' : 'unavailable'}>
              {formatValue(cameraPropertyView(d, p))}
              {p.status === 'stale' && <small>缓存</small>}
            </b>
          </div>
        ))}
        {!readable.length && !loading && <p className="drawer-empty-text">暂无可读取的属性。</p>}
      </ExtraSettings>
      <p className="drawer-footnote">
        点按开关、选择选项或松开滑块即可设置。执行设备动作前会显示确认提示。
      </p>
      <DeviceDiagnostics key={`diagnostics:${d.did}`} did={d.did} />
      <DeviceHistory key={`history:${mode}:${d.homeId}:${d.did}`} device={d} mode={mode} />
    </section>
  );
}

export function ClimateControl({
  device: d,
  disabled,
  onWrite,
}: {
  device: Device;
  disabled: boolean;
  onWrite: (d: Device, p: PropertyView, value: unknown) => void;
}) {
  const p = d.properties.find(
    (p) =>
      /target-temperature|设定温度|目标温度/.test(p.name + ' ' + p.description) &&
      p.access.includes('write'),
  );
  if (!p) return null;
  const value = p.status === 'ok' ? number(p.value) : null;
  const min = p.range?.[0],
    max = p.range?.[1],
    step = p.range?.[2] || 1;
  const mode = d.properties.find(
    (p) => /^(mode)$/.test(p.name) && p.values && p.access.includes('write'),
  );
  return (
    <div className="climate-feature">
      <div className="climate-temperature">
        <button
          className="temperature-step"
          aria-label="降低设定温度"
          disabled={disabled || value === null || min === undefined || value - step < min}
          onClick={() => value !== null && onWrite(d, p, Number((value - step).toFixed(3)))}
        >
          <Minus size={19} />
        </button>
        <span>
          <strong>{value === null ? '—' : value.toFixed(1)}</strong>
          <small>{displayUnit(p.unit)}</small>
        </span>
        <button
          className="temperature-step"
          aria-label="提高设定温度"
          disabled={disabled || value === null || max === undefined || value + step > max}
          onClick={() => value !== null && onWrite(d, p, Number((value + step).toFixed(3)))}
        >
          <Plus size={19} />
        </button>
      </div>
      <p>
        {propLabel(p)}
        <span>点按即可调整</span>
      </p>
      {mode && (
        <div className="climate-modes">
          {mode.values!.map((v) => (
            <button
              key={v.value}
              disabled={disabled}
              className={mode.status === 'ok' && mode.value === v.value ? 'selected' : ''}
              onClick={() => onWrite(d, mode, v.value)}
            >
              {/制冷/.test(choiceLabel(mode, v.description)) ? (
                <Snowflake size={16} />
              ) : /除湿/.test(choiceLabel(mode, v.description)) ? (
                <Droplets size={16} />
              ) : (
                <Wind size={16} />
              )}
              <span>{choiceLabel(mode, v.description)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
