import { invoke } from "./ipc";

const sent = new Set<string>();

function send(stage: string): void {
  if (sent.has(stage)) return;
  sent.add(stage);
  void invoke("startup_mark", {
    stage,
    frontendMs: Math.round(performance.now() * 10) / 10,
  }).catch(() => {});
}

export function markStartup(stage: string): void {
  send(stage);
}

// Mount committed now; next frame is painted → interactive.
export function markInteractive(): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => send("interactive")),
  );
}
