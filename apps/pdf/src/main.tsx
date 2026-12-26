import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LanguageProvider } from './i18n';

import './styles/tokens.css';
import './styles/glass.css';
import './styles/global.css';
import './styles/app.css';
import { invoke } from "@tauri-apps/api/core";

const reportClientError = (code: string, detail: string) => {
  invoke("record_client_error", { code, detail }).catch(() => {});
};
window.addEventListener("error", () => reportClientError("UI_ERROR", "unhandled script error"));
window.addEventListener("unhandledrejection", () => reportClientError("UI_REJECTION", "unhandled promise rejection"));


const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

// StrictMode is intentionally omitted: its double-invoked effects would fire
// every page render twice in dev, which is misleading when profiling.
createRoot(container).render(
  <ErrorBoundary>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </ErrorBoundary>
);
