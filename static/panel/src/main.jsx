import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
// Self-hosted fonts (Forge CSP blocks font CDNs). Exactly the five weights the design system uses.
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/anton/latin-400.css';
import './styles/ghostline-tokens.css';
import './styles/ghostline-brand.css';
import App from './App.jsx';
import './styles.css';

// Sets html[data-color-mode] and the --ds-* variables; the tokens fall back to prefers-color-scheme if this fails.
view.theme.enable().catch(() => {});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
