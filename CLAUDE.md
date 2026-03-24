# Claude Code Symphony — Contributor Orientation

## Module overview

TypeScript/Node.js 20+ long-running orchestration service that polls Linear, creates per-issue workspaces, and spawns Claude Code CLI subprocesses to execute the work. It is a scheduler and runner only — all ticket writes happen inside the agent session via the `linear_graphql` MCP tool. A correct change is scoped to one layer, adds or updates a unit test, and leaves `LINEAR_API_KEY` absent from every prompt, log line, and session transcript.

## Reference docs

| File | Purpose |
|------|---------|
| `ARCHITECTURE.md` | Full system architecture — component map, layer descriptions, data flow, file structure, and all 9 deviation explanations with rationale. Source of truth for design decisions. |
| `CC_SYMPHONY_SPEC.md` | Language-agnostic spec with all CCS deviations baked in. Reference when upstream SPEC behavior is unclear. |
| `SPEC-DEVIATIONS.md` | Deviation register — maps each D-1 through D-9 to the upstream SPEC section it replaces, with before/after and rationale. |

## Commands

Use `pnpm` as the preferred package manager. Fall back to `npx` or `npm` only if `pnpm` is not available.

```bash
# Build
pnpm run build

# Typecheck
pnpm exec tsc --noEmit

# Test (unit)
pnpm exec vitest run

# Test (integration)
SYMPHONY_LIVE_TEST=1 pnpm exec vitest run tests/integration

# Run
pnpm exec tsx src/index.ts

# Run with HTTP dashboard
pnpm exec tsx src/index.ts --port 8080
```

## Architecture — module internals

`src/config/` — owns `WORKFLOW.md` parsing, Zod schema validation, `~`/`$VAR` path expansion, and `chokidar` hot-reload. Must not import from any other `src/` layer.

`src/tracker/` — owns all Linear GraphQL queries (candidate fetch, state refresh, terminal cleanup) and issue normalization. Must not perform client-side state mutations or import from `src/orchestrator/`.

`src/workspace/` — owns per-issue directory lifecycle, hook execution (`after_create`, `before_agent`, `after_complete`), and writing `.mcp-symphony.json` before every agent spawn. Must not spawn the agent process or import from `src/agent/`.

`src/agent/` — owns Claude CLI subprocess spawn, stdin prompt delivery, stream-json line parsing, session-id capture, and `--resume` continuation. Must not write to the workspace directory or own retry logic.

`src/orchestrator/` — owns all mutable runtime state (`running`, `claimed`, `retryAttempts`), the poll tick, dispatch eligibility, stall detection, and the two-mode retry queue. Must not perform filesystem operations or GraphQL calls directly — it delegates to `src/workspace/`, `src/tracker/`, and `src/agent/`.

`src/mcp/` — owns the standalone stdio MCP server process that exposes `linear_graphql`. Must not be imported by any other `src/` layer at runtime; it is launched by Claude Code via `--mcp-config`, not by the orchestrator.

`src/tui/` — owns ANSI terminal rendering (`renderer.ts` is a pure `state → string` function) and the controller (alternate screen, SIGWINCH, 1 s tick). Must not import from `src/server/` or mutate orchestrator state.

`src/server/` — owns the optional Express HTTP API (`GET /api/v1/state`, `GET /api/v1/:id`, `POST /api/v1/refresh`). Must not mutate orchestrator state directly — read-only access to a snapshot only; `POST /refresh` queues a signal, it does not execute inline.

`src/index.ts` — CLI entry point only. Wires layers, parses args, starts the orchestrator. Must not contain business logic.

`tests/unit/` — per-module unit tests, no env gates, run on every `vitest run`.

`tests/integration/` — gated on `SYMPHONY_LIVE_TEST=1`; spawns a real `claude` process against a mock Linear API.

## Conventions

- **Naming**: files use `camelCase.ts`; exported classes use `PascalCase`; exported functions use `camelCase`
- **Naming**: domain types (`LinearIssue`, `RunningEntry`, `RetryEntry`, `OrchestratorState`) live in `types.ts` within their layer
- **Errors**: errors surface as typed string literals (e.g. `"stall_timeout"`, `"workspace_create_failed"`); never throw bare `Error` objects across layer boundaries
- **Logging**: all log calls include `{ issue_id, issue_identifier }` for issue-scoped events and additionally `{ session_id }` for agent session events; use Pino, not `console.log`
- **Tests**: test files mirror the source path — `src/config/loader.ts` → `tests/unit/config/loader.test.ts`
- **Imports**: no circular imports across layers; dependency direction is `orchestrator → {tracker, workspace, agent} → config`

## Hard rules

- Never pass the rendered prompt as a positional CLI argument to `claude` — always write it to `proc.stdin` and call `proc.stdin.end()`. Positional prompts cause `ENAMETOOLONG` when `--mcp-config` is present.
- Always include `--verbose` when using `--output-format stream-json`. Omitting it produces an immediate CLI error.
- Never add `inverseRelations(type: "blocks")` to any Linear GraphQL query — Linear rejects the `type` argument with HTTP 400. Filter blocker relations client-side on `relations.nodes`.
- Never use `nodes(ids: [...])` for Linear state refresh — Linear has no Relay `nodes` root field. Use `issues(filter: { id: { in: $ids } })`.
- Never write `LINEAR_API_KEY` into a prompt string, a log line, or any file readable by the agent session. It must exist only in the MCP server's environment block inside `.mcp-symphony.json`.
- Never import `src/mcp/` from any other `src/` layer. The MCP server is a separate process launched by Claude Code, not by the orchestrator.
- Never merge a change that drops test coverage below 80 % or causes `npx tsc --noEmit` to fail.
