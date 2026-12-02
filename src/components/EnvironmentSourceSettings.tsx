import type { Settings, Snapshot } from '../../shared/types';
import {
  environmentMetric,
  isAirMonitor,
  environmentValue,
  ENVIRONMENT_METRICS,
  formatEnvironmentValue,
} from '../../shared/environment';
import { orderScope } from '../../shared/device-ui';
import { Select } from './Select';

export function EnvironmentSourceSettings({
  snapshot,
  draft,
  onChange,
}: {
  snapshot: Snapshot;
  draft: Settings;
  onChange: (value: Settings['environmentSources']) => void;
}) {
  const scope = orderScope(snapshot);
  const sources = draft.environmentSources[scope] ?? { temperature: '', humidity: '' };
  return (
    <section className="environment-source-settings" aria-label="顶部温湿度">
      <h3>顶部温湿度</h3>
      <p className="settings-section-hint">按当前账号和家庭保存，可分别选择温度与湿度设备。</p>
      {(['temperature', 'humidity'] as const).map((key) => {
        const options = snapshot.devices.flatMap((device) =>
          device.properties
            .filter((p) => environmentMetric(device, p) === key)
            .map((p) => {
              const value = p.status === 'unavailable' ? null : environmentValue(p, key);
              return {
                value: JSON.stringify([device.did, p.key]),
                label: `${device.name} · ${value === null ? '暂不可读' : formatEnvironmentValue(value, key) + ENVIRONMENT_METRICS[key].unit}${p.status === 'stale' ? ' · 上次读数' : ''}`,
              };
            }),
        );
        const excluded = snapshot.devices.some(
          (device) =>
            isAirMonitor(device) &&
            device.properties.some((p) => sources[key] === JSON.stringify([device.did, p.key])),
        );
        if (sources[key] && !excluded && !options.some((option) => option.value === sources[key]))
          options.push({ value: sources[key], label: '已选设备暂未同步' });
        return (
          <div className="settings-field" key={key}>
            <div>
              <label htmlFor={`header-${key}`}>顶部{ENVIRONMENT_METRICS[key].label}来源</label>
            </div>
            <Select
              id={`header-${key}`}
              label={`顶部${ENVIRONMENT_METRICS[key].label}来源`}
              value={excluded ? '' : sources[key]}
              options={[{ value: '', label: '自动选择温湿度传感器' }, ...options]}
              onChange={(value) =>
                onChange({ ...draft.environmentSources, [scope]: { ...sources, [key]: value } })
              }
            />
          </div>
        );
      })}
    </section>
  );
}
