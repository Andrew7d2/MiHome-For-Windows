import {
  Battery,
  Droplets,
  Fan,
  Lightbulb,
  PanelsTopLeft,
  Plug,
  Snowflake,
  Speaker,
  Thermometer,
  ToggleLeft,
  Waves,
  Wifi,
  Wind,
  WashingMachine,
  Bot,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Device } from '../../shared/types';
import { homeStatusTiles } from '../../shared/home-status';
import { moveBefore, ordered } from '../../shared/device-ui';
import { reorderSubset } from '../../shared/dashboard';
import { OrderButtons } from './OrderButtons';

const icons: Record<string, typeof Thermometer> = {
  temperature: Thermometer,
  humidity: Droplets,
  'pm2.5': Wind,
  dust: Wind,
  co2: Waves,
  formaldehyde: Wind,
  tvoc: Wind,
  light: Lightbulb,
  climate: Snowflake,
  fan: Fan,
  curtain: PanelsTopLeft,
  purifier: Wind,
  speaker: Speaker,
  washer: WashingMachine,
  vacuum: Bot,
  plug: Plug,
  switch: ToggleLeft,
  battery: Battery,
  online: Wifi,
};
export function HomeStatusTiles({
  devices,
  onOpen,
  order,
  busy,
  onOrder,
}: {
  devices: Device[];
  onOpen: (key: string) => void;
  order: string[];
  busy: boolean;
  onOrder: (keys: string[]) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [dragged, setDragged] = useState('');
  const [columns, setColumns] = useState(2);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const resize = new ResizeObserver(() => {
      setColumns(getComputedStyle(element).gridTemplateColumns.split(' ').length);
    });
    resize.observe(element);
    return () => resize.disconnect();
  }, []);
  const tiles = ordered(homeStatusTiles(devices), order, (tile) => tile.key);
  const keys = tiles.map((tile) => tile.key);
  const save = (next: string[]) => onOrder(reorderSubset([...new Set([...order, ...keys])], next));
  const visible = expanded || sorting ? tiles : tiles.slice(0, columns * 2);
  return (
    <div className="hero-bottom home-status">
      <div className="home-status-toolbar">
        <button className="text-button" disabled={busy} onClick={() => setSorting(!sorting)}>
          {sorting ? '完成卡片排序' : '调整卡片顺序'}
        </button>
        {tiles.length > columns * 2 && !sorting && (
          <button
            className="text-button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? '收起卡片' : '展开全部'}
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        )}
      </div>
      <div className="home-status-grid" ref={grid}>
        {visible.map((tile, index) => {
          const Icon = icons[tile.key];
          return (
            <div
              key={tile.key}
              className={`status-sort-item ${sorting ? 'sorting' : ''}`}
              draggable={sorting && !busy}
              onDragStart={(e) => {
                setDragged(tile.key);
                e.dataTransfer.setData('text/plain', tile.key);
              }}
              onDragEnd={() => setDragged('')}
              onDragOver={(e) => {
                if (sorting && dragged && !busy) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (sorting && dragged && !busy) save(moveBefore(keys, dragged, tile.key));
                setDragged('');
              }}
            >
              {sorting && (
                <OrderButtons
                  name={`卡片 ${tile.label}`}
                  index={index}
                  count={tiles.length}
                  disabled={busy}
                  onMove={(offset) => {
                    const next = [...keys];
                    [next[index], next[index + offset]] = [next[index + offset], next[index]];
                    save(next);
                  }}
                />
              )}
              <button
                className={`stat-chip home-status-tile status-${tile.key}`}
                disabled={sorting}
                onClick={() => onOpen(tile.key)}
                aria-label={`${tile.label}，${tile.value}${tile.unit ?? ''}`}
              >
                <Icon size={24} />
                <strong>
                  {tile.value}
                  <small>{tile.unit}</small>
                </strong>
                <span>{tile.label}</span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
