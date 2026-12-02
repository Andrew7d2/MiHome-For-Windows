import { ChevronRight, PlugZap, Wallet, Zap } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { dayStart, energyDashboard, type EnergyDay } from '../../shared/energy';
import { moveBefore, ordered } from '../../shared/device-ui';
import type { DailyEnergyPoint, Device, HistoryPoint } from '../../shared/types';
import {
  tariffDescription,
  type ElectricityTariff,
  type PricedEnergyPoint,
} from '../../shared/tariff';
import { Empty, KindIcon, SectionHeading } from './ui';
import { OrderButtons } from './OrderButtons';
import './energy.css';

const amount = (value: number | null, digits = 2) =>
  value === null
    ? '—'
    : Number(value.toFixed(digits)).toLocaleString('zh-CN', { maximumFractionDigits: digits });
const dateLabel = (at: number, now: number) =>
  at === dayStart(now)
    ? '今天'
    : new Date(at).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });

export function EnergyDashboard({
  devices,
  history,
  daily,
  busy,
  price,
  tariff,
  scope,
  onOpen,
  order = [],
  onOrder,
  orderBusy = false,
  children,
}: {
  devices: Device[];
  history: HistoryPoint[];
  daily: DailyEnergyPoint[];
  busy: boolean;
  price: number;
  tariff?: ElectricityTariff;
  scope?: string;
  onOpen: (device: Device) => Promise<void>;
  order?: string[];
  onOrder?: (ids: string[]) => void;
  orderBusy?: boolean;
  children?: ReactNode;
}) {
  const now = Date.now();
  const data = energyDashboard(devices, daily, price, now, tariff, history, scope);
  const meterDevices = ordered(data.devices, order, (device) => device.did);
  const [sorting, setSorting] = useState(false);
  const [dragged, setDragged] = useState('');
  const localSamples = history.some((point) => point.key.startsWith('energy-cumulative:'));
  const metrics = [
    {
      label: '今日用电',
      value: data.todayKwh,
      unit: '度',
      icon: Zap,
      hint:
        data.todayKwh === null
          ? '暂无今日用电记录'
          : data.todayPartial
            ? '已知用电 · 部分记录'
            : '设备云端日统计',
    },
    {
      label: '今日电费',
      value: data.todayCost,
      unit: '元',
      icon: Wallet,
      hint: tariffDescription(price, tariff),
    },
    {
      label: '本月用电',
      value: data.monthKwh,
      unit: '度',
      icon: PlugZap,
      hint:
        data.monthKwh === null
          ? '暂无本月用电记录'
          : data.monthPartial
            ? '已知用电 · 部分记录'
            : '本月设备日统计合计',
    },
    {
      label: '本月电费',
      value: data.monthCost,
      unit: '元',
      icon: Wallet,
      hint: tariffDescription(price, tariff),
    },
  ];
  return (
    <>
      <div className="metric-grid energy-metrics" aria-busy={busy}>
        {metrics.map((metric) => (
          <article className="metric-card" key={metric.label}>
            <span className="metric-icon">
              <metric.icon size={21} />
            </span>
            <p>{metric.label}</p>
            <strong>
              {amount(metric.value)}
              <small>{metric.unit}</small>
            </strong>
            <span className="metric-source">
              {busy && metric.value === null ? '正在读取用电记录…' : metric.hint}
            </span>
          </article>
        ))}
      </div>
      <section className="panel energy-devices">
        <SectionHeading title="用电设备" subtitle="功率、电压、电流和用电量，按设备集中查看">
          <span className="energy-count">{data.devices.length} 台计量设备</span>
          {onOrder && data.devices.length > 1 && (
            <button className="order-toggle" onClick={() => setSorting(!sorting)}>
              {sorting ? '完成排序' : '自定义排序'}
            </button>
          )}
        </SectionHeading>
        {sorting && <p className="order-hint">拖动设备卡片，或用上下箭头调整。顺序自动保存。</p>}
        {data.devices.length ? (
          <div className="energy-device-grid">
            {meterDevices.map((device, index) => (
              <article
                className={`energy-device ${sorting ? 'sorting' : ''} ${dragged === device.did ? 'dragging' : ''}`}
                key={device.did}
                draggable={sorting && !orderBusy}
                onDragStart={(event) => {
                  setDragged(device.did);
                  event.dataTransfer.setData('text/plain', device.did);
                }}
                onDragOver={(event) => {
                  if (sorting && dragged && !orderBusy) event.preventDefault();
                }}
                onDragEnd={() => setDragged('')}
                onDrop={(event) => {
                  event.preventDefault();
                  if (sorting && dragged && !orderBusy)
                    onOrder?.(
                      moveBefore(
                        meterDevices.map((row) => row.did),
                        dragged,
                        device.did,
                      ),
                    );
                  setDragged('');
                }}
              >
                {sorting && (
                  <OrderButtons
                    name={device.name}
                    index={index}
                    count={meterDevices.length}
                    disabled={orderBusy}
                    onMove={(offset) => {
                      const ids = meterDevices.map((row) => row.did);
                      [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
                      onOrder?.(ids);
                    }}
                  />
                )}
                <button
                  className="energy-device-heading"
                  disabled={sorting}
                  onClick={() => void onOpen(device)}
                >
                  <span className={`device-symbol ${device.kind}`}>
                    <KindIcon kind={device.kind} device={device} />
                  </span>
                  <span>
                    <b>{device.name}</b>
                    <small>
                      {device.roomName} · {device.online ? '在线' : '离线'}
                      {device.local ? ' · 含本地采样' : ''}
                    </small>
                  </span>
                  <ChevronRight size={17} />
                </button>
                <div className="energy-device-totals">
                  <div>
                    <small>今日用电</small>
                    <strong>
                      {amount(device.todayKwh)}
                      <em>度</em>
                    </strong>
                  </div>
                  <div>
                    <small>今日电费</small>
                    <strong>
                      {amount(device.todayCost)}
                      <em>元</em>
                    </strong>
                  </div>
                  <div>
                    <small>本月用电</small>
                    <strong>
                      {amount(device.monthKwh)}
                      <em>度</em>
                    </strong>
                  </div>
                  <div>
                    <small>本月电费</small>
                    <strong>
                      {amount(device.monthCost)}
                      <em>元</em>
                    </strong>
                  </div>
                </div>
                {device.readings.length > 0 && (
                  <dl className="energy-device-readings">
                    {device.readings.map((reading) => (
                      <div key={reading.key}>
                        <dt>{reading.label}</dt>
                        <dd>
                          {amount(reading.value, reading.unit === 'A' ? 3 : 2)}
                          <span>{reading.unit}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </article>
            ))}
          </div>
        ) : (
          <Empty
            icon={PlugZap}
            title={busy ? '正在读取计量设备…' : '暂无可读取的用电数据'}
            body="设备提供的用电量、功率、电压和电流会显示在这里。"
          />
        )}
      </section>
      <EnergyDistribution
        devices={meterDevices}
        daily={data.pricedDaily}
        description={tariffDescription(price, tariff)}
        now={now}
        busy={busy}
      />
      {children}
      <DailyEnergyChart
        days={data.days}
        average={data.average}
        averagePartial={data.averagePartial}
        averageDays={data.averageDays}
        busy={busy}
        now={now}
      />
      <p className="data-footnote">
        1 度 = 1 kWh。日用电优先使用设备云端统计；
        {localSamples
          ? '云端未提供的日期仅显示本地连续采样覆盖的用电。'
          : '暂无记录的日期保留空白。'}
      </p>
    </>
  );
}

const DISTRIBUTION_COLORS = [
  '#3689f4',
  '#13b5bd',
  '#8b71df',
  '#eea346',
  '#e2739a',
  '#77b65e',
  '#5c9eae',
  '#c39268',
];

function EnergyDistribution({
  devices,
  daily,
  description,
  now,
  busy,
}: {
  devices: Device[];
  daily: PricedEnergyPoint[];
  description: string;
  now: number;
  busy: boolean;
}) {
  const [days, setDays] = useState(1);
  const [active, setActive] = useState('');
  const start = new Date(dayStart(now));
  start.setDate(start.getDate() - days + 1);
  const rows = devices.map((device, index) => {
    const points = daily.filter((point) => point.did === device.did && point.at >= start.getTime());
    const kwh = points.length ? points.reduce((sum, point) => sum + point.kwh, 0) : null;
    return {
      device,
      kwh,
      cost:
        points.length && points.every((point) => point.cost !== null)
          ? points.reduce((sum, point) => sum + point.cost!, 0)
          : null,
      color: DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
    };
  });
  const known = rows.filter((row) => row.kwh !== null);
  const total = known.length ? known.reduce((sum, row) => sum + row.kwh!, 0) : null;
  const totalCost =
    known.length && known.every((row) => row.cost !== null)
      ? known.reduce((sum, row) => sum + row.cost!, 0)
      : null;
  const chosen = rows.find((row) => row.device.did === active);
  const label = days === 1 ? '今日' : `近 ${days} 天`;
  let offset = 0;
  return (
    <section className="panel energy-distribution" aria-label="设备用电分布" aria-busy={busy}>
      <SectionHeading title="用电分布" subtitle={`${label}各设备的用电量与电费`}>
        <div className="segmented-control">
          {[1, 7, 30].map((count) => (
            <button
              key={count}
              className={days === count ? 'selected' : ''}
              onClick={() => {
                setDays(count);
                setActive('');
              }}
            >
              {count === 1 ? '今天' : `${count} 天`}
            </button>
          ))}
        </div>
      </SectionHeading>
      <div className="energy-distribution-content">
        <div className="energy-donut">
          <svg
            viewBox="0 0 240 240"
            role="group"
            aria-label={`${label}设备用电占比，合计${amount(total)}度`}
          >
            <circle cx="120" cy="120" r="94" fill="none" stroke="#edf3f7" strokeWidth="26" />
            {rows.map((row) => {
              if (!total || !row.kwh) return null;
              const share = (row.kwh / total) * 100;
              const currentOffset = offset;
              offset += share;
              return (
                <circle
                  key={row.device.did}
                  className={`energy-donut-slice ${active === row.device.did ? 'active' : ''}`}
                  cx="120"
                  cy="120"
                  r="94"
                  pathLength="100"
                  fill="none"
                  stroke={row.color}
                  strokeWidth={active === row.device.did ? 31 : 26}
                  strokeDasharray={`${share} ${100 - share}`}
                  strokeDashoffset={-currentOffset}
                  transform="rotate(-90 120 120)"
                  tabIndex={0}
                  role="button"
                  aria-label={`${row.device.name}，${amount(row.kwh)} 度，${amount(row.cost)} 元，占比 ${amount(share, 1)}%`}
                  onMouseEnter={() => setActive(row.device.did)}
                  onMouseLeave={() => setActive('')}
                  onFocus={() => setActive(row.device.did)}
                  onBlur={() => setActive('')}
                  onClick={() => setActive(row.device.did)}
                />
              );
            })}
          </svg>
          <div className="energy-donut-center" aria-live="polite">
            <span>{chosen?.device.name ?? `${label}合计`}</span>
            <strong>
              {amount(chosen ? chosen.kwh : total)}
              <small>度</small>
            </strong>
            <b>
              {amount(chosen ? chosen.cost : totalCost)}
              <small>元</small>
            </b>
          </div>
        </div>
        <div className="energy-distribution-table" aria-label="各设备用电量与电费">
          <div className="energy-distribution-table-head">
            <span>设备</span>
            <span>用电量</span>
            <span>电费</span>
          </div>
          {rows.map((row) => (
            <button
              key={row.device.did}
              className={`energy-distribution-row ${active === row.device.did ? 'active' : ''}`}
              onMouseEnter={() => setActive(row.device.did)}
              onMouseLeave={() => setActive('')}
              onFocus={() => setActive(row.device.did)}
              onBlur={() => setActive('')}
              onClick={() => setActive(active === row.device.did ? '' : row.device.did)}
            >
              <span>
                <i style={{ background: row.color }} />
                <span>
                  <b>{row.device.name}</b>
                  <small>
                    {row.kwh === null
                      ? '暂无用电记录'
                      : total
                        ? `${amount((row.kwh / total) * 100, 1)}%`
                        : '0%'}
                  </small>
                </span>
              </span>
              <strong>
                {amount(row.kwh)}
                <small>度</small>
              </strong>
              <strong>
                {amount(row.cost)}
                <small>元</small>
              </strong>
            </button>
          ))}
          {!rows.length && <p className="data-footnote">暂无计量设备。</p>}
        </div>
      </div>
      <p className="data-footnote">
        {known.length} / {rows.length} 台设备有记录 · {description}。未返回记录的设备保留在列表中。
      </p>
    </section>
  );
}

function DailyEnergyChart({
  days,
  average,
  averagePartial,
  averageDays,
  busy,
  now,
}: {
  days: EnergyDay[];
  average: number | null;
  averagePartial: boolean;
  averageDays: number;
  busy: boolean;
  now: number;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const fillId = useId();
  const highest = Math.max(...days.map((day) => day.kwh ?? 0), average ?? 0);
  const rawMax = highest > 0 ? highest * 1.2 : 1;
  const magnitude = 10 ** Math.floor(Math.log10(rawMax));
  const maximum = (Math.ceil((rawMax / magnitude) * 2) / 2) * magnitude;
  const y = (value: number) => 226 - (value / maximum) * 178;
  const selectedDay = days.find((day) => day.at === selected);
  const displayDay = selectedDay ?? days.at(-1);
  const hasRecords = days.some((day) => day.kwh !== null);
  return (
    <section className="panel energy-daily-panel" aria-busy={busy}>
      <SectionHeading title="每日用电" subtitle="最近 7 天与今天 · 单位：度" />
      <div className="energy-daily-head">
        <div>
          <span>{averagePartial ? '近 7 日已知日均' : '7 日平均用电'}</span>
          <strong>
            {amount(average)}
            <small>度</small>
          </strong>
          <small>
            {averageDays
              ? `${averageDays} 天有记录${averagePartial ? ' · 部分统计' : ''}`
              : '等待设备返回日统计'}
          </small>
        </div>
        <div>
          <span>
            {displayDay?.at === dayStart(now)
              ? '今日用电'
              : `${displayDay ? dateLabel(displayDay.at, now) : ''} 用电`}
          </span>
          <strong>
            {amount(displayDay?.kwh ?? null)}
            <small>度</small>
          </strong>
          <small>
            {displayDay?.kwh === null
              ? '暂无记录'
              : `${displayDay?.devices ?? 0} 台设备${displayDay?.partial ? ' · 部分统计' : ' · 完整统计'}`}
          </small>
        </div>
      </div>
      {busy && !hasRecords ? (
        <div className="history-loading">
          <span className="loader" />
          正在读取每日用电…
        </div>
      ) : (
        <>
          <svg
            className="energy-daily-chart"
            viewBox="0 0 900 276"
            role="group"
            aria-label="最近七天与今天的每日用电柱状图，单位度"
          >
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="#3988fb" />
                <stop offset="1" stopColor="#29a9fa" />
              </linearGradient>
            </defs>
            {[0, 1, 2, 3].map((index) => (
              <g key={index}>
                <line
                  x1="34"
                  x2="810"
                  y1={y((maximum * index) / 3)}
                  y2={y((maximum * index) / 3)}
                  stroke="currentColor"
                  strokeDasharray="4 5"
                  className="energy-chart-grid"
                />
                <text x="832" y={y((maximum * index) / 3) + 4}>
                  {amount((maximum * index) / 3, 2)}
                </text>
              </g>
            ))}
            {average !== null && (
              <g className="energy-average-line">
                <line x1="34" x2="810" y1={y(average)} y2={y(average)} strokeDasharray="6 4" />
                <rect x="813" y={y(average) - 13} width="79" height="26" rx="8" />
                <text x="852" y={y(average) + 5} textAnchor="middle">
                  {amount(average)}
                </text>
                <title>已知日均 {amount(average)} 度</title>
              </g>
            )}
            {days.map((day, index) => {
              const x = 54 + index * 96;
              const today = day.at === dayStart(now);
              return (
                <g
                  key={day.at}
                  tabIndex={0}
                  role="button"
                  aria-label={`${dateLabel(day.at, now)}，${day.kwh === null ? '暂无记录' : `${amount(day.kwh)}度${day.partial ? '，部分统计' : ''}`}`}
                  aria-pressed={selected === day.at}
                  onClick={() => setSelected(day.at)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelected(day.at);
                    }
                  }}
                  className={`energy-day-bar ${today ? 'today' : ''} ${day.kwh === null ? 'missing' : ''} ${selected === day.at ? 'selected' : ''}`}
                >
                  <rect
                    x={x - 8}
                    y="32"
                    width="70"
                    height="202"
                    rx="10"
                    className="energy-bar-target"
                  />
                  {day.kwh !== null ? (
                    <rect
                      x={x}
                      y={day.kwh === 0 ? 223 : y(day.kwh)}
                      width="52"
                      height={day.kwh === 0 ? 3 : 226 - y(day.kwh)}
                      rx="8"
                      fill={today ? '#d0e6ff' : `url(#${fillId})`}
                      className="energy-bar-value"
                    />
                  ) : (
                    <text x={x + 26} y="215" textAnchor="middle">
                      —
                    </text>
                  )}
                  <text x={x + 26} y="259" textAnchor="middle">
                    {dateLabel(day.at, now)}
                  </text>
                </g>
              );
            })}
          </svg>
          <p className="energy-chart-detail" aria-live="polite">
            {hasRecords
              ? '点击日期或柱形，上方用电卡片会显示所选日期；空白表示暂无记录。'
              : '暂无每日用电记录，缺失日期不会按 0 度计算。'}
          </p>
        </>
      )}
    </section>
  );
}
