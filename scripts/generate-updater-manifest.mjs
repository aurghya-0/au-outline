import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "artifacts";
const tag = process.env.RELEASE_TAG;
const repository = process.env.GITHUB_REPOSITORY;

if (!tag) throw new Error("RELEASE_TAG is required");
if (!repository) throw new Error("GITHUB_REPOSITORY is required");
if (!statSync(dir).isDirectory()) throw new Error(`artifacts directory not found: ${dir}`);

const version = tag.replace(/^v/, "");
const files = readdirSync(dir);
const candidates = files.filter((name) => !name.endsWith(".sig"));

function pick(pattern, label, required = true) {
  const matches = candidates.filter((name) => pattern.test(name));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0 && !required) return null;
  throw new Error(
    `expected exactly one ${label} artifact in ${dir}, found ${matches.length}: ${matches.join(", ") || "(none)"}`,
  );
}

function platformEntry(filename) {
  const signaturePath = join(dir, `${filename}.sig`);
  if (!existsSync(signaturePath)) return null;
  const signature = readFileSync(signaturePath, "utf8").trim();
  if (!signature) throw new Error(`empty signature file: ${signaturePath}`);
  const encodedTag = encodeURIComponent(tag);
  const encodedFile = encodeURIComponent(filename);
  return {
    signature,
    url: `https://github.com/${repository}/releases/download/${encodedTag}/${encodedFile}`,
  };
}

function requireEntry(platforms, key, filename) {
  const entry = platformEntry(filename);
  if (!entry) throw new Error(`missing signature for ${key}: ${filename}.sig`);
  platforms[key] = entry;
}

function optionalEntry(platforms, key, filename) {
  if (!filename) return;
  const entry = platformEntry(filename);
  if (entry) platforms[key] = entry;
}

const nsisX64 = pick(/(^|[_-])(x64|amd64)-setup\.exe$/i, "Windows x64 NSIS");
const nsisArm64 = pick(/(^|[_-])arm64-setup\.exe$/i, "Windows arm64 NSIS");
const msiX64 = pick(/(^|[_-])(x64|amd64)([_-][^/]*)?\.msi$/i, "Windows x64 MSI", false);
const msiArm64 = pick(/(^|[_-])arm64([_-][^/]*)?\.msi$/i, "Windows arm64 MSI", false);
const appImage = pick(/\.AppImage$/i, "Linux x64 AppImage");
const deb = pick(/\.deb$/i, "Linux x64 deb", false);

const platforms = {};

optionalEntry(platforms, "windows-x86_64-msi", msiX64);
requireEntry(platforms, "windows-x86_64-nsis", nsisX64);
requireEntry(platforms, "windows-x86_64", nsisX64);

optionalEntry(platforms, "windows-aarch64-msi", msiArm64);
requireEntry(platforms, "windows-aarch64-nsis", nsisArm64);
requireEntry(platforms, "windows-aarch64", nsisArm64);

optionalEntry(platforms, "linux-x86_64-deb", deb);
requireEntry(platforms, "linux-x86_64-appimage", appImage);
requireEntry(platforms, "linux-x86_64", appImage);

const manifest = {
  version,
  notes: `Release ${tag}`,
  pub_date: new Date().toISOString(),
  platforms,
};

const outPath = join(dir, "latest.json");
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${outPath} for ${version} (${Object.keys(platforms).join(", ")})`);
