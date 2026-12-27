import { invoke, isTauri } from "./ipc";
import { isSafeLinkUrl } from "./model/markdown";

export async function openExternalUrl(raw: string): Promise<void> {
  const url = raw.trim();
  if (!isSafeLinkUrl(url)) return;
  if (isTauri) {
    try {
      await invoke("open_url", { url });
      return;
    } catch {
      // Fall back to the webview window opener below.
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
