import type { useHomeMessages } from '../hooks/useDashboardData';
import type { ReactNode } from 'react';
import type {
  Device,
  HistoryPoint,
  Home,
  Scene,
  Snapshot,
  DailyEnergyPoint,
} from '../../shared/types';
import type { Page } from '../lib/navigation';

export interface PageContext {
  snapshot: Snapshot;
  home: Home | undefined;
  devices: Device[];
  favorites: Device[];
  connected: boolean;
  greeting: string;
  roomNames: string[];
  selectedRoom: string | null;
  roomDevices: (name: string) => Device[];
  onOpenRoom: (name: string) => void;
  openDevice: (device: Device) => Promise<void>;
  card: (device: Device, compact?: boolean) => ReactNode;
  startLogin: () => Promise<void>;
  setPage: (page: Page) => void;
  disconnected: ReactNode;
  query: string;
  setQuery: (query: string) => void;
  roomFilter: string;
  setRoomFilter: (room: string) => void;
  kindFilter: string;
  setKindFilter: (kind: string) => void;
  filteredDevices: Device[];
  orderBusy: boolean;
  onDeviceOrder: (ids: string[]) => void;
  onEnergyOrder: (ids: string[]) => void;
  onRoomOrder: (ids: string[]) => void;
  onStatusOrder: (ids: string[]) => void;
  dailyEnergy: DailyEnergyPoint[];
  energyBusy: boolean;
  energyError: string;
  cloudMessages: ReturnType<typeof useHomeMessages>;
  unreadCount: number;
  onMarkAllRead: () => void;
  onShowDevices: (group: string) => void;
  history: HistoryPoint[];
  historyBusy: boolean;
  historyDays: number;
  setHistoryDays: (days: number) => void;
  onScene: (scene: Scene) => void;
}
