import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {initializeTheme} from './utils/theme';

initializeTheme();
registerSW({immediate: true});

createRoot(document.getElementById('root')!).render(<App />);
