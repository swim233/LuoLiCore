import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource-variable/noto-sans-sc';
import { createRoot } from 'react-dom/client';
import { motionOn } from '@luoli/ui/motion';
import '@luoli/ui/styles.css';
import { App } from './App';
import './copy.css';

document.documentElement.classList.add(motionOn() ? 'motion' : 'still');
createRoot(document.getElementById('root')!).render(<App />);
