# AGENTS.md

Outline notes app (Workflowy/Dynalist-like): Tauri v2 + Rust desktop shell + same-origin web SPA, React + TypeScript UI with Loro CRDT, optional first-party self-hosted Go sync server (Postgres + filesystem blobs, Docker Compose). Read `docs/plan.md` before starting work — it holds the decisions, data model, perf budgets, and milestones.

## Rules

1. **Commit after doing work.** Every finished change gets its own commit, scoped to what you touched. Do not leave completed work uncommitted.
2. **Never push.** Do not run `git push` (or anything that publishes: release tags, deploys, Docker image pushes) until the user explicitly says to.
3. **Keep `docs/plan.md` updated.** After work lands, update the plan if it changed decisions, scope, milestones, the repo layout, or budgets. Mark milestone items done; record the reason when a chosen approach is replaced. Don't let the plan drift from the code.

## Version bumps and releases

Bump all app version references in one commit; keep them identical and use bare semver (`0.1.2`, no leading `v`) in files. The tag is `v<version>`.

| File | What to change |
|---|---|
| `package.json` | root `"version"` |
| `src-tauri/tauri.conf.json` | root `"version"` |
| `src-tauri/Cargo.toml` | `[package]` `version` |
| `src-tauri/Cargo.lock` | only the `[[package]]` block where `name = "au-outline"`; never bump dependency versions |
| `src/mcp/version.ts` | `MCP_SERVER_VERSION` |
| `src/ipc.ts` | browser fallback `mcp_bridge_info` `version` |
| `README.md`, `docs/plan.md` | current version, release history/URL, feature scope and known limits |

`scripts/check-release-version.mjs` checks `package.json`, `tauri.conf.json`, `Cargo.toml` and `src/mcp/version.ts`; it does not check `Cargo.lock` or the `src/ipc.ts` fallback, so update those manually.

Steps for a release:

1. Update every file in the table, then verify:
   `RELEASE_TAG=vX.Y.Z node scripts/check-release-version.mjs`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
2. Commit the bump (e.g. `chore: bump version to X.Y.Z`).
3. Create an annotated tag: `git tag -a vX.Y.Z -m "vX.Y.Z"`.
4. Only when the user explicitly authorizes publishing, push `master` and the tag: `git push origin master vX.Y.Z`. The tag runs `.github/workflows/release.yml` (version check, Windows x64/ARM64 MSI/NSIS + Linux x64 deb/AppImage builds with Tauri updater signatures, GitHub Release with `latest.json` and `SHA256SUMS.txt`; unsigned). Desktop builds require the `TAURI_SIGNING_PRIVATE_KEY` repository secret (never commit the matching private key). Manual workflow dispatch requires a `tag` input matching the app version.
5. After the release is published, update `README.md` and `docs/plan.md` with the release URL, included changes and asset details.

## Working norms

- Before editing: read `docs/plan.md` and the code the change touches; list callers/fixtures/tests it affects.
- Match the plan's architecture. If the task needs to deviate, say why and update the plan in the same piece of work.
- Perf budgets in the plan are gates: measure the path you touch (bench script, startup timer) rather than assuming.
- Verify before committing: `tsc --noEmit`, `vitest run` for the files touched, `cargo clippy -D warnings` / `cargo check` for Rust changes, Playwright for UI flows. Run the narrowest check that covers the change; report what you ran.
- Do not commit build artifacts, `node_modules/`, `target/`, or local app data. Secrets (sync/device tokens, Postgres passwords, E2E keys) never go in the repo.
