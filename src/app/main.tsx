import { createRoot } from 'react-dom/client';
import './styles.css';
import { APPEARANCE_STORAGE_KEY, themeFromAppearanceJson } from '../shared/launchTheme';
import { Shell } from './shell/Shell';
import { startAppState } from './state/store';

// Match the saved theme before the first render so the window does not flash the other palette.
let saved: string | null = null;
try { saved = localStorage.getItem(APPEARANCE_STORAGE_KEY); } catch { /* Falls back to dark. */ }
document.documentElement.dataset.theme = themeFromAppearanceJson(saved, matchMedia('(prefers-color-scheme: dark)').matches);

startAppState();
createRoot(document.getElementById('root')!).render(<Shell />);
