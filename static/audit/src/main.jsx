import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
// Self-hosted fonts (Forge CSP blocks font CDNs): fonts first, then tokens, then app styles.
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/anton/latin-400.css';
import './styles/ghostline-tokens.css';
import './styles/ghostline-brand.css';
import './styles.css';
import App from './App.jsx';

// Sets html[data-color-mode] and the --ds-* variables. The tokens fall back to prefers-color-scheme if this fails.
try {
  view.theme.enable().catch(() => {});
} catch {
  /* not running inside Atlassian (e.g. local vite preview) */
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
