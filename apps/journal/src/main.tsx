import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { syncHtmlLang } from "./i18n";
import "./styles/tokens.css";
import "./styles/glass.css";
import "./styles/global.css";
import { invoke } from "@tauri-apps/api/core";

const reportClientError = (code: string, detail: string) => {
  invoke("record_client_error", { code, detail }).catch(() => {});
};
window.addEventListener("error", () => reportClientError("UI_ERROR", "unhandled script error"));
window.addEventListener("unhandledrejection", () => reportClientError("UI_REJECTION", "unhandled promise rejection"));


// 启动时同步 <html lang>：屏幕阅读器要用对应语言的语音引擎
syncHtmlLang();

// 平台标记：让 CSS 只在 macOS 上避开 Overlay 红绿灯安全区（同 Write）。
if (/Mac/i.test(navigator.userAgent)) {
  document.documentElement.classList.add("is-mac");
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
