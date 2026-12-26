import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { invoke } from "@tauri-apps/api/core";

const reportClientError = (code: string, detail: string) => {
  invoke("record_client_error", { code, detail }).catch(() => {});
};
window.addEventListener("error", () => reportClientError("UI_ERROR", "unhandled script error"));
window.addEventListener("unhandledrejection", () => reportClientError("UI_REJECTION", "unhandled promise rejection"));


const target = document.getElementById("app")!;
export default mount(App, { target });
