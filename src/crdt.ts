import * as loro from "loro-crdt";
import wasmUrl from "loro-crdt/web/loro_wasm_bg.wasm?url";

// In the browser Vite aliases "loro-crdt" to "loro-crdt/web", whose wasm module
// needs explicit async initialisation. Under Node (tests, bench) the package
// resolves to the nodejs entry, which is ready synchronously.
const maybeInit = (loro as unknown as { default?: (opts: { module_or_path: string }) => Promise<unknown> })
  .default;

let ready: Promise<void> | null = null;

export function initCrdt(): Promise<void> {
  if (ready === null) {
    ready = maybeInit ? maybeInit({ module_or_path: wasmUrl }).then(() => undefined) : Promise.resolve();
  }
  return ready;
}
