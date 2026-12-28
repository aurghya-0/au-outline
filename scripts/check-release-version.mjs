import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const tag = process.env.RELEASE_TAG || process.argv[2] || "";

const versions = {
  package: JSON.parse(read("../package.json")).version,
  tauri: JSON.parse(read("../src-tauri/tauri.conf.json")).version,
  cargo: read("../src-tauri/Cargo.toml").match(/^version = "([^"]+)"/m)?.[1],
  mcp: read("../src/mcp/version.ts").match(/MCP_SERVER_VERSION = "([^"]+)"/)?.[1],
};

const unique = new Set(Object.values(versions));
if (!versions.package || unique.size !== 1) {
  console.error(`Version mismatch: ${JSON.stringify(versions)}`);
  process.exit(1);
}
if (!tag || tag !== `v${versions.package}`) {
  console.error(`Release tag ${tag || "(missing)"} must equal v${versions.package}`);
  process.exit(1);
}
console.log(`Release ${tag} matches app versions (${versions.package})`);
