import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles/katex-woff2.css";
import "./styles/tokens.css";
// 2026-11-29：玻璃令牌从 app.css 抽出，与家族 8 款逐字节一致（母版 docs/rocktier/glass.css）
import "./styles/glass.css";
import "./styles/global.css";
import "./styles/app.css";
import "./styles/markdown.css";
import { invoke } from "@tauri-apps/api/core";

const reportClientError = (code: string, detail: string) => {
  invoke("record_client_error", { code, detail }).catch(() => {});
};
window.addEventListener("error", () => reportClientError("UI_ERROR", "unhandled script error"));
window.addEventListener("unhandledrejection", () => reportClientError("UI_REJECTION", "unhandled promise rejection"));


// 平台标记：让 CSS 只在 macOS 上做「避开红绿灯」这类平台专属留白。
// 用 UA 判断而不是 navigator.platform（后者已废弃，且部分 WebView 返回空）。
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
