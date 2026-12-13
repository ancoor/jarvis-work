import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { loadFeatures } from './features.ts';
import './tokens.css';
import './styles.css';
import './design.css';
import './today.css';
import './complete.css';
import './tasks.css';
import './remote.css';
import './active-model.css';
import './chat-continuity.css';
import './progress.css';
import './pocket.css';
import './firstrun.css';

// Features bring their own styles and API methods; they are in place before the first screen is drawn.
await loadFeatures();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
