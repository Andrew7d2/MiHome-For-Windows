import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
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
import './iteration-2161.css';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
