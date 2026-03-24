# Claude Code Symphony — Architecture Document

> **Relationship to upstream:** This document describes the Claude Code port of the [OpenAI Symphony](https://github.com/openai/symphony/blob/main/SPEC.md) orchestration service. It supersedes the upstream SPEC wherever a deviation is recorded. Every deviation from the original SPEC is called out explicitly; everything else follows the upstream design.

---

## 1. System Purpose

Claude Code Symphony (CCS) is a long-running local orchestration service that:

- Continuously polls a Linear project for issues in configured active states
- Creates an isolated per-issue workspace for each dispatched issue
- Spawns a Claude Code CLI subprocess inside that workspace for each issue
- Surfaces operator-visible status via a TUI and optional HTTP API
- Recovers from failures via exponential back-off retry without a persistent database

The service is a **scheduler and runner only**. Ticket writes (state transitions, comments, PR links) are performed by the Claude agent using tools available in the MCP server injected per workspace.

---

## 2. Stack

| Concern | Choice |
|---|---|
| Language | TypeScript (strict mode) |
| Runtime | Node.js 20+ |
| Coding agent | Claude Code CLI (`claude` binary) — **replaces Codex app-server** |
| Issue tracker | Linear (GraphQL API) |
| Config format | `WORKFLOW.md` (YAML front-matter + Liquid prompt body) |
| Schema validation | Zod |
| Testing | Vitest, ≥80 % coverage |
| Logging | Pino structured JSON, file sink when TUI is active |
| Dashboard | Raw ANSI TUI (no blessed/ink), optional HTTP JSON API |

---

## 3. High-Level Component Map

```
┌─────────────────────────────────────────────────────────────────┐
│                      Claude Code Symphony                       │
│                                                                 │
│  ┌──────────────┐   ┌──────────────┐   ┌────────────────────┐  │
│  │ Config Layer │   │ Tracker Layer│   │  Workspace Layer   │  │
│  │ loader.ts    │   │  linear.ts   │   │  manager.ts        │  │
│  │ schema.ts    │   │  types.ts    │   │  mcp.ts            │  │
│  │ watcher.ts   │   │              │   │                    │  │
│  │ resolver.ts  │   │              │   │                    │  │
│  └──────┬───────┘   └──────┬───────┘   └────────┬───────────┘  │
│         │                 │                     │              │
│         └──────────┬──────┴─────────────────────┘              │
│                    │                                           │
│          ┌─────────▼─────────┐                                │
│          │   Orchestrator    │                                │
│          │   index.ts        │                                │
│          │   reconciler.ts   │                                │
│          │   dispatcher.ts   │                                │
│          │   retry.ts        │                                │
│          └─────────┬─────────┘                                │
│                    │                                           │
│         ┌──────────▼──────────┐                               │
│         │   Agent Runner      │                               │
│         │   runner.ts         │  ← Claude CLI subprocess      │
│         │   types.ts          │    (not Codex app-server)     │
│         └──────────┬──────────┘                               │
│                    │ per-workspace                             │
│         ┌──────────▼──────────┐                               │
│         │   MCP Server        │                               │
│         │   linear-graphql-   │  ← stdio process injected     │
│         │   server.ts         │    via --mcp-config           │
│         └─────────────────────┘                               │
│                                                               │
│  ┌──────────────┐   ┌───────────────────────────────────────┐ │
│  │  TUI Layer   │   │         HTTP API Layer                │ │
│  │  renderer.ts │   │  GET /   GET /api/v1/state            │ │
│  │  controller  │   │  GET /api/v1/:id  POST /api/v1/refresh│ │
│  └──────────────┘   └───────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

---

## 4. Layer Descriptions

### 4.1 Config Layer (`src/config/`)

**Upstream role:** Parse `WORKFLOW.md` YAML front-matter into typed config; render Liquid prompt body per issue.

**CCS implementation:**

| File | Responsibility |
|---|---|
| `loader.ts` | Reads `WORKFLOW.md`, splits front-matter via `gray-matter`, returns `{ config, renderPrompt }` |
| `schema.ts` | Zod schema — uses `agent` block instead of upstream `codex` block (Deviation 7) |
| `resolver.ts` | Expands `~` and `$ENV_VAR` in path fields |
| `watcher.ts` | `chokidar` file watcher; emits `reload` events to orchestrator on change |

**Key schema difference vs upstream:**

```yaml
# Upstream SPEC — Codex-specific block (not used here)
codex:
  command: codex app-server
  approval_policy: never
  thread_sandbox: workspace-write

# CCS — Claude Code equivalent
agent:
  command: claude
  dangerously_skip_permissions: true
  max_concurrent_agents: 10
  max_turns: 20
  stall_timeout_ms: 300000
  normal_retry_delay_ms: 1000
  abnormal_retry_base_ms: 10000
  abnormal_retry_max_ms: 300000
```

Dynamic reload: on `WORKFLOW.md` change, the watcher fires and the orchestrator re-applies config without restart. Invalid reloads keep the last known good config.

---

### 4.2 Tracker Layer (`src/tracker/`)

**Upstream role:** Fetch candidate issues, refresh issue states for reconciliation, list terminal issues for startup cleanup.

**CCS implementation follows the upstream model but corrects three broken Linear queries (Deviations 2, 4, 5):**

#### Candidate Issue Query

```graphql
# WRONG (upstream) — Linear rejects type argument on inverseRelations
inverseRelations(type: "blocks") { ... }

# CORRECT (CCS) — fetch all relations, filter client-side
query CandidateIssues($projectId: String!, $states: [String!]!) {
  issues(filter: {
    project: { id: { eq: $projectId } }
    state: { name: { in: $states } }
  }) {
    nodes {
      id identifier title description priority createdAt
      state { id name type }
      relations {
        nodes {
          type
          relatedIssue { id identifier state { name type } }
        }
      }
    }
  }
}
```

Client-side blocker detection:

```typescript
function hasUnresolvedBlockers(issue: LinearIssue): boolean {
  return issue.relations.nodes.some(rel =>
    rel.type === 'blocks' &&
    rel.relatedIssue.state.type !== 'completed' &&
    rel.relatedIssue.state.type !== 'cancelled'
  );
}
```

#### State Refresh Query

```graphql
# WRONG (upstream) — Linear has no Relay nodes() root field
query { nodes(ids: $ids) { ... on Issue { id state { name } } } }

# CORRECT (CCS)
query RefreshIssueStates($ids: [ID!]!) {
  issues(filter: { id: { in: $ids } }) {
    nodes { id state { name type } }
  }
}
```

---

### 4.3 Workspace Layer (`src/workspace/`)

**Upstream role:** Map issue identifiers to workspace directories, run lifecycle hooks, clean up terminal workspaces.

**CCS implementation** adds one responsibility not in the upstream: writing a per-workspace MCP config file before agent spawn (Deviation 6).

| File | Responsibility |
|---|---|
| `manager.ts` | Create/reuse/destroy workspace directories; run hooks (`after_create`, `before_agent`, `after_complete`) |
| `mcp.ts` | Write `.mcp-symphony.json` into each workspace before agent spawn |

MCP config written per workspace:

```typescript
const config = {
  mcpServers: {
    'symphony-linear': {
      command: 'node',
      args: [path.resolve(__dirname, '../mcp/linear-graphql-server.js')],
      env: {
        LINEAR_API_KEY: linearApiKey,       // never appears in prompt
        LINEAR_ENDPOINT: 'https://api.linear.app/graphql',
      },
    },
  },
};
await fs.writeFile(path.join(workspacePath, '.mcp-symphony.json'), JSON.stringify(config, null, 2));
```

Workspace safety invariants (same as upstream):
- Path must stay under configured `workspace.root`
- Workspace key uses only `[A-Za-z0-9._-]`, other characters replaced with `_`
- Agent `cwd` must equal the per-issue workspace path

---

### 4.4 Agent Runner (`src/agent/`)

**Upstream role:** Start the coding-agent subprocess, stream events back to the orchestrator, track tokens and session state.

**CCS deviation:** The upstream SPEC uses Codex's JSON-RPC 2.0 `app-server` protocol over stdio. Claude Code has no equivalent. CCS uses the Claude CLI exec interface instead (Deviations 1, 2, 3).

#### Spawn Contract

```typescript
const args = [
  '--print',
  '--verbose',                          // required with stream-json (Deviation 3)
  '--output-format', 'stream-json',
  '--dangerously-skip-permissions',
  '--mcp-config', mcpConfigPath,
];
if (sessionId) args.push('--resume', sessionId);  // multi-turn resume (Deviation 1)

const proc = spawn('claude', args, {
  cwd: workspacePath,
  stdio: ['pipe', 'pipe', 'pipe'],
});

// Always pipe via stdin — never pass as positional arg (Deviation 2)
proc.stdin.write(renderedPrompt);
proc.stdin.end();
```

Why stdin-only: when `--mcp-config` is present, the Claude CLI treats a positional string as a **file path**, producing `ENAMETOOLONG` for prompts over ~255 characters.

Why `--verbose`: Claude CLI enforces the rule `--output-format stream-json` requires `--verbose` when used with `--print`. Omitting it produces an immediate error.

#### Stream Parsing

Output is newline-delimited JSON. Each line is one event:

| Event type | Action |
|---|---|
| `system` | Extract `session_id` |
| `assistant` | Update `last_event_timestamp` |
| `result` | Extract `usage.input_tokens` + `usage.output_tokens` |
| `error` | Trigger abnormal retry |

```typescript
let buffer = '';
proc.stdout.on('data', (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      handleStreamEvent(event, runningEntry);
    } catch { /* skip malformed line */ }
  }
});
```

#### Session Resume

```typescript
// First turn: no --resume; capture session_id from 'system' event
// Subsequent turns within same issue:
if (sessionId) args.push('--resume', sessionId);
```

---

### 4.5 Orchestrator (`src/orchestrator/`)

**Upstream role:** Single-authority poll loop, dispatch, reconciliation, retry queue.

**CCS implementation** follows the upstream state machine exactly. No deviations in orchestration logic — only in how it calls the agent runner and tracker.

| File | Responsibility |
|---|---|
| `index.ts` | Main orchestrator class; owns all mutable state |
| `reconciler.ts` | Stall detection; tracker state refresh per running issue |
| `dispatcher.ts` | Eligibility check (state, blockers, concurrency, priority sort) |
| `retry.ts` | Two-mode retry queue: normal (1 s fixed) + abnormal (10 s × 2^n, capped) |

**Orchestrator internal states** (not the same as Linear states):

```
Unclaimed → Claimed → Running → Released
                ↕
           RetryQueued
```

**Dispatch eligibility** (all conditions must be true):
1. Issue has `id`, `identifier`, `title`, `state`
2. State is in `active_states` and not in `terminal_states`
3. Not already in `running` or `claimed`
4. Global concurrency slots available
5. Per-state concurrency slots available
6. If state is `Todo`: no unresolved blockers

**Retry backoff:**
- Normal (clean exit): 1 000 ms fixed delay, attempt = 1
- Abnormal (error/stall/timeout): `min(10000 × 2^(attempt-1), abnormal_retry_max_ms)`

---

### 4.6 MCP Server (`src/mcp/`)

**Upstream role:** The upstream SPEC delivered `linear_graphql` as a client-side tool via the Codex app-server protocol.

**CCS deviation:** Implemented as a standalone stdio MCP server, injected per workspace via `--mcp-config` (Deviation 6). The API key is injected into the MCP server's environment — it never appears in the prompt or session transcript.

Exposed tool contract:

```typescript
linear_graphql(query: string, variables?: object): GraphQLResponse
```

- `query` must be a non-empty string containing exactly one GraphQL operation
- `variables` optional JSON object
- Transport success + no GraphQL `errors` → `{ success: true, data }`
- GraphQL `errors` present → `{ success: false, errors, data }`
- Invalid input / missing auth / transport failure → `{ success: false, error }`

---

### 4.7 TUI Layer (`src/tui/`)

Pure renderer architecture: state → ANSI string. The renderer has no side effects; the controller drives refresh.

| File | Responsibility |
|---|---|
| `renderer.ts` | `renderState(state: OrchestratorState): string` — pure function |
| `controller.ts` | Alternate screen entry/exit, cursor hide/restore, SIGWINCH resize, 1 s refresh tick |

No blessed or ink dependency. Raw escape codes only.

---

### 4.8 HTTP API Layer (`src/server/`)

Optional. Enabled when `server.port` is set in `WORKFLOW.md` front-matter or `--port` CLI flag is provided.

| Route | Method | Description |
|---|---|---|
| `/` | GET | Human-readable dashboard (HTML or redirect to `/api/v1/state`) |
| `/api/v1/state` | GET | Full orchestrator snapshot (running, retrying, token totals, rate limits) |
| `/api/v1/:issue_identifier` | GET | Per-issue runtime detail; `404` if unknown |
| `/api/v1/refresh` | POST | Queue immediate poll + reconcile cycle; `202 Accepted` |

---

### 4.9 Entry Point (`src/index.ts`)

```bash
# Default WORKFLOW.md in cwd
npx tsx src/index.ts

# Custom workflow path
npx tsx src/index.ts /path/to/WORKFLOW.md

# With HTTP dashboard
npx tsx src/index.ts --port 8080

# With custom log directory
npx tsx src/index.ts --logs-root /var/log/symphony

# Compiled
npm run build && ./dist/index.js WORKFLOW.md
```

Required environment variable: `LINEAR_API_KEY=lin_api_xxxx`

---

## 5. Data Flow: Issue Lifecycle

```
Linear poll
    │
    ▼
fetch_candidate_issues()
    │  client-side blocker filter
    ▼
dispatch_issue(issue)
    │
    ├─ workspace_manager.create(issue.identifier)
    │       └─ write .mcp-symphony.json
    │       └─ run after_create hook
    │
    ├─ run before_agent hook
    │
    ├─ render Liquid prompt
    │
    ├─ spawn claude CLI (stdin ← prompt)
    │       └─ parse stream-json events
    │       └─ capture session_id
    │       └─ track tokens + heartbeat
    │
    ├─ [multi-turn] claude --resume <session_id>
    │
    └─ worker exit
            ├─ normal  → schedule 1 s continuation retry
            └─ abnormal → schedule exponential back-off retry
                              │
                              └─ orchestrator reconcile loop
                                      ├─ stall detection (stall_timeout_ms)
                                      └─ tracker state refresh
                                              ├─ terminal → cleanup workspace
                                              ├─ active   → update snapshot
                                              └─ other    → stop, no cleanup
```

---

## 6. Rework Flow (Deviation 8)

The upstream SPEC's Rework instruction is: close PR, delete notes, new branch from main, reimplement from scratch. This is replaced with incremental patching.

**CCS Rework flow (encoded in WORKFLOW.md template):**
1. Read all review comments on the existing PR via `linear_graphql`
2. Checkout the **existing branch** — do NOT create a new branch from main
3. Apply targeted, minimal changes addressing each review comment
4. Push to the same branch (same PR updates automatically)
5. Update workpad comment with a summary of what changed
6. Transition issue back to "Human Review"

The PR is never closed. Prior work is never discarded.

---

## 7. File Structure

```
symphony-claude/
├── src/
│   ├── config/
│   │   ├── loader.ts        # WORKFLOW.md parser + Liquid renderer
│   │   ├── schema.ts        # Zod schemas (agent block, not codex)
│   │   ├── watcher.ts       # chokidar hot-reload
│   │   └── resolver.ts      # ~ and $VAR expansion
│   ├── tracker/
│   │   ├── linear.ts        # GraphQL client (3 corrected queries)
│   │   └── types.ts         # LinearIssue, LinearState, etc.
│   ├── workspace/
│   │   ├── manager.ts       # create / destroy / cleanup + hooks
│   │   └── mcp.ts           # per-workspace .mcp-symphony.json writer
│   ├── agent/
│   │   ├── runner.ts        # Claude CLI spawn + stream parser + session resume
│   │   └── types.ts         # RunningEntry, StreamEvent, etc.
│   ├── orchestrator/
│   │   ├── index.ts         # main orchestrator class + mutable state
│   │   ├── reconciler.ts    # stall detection + tracker state refresh
│   │   ├── dispatcher.ts    # eligibility + priority sort + blocker check
│   │   └── retry.ts         # two-mode retry queue
│   ├── mcp/
│   │   └── linear-graphql-server.ts  # standalone MCP stdio server
│   ├── tui/
│   │   ├── renderer.ts      # pure state → ANSI string
│   │   └── controller.ts    # alternate screen, cursor, SIGWINCH
│   ├── server/
│   │   └── index.ts         # optional HTTP API (Express/Hono)
│   └── index.ts             # CLI entry point
├── tests/
│   ├── unit/                # per-module unit tests
│   └── integration/         # gated on SYMPHONY_LIVE_TEST=1
├── WORKFLOW.md              # example workflow for this repo
├── ARCHITECTURE.md          # this document
├── CC_SYMPHONY_SPEC.md      # full language-agnostic spec with deviations baked in
├── SPEC-DEVIATIONS.md       # deviation register (source of truth for changes)
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

---

## 8. Deviation Register Summary

| ID | SPEC Section | Original | CCS Implementation | Reason |
|---|---|---|---|---|
| D-1 | §10 Agent runner | Codex app-server JSON-RPC 2.0 over stdio | `claude` CLI subprocess + `--output-format stream-json` | No app-server protocol in Claude Code |
| D-2 | §10.1 Prompt delivery | Positional argument to agent binary | Always pipe via stdin; never positional | `--mcp-config` causes positional arg to be treated as a file path → ENAMETOOLONG |
| D-3 | §10.1 CLI flags | No `--verbose` mentioned | `--verbose` required alongside `stream-json` | Undocumented CLI validation rule; omitting it crashes with an immediate error |
| D-4 | §11.2 Blocker query | `inverseRelations(type: "blocks")` | Fetch all relations, filter client-side | Linear rejects `type` arg on `inverseRelations` → HTTP 400 |
| D-5 | §11.2 State refresh | `nodes(ids: [...])` Relay root field | `issues(filter: { id: { in: $ids } })` | Linear has no Relay `nodes` root field |
| D-6 | §10.5 linear_graphql | Delivered via app-server tool advertisement | Per-workspace MCP stdio server + `--mcp-config` | No app-server protocol; MCP is the equivalent |
| D-7 | §5.3.6 Config schema | `codex` block | `agent` block | Different permission model; renamed for clarity |
| D-8 | Rework flow | Close PR, new branch, full reimplementation | Checkout existing branch, incremental patch | Full reset discards prior work for trivial review changes |
| D-9 | §17 Testing | No test guidance | Integration tests gated on `SYMPHONY_LIVE_TEST=1` | Three-bug cascade only reproducible end-to-end |

---

## 9. Quality Gates

- `npx vitest run` must pass before any phase is considered complete
- `npm run build` must produce no TypeScript errors
- Coverage must reach ≥ 80 % lines/functions/branches
- `LINEAR_API_KEY` must never appear in client-side code or agent prompts
- All 9 deviations documented in `SPEC-DEVIATIONS.md` must be reflected in implementation
