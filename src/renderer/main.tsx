import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/app.css';
import './styles/appearance.css';
import { App } from './App';
import { restoreAppearance } from './lib/appearance';

restoreAppearance();
createRoot(document.getElementById('root')!).render(<App />);
