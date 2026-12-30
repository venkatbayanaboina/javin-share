import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/hanken-grotesk/wght.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/controls.css';
import './styles/app.css';
import { App } from './App.tsx';

// Clears the cache of earlier versions, see sw.js.
navigator.serviceWorker
  ?.getRegistrations()
  .then((all) => all.forEach((registration) => registration.update()))
  .catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
