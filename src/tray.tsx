import App from './App';
import { TrayContent } from './components/TrayContent';
import { mount } from './mount';

mount(<App trayMode TrayPanel={TrayContent} />);
