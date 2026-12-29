import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { parsePublicSharePath } from "./publicShare";
import { PublicSharePage } from "./ui/PublicSharePage";
import { markStartup } from "./startup";
import "./styles.css";

markStartup("webview_boot");

const shareToken = parsePublicSharePath(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>{shareToken ? <PublicSharePage token={shareToken} /> : <App />}</StrictMode>,
);
