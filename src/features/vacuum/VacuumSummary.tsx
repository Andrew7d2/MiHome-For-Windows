import type { Device } from '../../../shared/types';
import { formatValue } from '../../lib/device';

export function VacuumSummary({ device }: { device: Device }) {
  const rows = [
    ['状态', /^(status|state|work-status|cleaning-state)$/],
    ['电量', /^(battery-level|battery-percentage|battery)$/],
    ['本次面积', /^(cleaning-area|clean-area|sweep-area)$/],
    ['本次时长', /^(cleaning-time|clean-time|sweep-time)$/],
  ] as const;
  return (
    <div className="vacuum-summary" aria-label="清扫状态">
      {rows.map(([label, pattern]) => {
        const property = device.properties.find(
          (property) => pattern.test(property.name) && property.access.includes('read'),
        );
        return (
          <div key={label}>
            <span>{label}</span>
            <strong>{property ? formatValue(property) : '暂不可读'}</strong>
            {property?.status === 'stale' && <small>上次读数</small>}
          </div>
        );
      })}
    </div>
  );
}
