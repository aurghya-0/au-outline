# AGENTS.md

Outline notes app (Workflowy/Dynalist-like): Tauri v2 + Rust shell, React + TypeScript UI with Automerge, optional sync to Cloudflare R2. Read `docs/plan.md` before starting work — it holds the decisions, data model, perf budgets, and milestones.

## Rules

1. **Commit after doing work.** Every finished change gets its own commit, scoped to what you touched. Do not leave completed work uncommitted.
2. **Never push.** Do not run `git push` (or anything that publishes: release tags, deploys, `wrangler deploy`) until the user explicitly says to.
3. **Keep `docs/plan.md` updated.** After work lands, update the plan if it changed decisions, scope, milestones, the repo layout, or budgets. Mark milestone items done; record the reason when a chosen approach is replaced. Don't let the plan drift from the code.

## Working norms

- Before editing: read `docs/plan.md` and the code the change touches; list callers/fixtures/tests it affects.
- Match the plan's architecture. If the task needs to deviate, say why and update the plan in the same piece of work.
- Perf budgets in the plan are gates: measure the path you touch (bench script, startup timer) rather than assuming.
- Verify before committing: `tsc --noEmit`, `vitest run` for the files touched, `cargo clippy -D warnings` / `cargo check` for Rust changes, Playwright for UI flows. Run the narrowest check that covers the change; report what you ran.
- Do not commit build artifacts, `node_modules/`, `target/`, or local app data. Secrets (sync token, worker secrets) never go in the repo.
