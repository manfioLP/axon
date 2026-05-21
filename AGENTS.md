# AGENTS.md

> Operating instructions for AI agents (Claude Code, Cursor, Aider, Continue, Copilot Workspace, etc.) working on the Axon Explorer codebase. Read this first. Read it whenever you're about to make a non-trivial change.

---

## What this project is, in one paragraph

Axon Explorer is an open-source, real-time EVM blockchain explorer with two pillars: a live decoded event stream over WebSocket, and a first-class TypeScript SDK (`@axon/sdk`). The indexer is Rust; the API, SDK, and web app are TypeScript. v1 targets Ethereum mainnet. v2 features (mempool ingestion, historical state replay) are *mapped but not built* — see `docs/SPECS.md` §4.

---

## Source of truth

The following documents are canonical. **Read them before making architectural decisions.** Do not infer architecture from chat history or from existing code patterns; the docs are upstream of the code.

| Document | Use for |
|---|---|
| `docs/SPECS.md` | Product scope, v1 vs v2 boundary, route table, success criteria |
| `docs/ARCHITECTURE.md` | Technical architecture, schemas, protocols, concurrency model |
| `docs/MONOREPO.md` | Directory layout, tooling choices, workspace rules |
| `docs/architecture.json` | Machine-readable architecture (components, flows, invariants) |
| `sdk/README.md` | The SDK's public contract |
| `README.md` | Monorepo landing |
| `docs/ABOUT.md` | Content for the `/about` page (web app) |

If you encounter a question these docs don't answer, make a reasonable choice and record it in `SCAFFOLD_NOTES.md` (creating the file if needed). Do not silently diverge from the docs.

---

## Non-negotiable invariants

Violating these is always a bug, even if a human asks you to.

1. **The indexer is the only writer to indexed state.** Events, transactions, blocks, and addresses are written only by the indexer in response to on-chain observations. The `contracts` table is a shared write target — the indexer seeds well-known ABIs at startup and the API writes user-submitted verifications (Sourcify lookups + manual paste-ins). Do not add any other write paths from the API or web app.
2. **All decoded events flow through one ingestion bus in the indexer.** Do not bypass the bus by writing directly from the block follower or backfill worker to the database.
3. **The API's Zod schemas are the single source of truth for data shapes.** Inferred TypeScript types are exported from `axon-explorer-api/types`; the SDK re-exports them so its public surface stays the contract consumers see. Changing a schema (or the SDK's re-exports) is a breaking change and requires a major version bump and consumer updates across `web/` and any downstream SDK users.
4. **v2-preview methods throw `NotImplementedError` in v1.** Do not delete them. Do not implement them unless explicitly asked. They exist so v2 ships additively, not as a breaking SDK release.
5. **Reorg handling is first-class.** The block follower emits rewind events; downstream consumers must handle them. Do not paper over reorgs by silently retrying.
6. **`status` enum on events is `confirmed` in v1.** Reserved values (`pending`, `dropped`, `finalized`) are for v2. Do not change the enum.
7. **`storage_layout` is captured at contract verification time** and stored on the contracts table, even though v1 doesn't query it. Do not remove this — v2 replay depends on it.
8. **Auth is modular.** The API supports three modes (`none`, `api_keys`, `custom`) selected via `AUTH_MODE`. Do not hard-code a single auth path.

---

## Scope discipline

**v1 ships:** live event stream, TypeScript SDK, standard explorer pages, user portal, basic search and watch lists. See `docs/SPECS.md` §2.1–2.3.

**v1 does NOT ship:** mempool view, historical state replay, multi-chain unification, NFT-specific UI, MEV detection, community labels, mobile-optimized UI, token price oracles. See `docs/SPECS.md` §2.5.

If asked to implement something in the "does not ship" list, push back. Reference the docs. The scope is deliberate.

---

## Code conventions

### Rust (`indexer/`)
- Format: `cargo fmt` (default settings)
- Lint: `cargo clippy --all-targets -- -D warnings` must pass
- Error handling: `anyhow::Result` at task boundaries, `thiserror` for typed errors crossing crate boundaries
- Async: tokio only, no mixing of runtimes
- Logging: `tracing` (not `log`); structured fields, not formatted strings

### TypeScript (`api/`, `sdk/`, `web/`)
- Format + lint: `biome check --apply` from the repo root
- Type imports: `import type { ... }` for type-only imports
- No `any` without an inline justification comment
- No default exports in libraries (`sdk/`, `api/`); default exports OK in `web/` for Next.js page conventions
- ESM only; no CommonJS

### Tests
- TS: `vitest` per package
- Rust: `cargo test`, integration tests use a real Postgres via Docker (no DB mocks)
- Run all tests with `pnpm -r test` and `cargo test --workspace`
- Tests must pass before any commit you create

---

## How to make changes safely

When asked to add or modify code:

1. **Read the relevant doc section first.** Touching the indexer? Read `docs/ARCHITECTURE.md` §2. Touching the API? §4. SDK? §5.
2. **Check the invariants list above.** If your change would violate one, stop and surface the conflict to the user.
3. **Prefer reading neighboring code** to inventing patterns. Match what's already there unless the docs say otherwise.
4. **Run formatters and linters** after every meaningful change.
5. **Update docs in the same change** when the change has architectural implications. Code and docs drift is a project-killer; don't contribute to it.
6. **Don't add dependencies casually.** If a change adds a runtime dependency, explain why. Prefer the standard library or existing project deps.

---

## How to handle uncertainty

- If a design choice isn't covered by the docs, make a reasonable call and note it in `SCAFFOLD_NOTES.md` (or a similar pending-decisions file).
- If two docs conflict, surface the conflict to the user; do not pick a side silently.
- If a request seems to contradict the docs, ask: "the docs say X, you're asking for Y — is the doc wrong, or should I do this as an exception?"
- If you're about to make a structural change (move directories, add a workspace, change a build tool), stop and ask.

---

## What NOT to do

- Do not restructure the monorepo. The layout is in `docs/MONOREPO.md` and is settled.
- Do not introduce Turborepo, Nx, Lerna, or any other monorepo orchestrator. `pnpm -r` is sufficient.
- Do not introduce a shared `types/` or `shared/` package. The API's Zod schemas define the public shapes; the SDK consumes them via the `axon-explorer-api/types` entry point. One direction only (`api` → `sdk` → `web`).
- Do not switch frameworks. Hono is the API framework. Next.js is the frontend. alloy + tokio + sqlx is the indexer stack.
- Do not add ORM layers. The indexer uses `sqlx` with compile-time-checked queries. The API uses `pg` directly. No Prisma, no Drizzle, no Diesel.
- Do not generate placeholder content that pretends to be functional ("// TODO: implement" is fine; faking a return value that looks real is not).
- Do not auto-commit. Stage changes; let the user review and commit.

---

## Commit and PR hygiene

- Conventional commits: `feat(indexer): add reorg detection`, `fix(api): correct pagination cursor encoding`, `docs: update SPECS for ...`
- One logical change per commit. Don't bundle unrelated work.
- Don't include the AI agent's signature or attribution in commit messages. Commits should read as if written by a developer.

---

## A note on humility

This project has had substantial design work before any code existed. The docs are the result of that work and are not just suggestions. If you find yourself wanting to "improve" the architecture, "simplify" the structure, or "modernize" a choice — the right move is to ask the user first, not to act on it. Many of the decisions are deliberately conservative for v1 ship velocity, and what looks like improvement is often unnecessary churn.

Build what's asked. Surface what's unclear. Trust the docs.
