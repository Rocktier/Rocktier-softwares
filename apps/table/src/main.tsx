import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";
import { invoke } from "@tauri-apps/api/core";

const reportClientError = (code: string, detail: string) => {
  invoke("record_client_error", { code, detail }).catch(() => {});
};
window.addEventListener("error", () => reportClientError("UI_ERROR", "unhandled script error"));
window.addEventListener("unhandledrejection", () => reportClientError("UI_REJECTION", "unhandled promise rejection"));


ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
