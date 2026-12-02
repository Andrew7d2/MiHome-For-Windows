import { Clock } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import {
  ENVIRONMENT_METRICS,
  environmentReadings,
  environmentSeries,
  formatEnvironmentValue,
  type EnvironmentKey,
} from '../../shared/environment';
import type { Device, HistoryPoint } from '../../shared/types';
import { Empty, SectionHeading } from './ui';
import { Select } from './Select';
import './environment.css';

const COLORS = ['#7c64ec', '#3385ed', '#09ac86', '#ed9b3e', '#d66eae', '#56a6b0'];

export function EnvironmentTrends({
  devices,
  history,
  busy,
  days,
  onDays,
}: {
  devices: Device[];
  history: HistoryPoint[];
  busy: boolean;
  days: number;
  onDays: (days: number) => void;
}) {
  const [metric, setMetric] = useState<EnvironmentKey>('temperature');
  const [hidden, setHidden] = useState<string[]>([]);
  const [hover, setHover] = useState<{ did: string; at: number } | null>(null);
  const tooltipId = useId();
  // 移动指针复用已计算的历史窗口。
  const minute = Math.floor(Date.now() / 60_000);
  const now = useMemo(() => Date.now(), [devices, history, days, minute]);
  const start = now - days * 86_400_000;
  const info = ENVIRONMENT_METRICS[metric];
  const series = useMemo(
    () => environmentSeries(devices, history, metric, start, now),
    [devices, history, metric, start, now],
  );
  const readings = useMemo(
    () => environmentReadings(devices, now).filter((reading) => reading.key === metric),
    [devices, now, metric],
  );
  const listed = useMemo(
    () =>
      devices.filter(
        (device) =>
          series.some((line) => line.device.did === device.did) ||
          readings.some((reading) => reading.device.did === device.did),
      ),
    [devices, series, readings],
  );
  const visible = useMemo(
    () => series.filter((line) => !hidden.includes(line.device.did)),
    [series, hidden],
  );
  const chartPoints = useMemo(
    () =>
      visible
        .flatMap((line) => line.points.map((point) => ({ device: line.device, point })))
        .sort((a, b) => a.point.at - b.point.at || a.device.did.localeCompare(b.device.did)),
    [visible],
  );
  const hovered =
    hover &&
    chartPoints.find(({ device, point }) => device.did === hover.did && point.at === hover.at);
  const selectPoint = (item: (typeof chartPoints)[number]) =>
    setHover((old) =>
      old?.did === item.device.did && old.at === item.point.at
        ? old
        : { did: item.device.did, at: item.point.at },
    );
  const values = useMemo(
    () => visible.flatMap((line) => line.points.map((point) => point.value)),
    [visible],
  );
  const dataMin = values.length ? values.reduce((min, value) => Math.min(min, value), Infinity) : 0;
  const dataMax = values.length
    ? values.reduce((max, value) => Math.max(max, value), -Infinity)
    : 1;
  const pad = Math.max(
    (dataMax - dataMin) * 0.15,
    metric === 'temperature' || metric === 'humidity' ? 0.5 : 0.001,
  );
  const min = ['temperature', 'humidity'].includes(metric)
    ? dataMin - pad
    : Math.max(0, dataMin - pad);
  const max = dataMax + pad;
  const x = (at: number) => 34 + ((at - start) / (now - start)) * 810;
  const y = (value: number) => 242 - ((value - min) / (max - min)) * 200;
  const color = (did: string) =>
    COLORS[
      Math.max(
        0,
        listed.findIndex((device) => device.did === did),
      ) % COLORS.length
    ];
  const changeMetric = (key: string) => {
    setMetric(key as EnvironmentKey);
    setHidden([]);
    setHover(null);
  };
  return (
    <section className="panel environment-trends" aria-label="环境趋势">
      <SectionHeading title="环境趋势" subtitle="同一指标，多台设备一起看">
        <div className="segmented-control">
          {[1, 7, 30].map((count) => (
            <button
              key={count}
              type="button"
              className={days === count ? 'selected' : ''}
              onClick={() => {
                setHover(null);
                onDays(count);
              }}
            >
              {count === 1 ? '24 小时' : `${count} 天`}
            </button>
          ))}
        </div>
      </SectionHeading>
      <div className="environment-trends-toolbar">
        <div className="environment-chart-legend" aria-label="趋势设备">
          {listed.map((device) => {
            const current = readings.find((reading) => reading.device.did === device.did);
            const last = series.find((line) => line.device.did === device.did)?.points.at(-1);
            const value = current?.value ?? last?.value;
            const at = current?.at ?? last?.at;
            return (
              <button
                type="button"
                key={device.did}
                aria-pressed={!hidden.includes(device.did)}
                className={hidden.includes(device.did) ? 'is-hidden' : ''}
                onClick={() => {
                  setHover(null);
                  setHidden((old) =>
                    old.includes(device.did)
                      ? old.filter((did) => did !== device.did)
                      : [...old, device.did],
                  );
                }}
                title={
                  at
                    ? `${current && !current.stale ? '当前读数' : '最后记录'}：${new Date(at).toLocaleString('zh-CN')}，点击切换曲线`
                    : '点击切换曲线'
                }
              >
                <i style={{ background: color(device.did) }} />
                <span>
                  <b>
                    {device.roomName && device.roomName !== device.name
                      ? `${device.roomName} · `
                      : ''}
                    {device.name}
                  </b>
                  <strong>
                    {value === undefined ? '—' : formatEnvironmentValue(value, metric)}{' '}
                    <small>{info.unit}</small>
                  </strong>
                  {(!current || current.stale) && <small>最后记录</small>}
                </span>
              </button>
            );
          })}
        </div>
        <div className="environment-metric-select">
          <Select
            label="环境趋势指标"
            value={metric}
            onChange={changeMetric}
            options={Object.entries(ENVIRONMENT_METRICS).map(([value, metric]) => ({
              value,
              label: metric.label,
            }))}
          />
        </div>
      </div>
      {busy && (
        <div className="environment-chart-loading" role="status">
          <span className="loader" />
          正在更新历史记录…
        </div>
      )}
      {visible.length ? (
        <div className="environment-chart-wrap">
          <svg
            className="environment-chart"
            viewBox="0 0 920 286"
            role="group"
            tabIndex={0}
            aria-describedby={hovered ? tooltipId : undefined}
            aria-label={`${info.label}趋势，${visible.length}台设备，共${visible.reduce((sum, line) => sum + line.points.length, 0)}条真实记录`}
            onMouseMove={(event) => {
              const svg = event.currentTarget;
              const matrix = svg.getScreenCTM();
              if (!matrix) return;
              const cursor = svg.createSVGPoint();
              cursor.x = event.clientX;
              cursor.y = event.clientY;
              const position = cursor.matrixTransform(matrix.inverse());
              const at = start + ((position.x - 34) / 810) * (now - start);
              let nearest: (typeof chartPoints)[number] | undefined;
              let distance = Infinity;
              for (const line of visible) {
                let low = 0,
                  high = line.points.length - 1;
                while (low < high) {
                  const mid = Math.floor((low + high) / 2);
                  if (line.points[mid].at < at) low = mid + 1;
                  else high = mid;
                }
                for (const index of new Set([low, Math.max(0, low - 1)])) {
                  const point = line.points[index];
                  const delta =
                    (x(point.at) - position.x) ** 2 + (y(point.value) - position.y) ** 2;
                  if (delta < distance) {
                    distance = delta;
                    nearest = { device: line.device, point };
                  }
                }
              }
              if (nearest) selectPoint(nearest);
            }}
            onMouseLeave={() => setHover(null)}
            onFocus={() => {
              if (chartPoints[0]) selectPoint(chartPoints[0]);
            }}
            onBlur={() => setHover(null)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
              event.preventDefault();
              if (event.key === 'Escape') {
                setHover(null);
                return;
              }
              const index = hovered ? chartPoints.indexOf(hovered) : 0;
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? chartPoints.length - 1
                    : Math.max(
                        0,
                        Math.min(
                          chartPoints.length - 1,
                          index + (event.key === 'ArrowRight' ? 1 : -1),
                        ),
                      );
              if (chartPoints[next]) selectPoint(chartPoints[next]);
            }}
          >
            {[0, 1, 2, 3].map((tick) => {
              const value = min + ((max - min) * tick) / 3;
              return (
                <g key={tick}>
                  <line
                    x1="34"
                    x2="844"
                    y1={y(value)}
                    y2={y(value)}
                    stroke="#dfe8ec"
                    strokeDasharray="4 5"
                  />
                  <text x="858" y={y(value) + 4}>
                    {formatEnvironmentValue(value, metric)}
                  </text>
                </g>
              );
            })}
            {visible.map((line) => (
              <g key={line.device.did} data-device={line.device.did}>
                {line.segments
                  .filter((segment) => segment.length > 1)
                  .map((segment, i) => (
                    <polyline
                      key={i}
                      points={segment.map((point) => `${x(point.at)},${y(point.value)}`).join(' ')}
                      fill="none"
                      stroke={color(line.device.did)}
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                {line.points
                  .filter(
                    (_, i) =>
                      i % Math.max(1, Math.ceil(line.points.length / 120)) === 0 ||
                      i === line.points.length - 1,
                  )
                  .map((point) => (
                    <circle
                      key={point.at}
                      cx={x(point.at)}
                      cy={y(point.value)}
                      r={line.points.length > 60 ? 2 : 3.5}
                      fill={color(line.device.did)}
                    >
                      <title>
                        {line.device.name} · {new Date(point.at).toLocaleString('zh-CN')} ·{' '}
                        {formatEnvironmentValue(point.value, metric)} {info.unit}
                      </title>
                    </circle>
                  ))}
              </g>
            ))}
            {hovered && (
              <g className="environment-chart-cursor" pointerEvents="none">
                <line
                  x1={x(hovered.point.at)}
                  x2={x(hovered.point.at)}
                  y1="32"
                  y2="242"
                  stroke={color(hovered.device.did)}
                  strokeDasharray="3 4"
                />
                <path
                  d={`M${x(hovered.point.at) - 4},28 h8 l-4,6 Z`}
                  fill={color(hovered.device.did)}
                />
                <circle
                  cx={x(hovered.point.at)}
                  cy={y(hovered.point.value)}
                  r="6"
                  fill={color(hovered.device.did)}
                  stroke="white"
                  strokeWidth="2"
                />
              </g>
            )}
            {[0, 1, 2, 3, 4].map((tick) => {
              const at = start + ((now - start) * tick) / 4;
              return (
                <text
                  key={tick}
                  x={x(at)}
                  y="278"
                  textAnchor={tick === 0 ? 'start' : tick === 4 ? 'end' : 'middle'}
                >
                  {days === 1
                    ? new Date(at).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : new Date(at).toLocaleDateString('zh-CN', {
                        month: '2-digit',
                        day: '2-digit',
                      })}
                </text>
              );
            })}
            <text x="858" y="22">
              {info.unit}
            </text>
          </svg>
          {hovered && (
            <div
              className="environment-chart-tooltip"
              role="tooltip"
              id={tooltipId}
              style={{
                left: `${Math.max(18, Math.min(82, x(hovered.point.at) / 9.2))}%`,
                top: '12px',
              }}
            >
              <span>
                {hovered.device.roomName ? `${hovered.device.roomName} · ` : ''}
                {hovered.device.name}
              </span>
              <time>
                {new Date(hovered.point.at).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </time>
              <strong>
                {formatEnvironmentValue(hovered.point.value, metric)} <small>{info.unit}</small>
              </strong>
              <small>{hovered.point.source === 'local' ? '本地采样' : '设备云端记录'}</small>
            </div>
          )}
        </div>
      ) : !busy ? (
        <Empty
          icon={Clock}
          title={series.length ? '曲线已隐藏' : `暂无${info.label}历史记录`}
          body={
            series.length
              ? '点击上方设备名称显示曲线。'
              : '设备返回的云端记录和应用实际采样会显示在这里。'
          }
        />
      ) : null}
      <p className="data-footnote">
        不同颜色代表不同设备；未采样或间隔超过 15 分钟的时段保留空白。
      </p>
    </section>
  );
}
