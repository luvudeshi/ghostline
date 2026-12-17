import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import App from './App.jsx';
import './styles.css';

// Atlassian design tokens (light/dark) as CSS variables; styles.css falls back to light values outside Jira.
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
