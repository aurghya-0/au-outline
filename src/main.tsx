import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { markStartup } from "./startup";
import "./styles.css";

markStartup("webview_boot");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
