import {
  Battery,
  Bot,
  Gauge,
  Home as HomeIcon,
  Layers,
  LayoutGrid,
  Plug,
  Settings as SettingsIcon,
  ShieldCheck,
  Wind,
} from 'lucide-react';
import { normalizePageOrder } from '../../shared/page-order';

export type Page =
  | 'home'
  | 'rooms'
  | 'devices'
  | 'vacuum'
  | 'scenes'
  | 'security'
  | 'environment'
  | 'energy'
  | 'consumables'
  | 'messages'
  | 'settings'
  | 'account';

export type Confirmation = { title: string; body: string; action: () => Promise<void> };

export const NAV: { id: Page; label: string; icon: typeof HomeIcon }[] = [
  { id: 'home', label: '首页', icon: HomeIcon },
  { id: 'rooms', label: '房间', icon: LayoutGrid },
  { id: 'devices', label: '设备', icon: Plug },
  { id: 'vacuum', label: '扫地机', icon: Bot },
  { id: 'scenes', label: '智能', icon: Layers },
  { id: 'security', label: '安防', icon: ShieldCheck },
  { id: 'environment', label: '环境', icon: Wind },
  { id: 'energy', label: '电量', icon: Battery },
  { id: 'consumables', label: '耗材', icon: Gauge },
  { id: 'settings', label: '设置', icon: SettingsIcon },
];

export function orderedNavigation(pageOrder?: string[]) {
  return normalizePageOrder(pageOrder).map((id) => NAV.find((item) => item.id === id)!);
}
