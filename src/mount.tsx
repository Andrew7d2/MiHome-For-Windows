import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './controls.css';
import './dashboard.css';
import './tray.css';
import './components/camera.css';
import './layout-refinements.css';
import './components/device-artwork.css';
import './components/device-history.css';
import './scene-cards.css';
import './shell-polish.css';
import './theme.css';
import './desktop-layout.css';

export function mount(content: ReactNode): void {
  createRoot(document.getElementById('root')!).render(<StrictMode>{content}</StrictMode>);
}
