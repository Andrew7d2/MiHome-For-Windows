import { ChevronRight, Droplets, Thermometer, Wind } from 'lucide-react';
import {
  dedicatedTemperatureSensors,
  ENVIRONMENT_METRICS,
  environmentMetric,
  environmentReadings,
  formatEnvironmentValue,
  type EnvironmentKey,
  type EnvironmentReading,
} from '../../shared/environment';
import type { Device } from '../../shared/types';
import { Empty, SectionHeading } from './ui';
import './environment.css';

function Reading({ reading, metric }: { reading?: EnvironmentReading; metric: EnvironmentKey }) {
  const info = ENVIRONMENT_METRICS[metric];
  return (
    <div className="environment-reading">
      <span title={metric === 'dust' ? '设备原始读数，未提供单位' : undefined}>{info.label}</span>
      <strong>
        {reading ? formatEnvironmentValue(reading.value, metric) : '—'}
        <small>{info.unit}</small>
      </strong>
      <small className="environment-reading-time">
        {reading
          ? new Date(reading.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
          : '暂不可读'}
      </small>
    </div>
  );
}

export function EnvironmentOverview({
  devices,
  onOpen,
}: {
  devices: Device[];
  onOpen?: (device: Device) => Promise<void> | void;
}) {
  const sensors = dedicatedTemperatureSensors(devices);
  const readings = environmentReadings(devices);
  const airKeys: EnvironmentKey[] = ['pm2.5', 'dust', 'co2', 'formaldehyde', 'tvoc'];
  const airDevices = devices.filter((device) =>
    device.properties.some((property) => airKeys.includes(environmentMetric(device, property)!)),
  );
  const find = (device: Device, key: EnvironmentKey) =>
    readings.find((reading) => reading.device.did === device.did && reading.key === key);
  const heading = (device: Device, air = false) => (
    <div className="environment-device-heading">
      <span className={`environment-device-icon ${air ? 'air' : ''}`}>
        {air ? <Wind size={22} /> : <Thermometer size={22} />}
      </span>
      <div>
        <h3>{device.name}</h3>
        <p>
          {device.roomName || '未分房间'} · {device.online ? '在线' : '离线'}
        </p>
      </div>
      {onOpen && (
        <button
          type="button"
          className="environment-device-open icon-btn"
          aria-label={`查看${device.name}`}
          onClick={() => void onOpen(device)}
        >
          <ChevronRight size={18} />
        </button>
      )}
    </div>
  );
  return (
    <div className="environment-overview">
      <section aria-label="温湿度传感器读数">
        <SectionHeading title="温湿度" subtitle="各传感器独立显示，读数直接来自设备" />
        {sensors.length ? (
          <div className="environment-sensor-grid">
            {sensors.map((device) => (
              <article key={device.did} className="environment-device-card">
                {heading(device)}
                <div className="environment-sensor-values">
                  <span className="environment-measurement-icon warm">
                    <Thermometer size={19} />
                  </span>
                  <Reading metric="temperature" reading={find(device, 'temperature')} />
                  <span className="environment-measurement-icon cool">
                    <Droplets size={19} />
                  </span>
                  <Reading metric="humidity" reading={find(device, 'humidity')} />
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="panel">
            <Empty
              icon={Thermometer}
              title="暂无温湿度传感器"
              body="设备提供温度或湿度属性后，会在这里独立显示。"
            />
          </div>
        )}
      </section>
      <section aria-label="空气质量读数">
        <SectionHeading title="空气质量" subtitle="查看净化器与空气检测仪返回的实测数据" />
        {airDevices.length ? (
          <div className="environment-air-grid">
            {airDevices.map((device) => (
              <article key={device.did} className="environment-device-card environment-air-card">
                {heading(device, true)}
                <div className="environment-air-values">
                  {airKeys
                    .filter((key) =>
                      device.properties.some(
                        (property) => environmentMetric(device, property) === key,
                      ),
                    )
                    .map((key) => (
                      <Reading key={key} metric={key} reading={find(device, key)} />
                    ))}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="panel">
            <Empty
              icon={Wind}
              title="暂无空气质量读数"
              body="支持 PM2.5、CO₂、甲醛或 TVOC 的设备会显示在这里。"
            />
          </div>
        )}
      </section>
    </div>
  );
}
