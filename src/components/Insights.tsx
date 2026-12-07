import { Clock } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import type { Device, HistoryPoint } from '../../shared/types';
import { Select } from './Select';
import { Empty, SectionHeading } from './ui';
import { energyChartRange, energyChartScale, energyChartTicks } from '../lib/energy-chart';

export function HistoryPanel({
  title,
  history,
  busy,
  days,
  onDays,
  devices,
  pattern,
  tools,
  gapMs = 15 * 60_000,
  series,
  price,
  pointCost,
}: {
  title: string;
  history: HistoryPoint[];
  busy: boolean;
  days: number;
  onDays: (n: number) => void;
  devices: Device[];
  pattern: RegExp;
  tools?: ReactNode;
  gapMs?: number;
  series?: { did: string; key: string; label: string; unit: string }[];
  price?: number;
  pointCost?: (point: HistoryPoint) => number | null;
}) {
  const now = Date.now();
  const { start, end } = energyChartRange(days, now);
  const fillId = useId();
  const records = history.filter(
    (p) => Number.isFinite(p.at) && Number.isFinite(p.value) && p.at >= start && p.at <= now,
  );
  const names: Record<string, [string, string]> = {
    temperature: ['温度', '°C'],
    humidity: ['湿度', '%'],
    'pm2.5': ['PM2.5', 'μg/m³'],
    co2: ['二氧化碳', 'ppm'],
    tvoc: ['TVOC', 'mg/m³'],
    formaldehyde: ['甲醛', 'mg/m³'],
    power: ['功率', 'W'],
    'energy-day': ['每日用电', '度'],
  };
  const available =
    series ??
    Array.from(
      new Map(
        records
          .filter((p) => pattern.test(p.key))
          .map((p) => {
            const d = devices.find((d) => d.did === p.did);
            const info = names[p.key] || ['累计用电', 'kWh'];
            return [
              p.did + '|' + p.key,
              { did: p.did, key: p.key, label: `${d?.name || p.did} · ${info[0]}`, unit: info[1] },
            ];
          }),
      ).values(),
    );
  const [selected, setSelected] = useState('');
  const [hover, setHover] = useState<HistoryPoint | null>(null);
  const selectedKey = available.some((item) => item.did + '|' + item.key === selected)
    ? selected
    : available[0]
      ? available[0].did + '|' + available[0].key
      : '';
  const points = records
    .filter((p) => p.did + '|' + p.key === selectedKey)
    .sort((a, b) => a.at - b.at);
  const chosen = available.find((k) => k.did + '|' + k.key === selectedKey);
  const min = points.length ? Math.min(...points.map((p) => p.value)) : 0,
    max = points.length ? Math.max(...points.map((p) => p.value)) : 0;
  const scale = energyChartScale(points.map((point) => point.value));
  const x = (at: number) => 64 + ((at - start) / (end - start)) * 808;
  const y = (value: number) => 250 - (value / scale.max) * 210;
  const hovered =
    hover &&
    points.find(
      (point) => point.at === hover.at && point.did === hover.did && point.key === hover.key,
    );
  const ticks = energyChartTicks(days, start, end);
  const format = (value: number, digits = 3) =>
    Number(value.toFixed(digits)).toLocaleString('zh-CN', { maximumFractionDigits: digits });
  const shortDate = (at: number) =>
    new Date(at).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  const segments: HistoryPoint[][] = [];
  for (const point of points) {
    const last = segments.at(-1);
    if (!last || point.at - last[last.length - 1].at > gapMs) segments.push([point]);
    else last.push(point);
  }
  return (
    <section className="panel history-panel energy-history-panel" aria-busy={busy}>
      <SectionHeading title={title}>
        {tools}
        <div className="segmented-control">
          {[7, 30].map((d) => (
            <button key={d} className={days === d ? 'selected' : ''} onClick={() => onDays(d)}>
              {d === 1 ? '今天' : `${d} 天`}
            </button>
          ))}
        </div>
      </SectionHeading>
      {available.length > 0 && (
        <label className="history-select">
          <Select
            label="选择历史属性"
            value={selectedKey}
            onChange={(key) => {
              setSelected(key);
              setHover(null);
            }}
            options={available.map((k) => ({ value: k.did + '|' + k.key, label: k.label }))}
          />
          <span>
            {points.length} 条记录 · {chosen?.unit}
          </span>
        </label>
      )}
      <p className="energy-history-range">
        {shortDate(start)} 00:00 — {shortDate(end)} 23:59
        {busy && points.length ? ' · 正在更新…' : ''}
      </p>
      {busy && !points.length ? (
        <div className="history-loading">
          <span className="loader" />
          正在读取历史记录…
        </div>
      ) : points.length ? (
        <>
          <div className="energy-history-chart-wrap">
            <svg
              viewBox="0 0 900 304"
              className="history-chart"
              role="group"
              tabIndex={0}
              aria-label={`${chosen?.label}趋势，共${points.length}条记录，最低${min}，最高${max}`}
              onMouseMove={(event) => {
                const bounds = event.currentTarget.getBoundingClientRect();
                const at =
                  start +
                  ((((event.clientX - bounds.left) / bounds.width) * 900 - 64) / 808) *
                    (end - start);
                let low = 0,
                  high = points.length - 1;
                while (low < high) {
                  const middle = Math.floor((low + high) / 2);
                  if (points[middle].at < at) low = middle + 1;
                  else high = middle;
                }
                const previous = points[Math.max(0, low - 1)];
                setHover(
                  Math.abs(previous.at - at) < Math.abs(points[low].at - at)
                    ? previous
                    : points[low],
                );
              }}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(points[0])}
              onBlur={() => setHover(null)}
              onKeyDown={(event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key))
                  return;
                event.preventDefault();
                if (event.key === 'Escape') {
                  setHover(null);
                  return;
                }
                const index = hovered ? points.indexOf(hovered) : 0;
                setHover(
                  points[
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? points.length - 1
                        : Math.max(
                            0,
                            Math.min(
                              points.length - 1,
                              index + (event.key === 'ArrowRight' ? 1 : -1),
                            ),
                          )
                  ],
                );
              }}
            >
              <defs>
                <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#14b8d4" stopOpacity=".20" />
                  <stop offset="100%" stopColor="#14b8d4" stopOpacity="0" />
                </linearGradient>
              </defs>
              {scale.ticks.map((value) => (
                <g key={value}>
                  <line
                    x1="64"
                    x2="872"
                    y1={y(value)}
                    y2={y(value)}
                    stroke="#eaf0f5"
                    strokeDasharray="4 5"
                  />
                  <text x="51" y={y(value) + 4} textAnchor="end">
                    {format(value, scale.digits)}
                  </text>
                </g>
              ))}
              <text x="64" y="22">
                {chosen?.unit}
              </text>
              {segments
                .filter((segment) => segment.length > 1)
                .map((segment, i) => {
                  const path = segment.map((p) => `${x(p.at)},${y(p.value)}`).join(' ');
                  return (
                    <g key={i}>
                      <polygon
                        points={`${path} ${x(segment[segment.length - 1].at)},250 ${x(segment[0].at)},250`}
                        fill={`url(#${fillId})`}
                      />
                      <polyline
                        points={path}
                        fill="none"
                        stroke="#14b8d4"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </g>
                  );
                })}
              {points.map((p, i) => (
                <circle key={p.at + '-' + i} cx={x(p.at)} cy={y(p.value)} r="3" fill="#14b8d4" />
              ))}
              {hovered && (
                <g className="energy-history-cursor">
                  <line
                    x1={x(hovered.at)}
                    x2={x(hovered.at)}
                    y1="32"
                    y2="250"
                    stroke="#14b8d4"
                    strokeDasharray="3 4"
                  />
                  <circle
                    cx={x(hovered.at)}
                    cy={y(hovered.value)}
                    r="6"
                    fill="#14b8d4"
                    stroke="white"
                    strokeWidth="3"
                  />
                </g>
              )}
              {ticks.map((at, index) => (
                <text
                  key={at}
                  x={x(at)}
                  y="278"
                  textAnchor={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle'}
                >
                  {days === 1
                    ? new Date(at).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : index === ticks.length - 1
                      ? '23:59'
                      : shortDate(at)}
                </text>
              ))}
            </svg>
            {hovered && (
              <div
                className="energy-history-tooltip"
                role="tooltip"
                style={{
                  left: `${Math.max(19, Math.min(81, x(hovered.at) / 9))}%`,
                  top: `${Math.max(30, (y(hovered.value) / 304) * 100)}%`,
                }}
              >
                <span>{chosen?.label}</span>
                <time>
                  {new Date(hovered.at).toLocaleDateString('zh-CN')}
                  {hovered.key === 'energy-day'
                    ? ' · 日用电统计'
                    : ` · ${new Date(hovered.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`}
                </time>
                <strong>
                  {format(hovered.value)}
                  <small>{chosen?.unit}</small>
                </strong>
                {hovered.key === 'energy-day' &&
                  (pointCost !== undefined || price !== undefined) && (
                    <b>
                      估算电费{' '}
                      <em>
                        {pointCost
                          ? pointCost(hovered) === null
                            ? '—'
                            : format(pointCost(hovered)!, 2)
                          : format(hovered.value * price!, 2)}
                      </em>{' '}
                      元
                    </b>
                  )}
                <small>
                  {hovered.source === 'local'
                    ? '本地采样 · 仅覆盖已记录时段'
                    : hovered.key === 'energy-day'
                      ? '云端日统计 · 今日数据截至最近同步'
                      : '设备云端记录'}
                </small>
              </div>
            )}
          </div>
          <p className="data-footnote">
            {gapMs > 86400000
              ? '每日用电单位为度，仅连接相邻有记录日期；缺失日期保留空白。'
              : '曲线仅连接间隔不超过 15 分钟的记录；未采样时段保留空白。'}
          </p>
        </>
      ) : (
        <Empty
          icon={Clock}
          title={
            chosen
              ? `${chosen.label.split(' · ')[0]}暂无${chosen.unit === '度' ? '用电' : '功率'}记录`
              : '还没有历史记录'
          }
          body="该设备在所选日期范围内尚未返回记录，可切换其他设备或日期查看。"
        />
      )}
    </section>
  );
}
