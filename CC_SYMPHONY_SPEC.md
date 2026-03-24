# Claude Code Symphony — Service Specification

**Status:** Working Draft v1 (Claude Code port)
**Upstream:** [OpenAI Symphony SPEC.md](https://github.com/openai/symphony/blob/main/SPEC.md) (language-agnostic draft v1)
**Deviation register:** `SPEC-DEVIATIONS.md`

> This specification is a complete, self-contained document. It incorporates all nine deviations from the upstream SPEC and does not require the reader to cross-reference the original. Where this document differs from the upstream SPEC, the difference is called out in a `> DEVIATION` block with the registered ID.

---

## 1. Problem Statement

Claude Code Symphony is a long-running automation service that continuously reads work from a Linear issue tracker, creates an isolated workspace for each issue, and runs a Claude Code CLI session for that issue inside the workspace.

The service solves four operational problems:

- It turns issue execution into a repeatable daemon workflow instead of manual scripts.
- It isolates agent execution in per-issue workspaces so agent commands run only inside per-issue workspace directories.
- It keeps the workflow policy in-repo (`WORKFLOW.md`) so teams version the agent prompt and runtime settings with their code.
- It provides enough observability to operate and debug multiple concurrent agent runs.

**Important boundary:**

- Symphony is a scheduler/runner and tracker reader.
- Ticket writes (state transitions, comments, PR links) are performed by the coding agent using the `linear_graphql` MCP tool injected per workspace.
- A successful run may end at a workflow-defined handoff state (for example `Human Review`), not necessarily `Done`.

---

## 2. Goals and Non-Goals

### 2.1 Goals

- Poll the issue tracker on a fixed cadence and dispatch work with bounded concurrency.
- Maintain a single authoritative orchestrator state for dispatch, retries, and reconciliation.
- Create deterministic per-issue workspaces and preserve them across runs.
- Stop active runs when issue state changes make them ineligible.
- Recover from transient failures with exponential backoff.
- Load runtime behavior from a repository-owned `WORKFLOW.md` contract.
- Expose operator-visible observability (structured logs, TUI, optional HTTP API).
- Support restart recovery without requiring a persistent database.

### 2.2 Non-Goals

- Rich web UI or multi-tenant control plane.
- General-purpose workflow engine or distributed job scheduler.
- Built-in business logic for how to edit tickets, PRs, or comments. (That logic lives in the workflow prompt and agent tooling.)
- Mandating sandbox controls beyond what Claude Code and the host OS provide.

---

## 3. System Overview

### 3.1 Main Components

1. **Workflow Loader** (`src/config/loader.ts`)
   - Reads `WORKFLOW.md`
   - Parses YAML front matter with `gray-matter`
   - Returns `{ config, renderPrompt }` where `renderPrompt` is a Liquid template renderer

2. **Config Layer** (`src/config/schema.ts`, `resolver.ts`, `watcher.ts`)
   - Typed getters for workflow config values via Zod schema
   - Applies defaults and `$VAR` / `~` expansion
   - Hot-reloads `WORKFLOW.md` via `chokidar`

3. **Issue Tracker Client** (`src/tracker/linear.ts`)
   - Fetches candidate issues in active states
   - Fetches current states for specific issue IDs (reconciliation)
   - Fetches terminal-state issues during startup cleanup
   - Normalizes Linear payloads into the stable `LinearIssue` model
   - Filters blocker relations **client-side** (see D-4)

4. **Orchestrator** (`src/orchestrator/`)
   - Owns the poll tick
   - Owns the in-memory runtime state
   - Decides which issues to dispatch, retry, stop, or release

5. **Workspace Manager** (`src/workspace/manager.ts`)
   - Maps issue identifiers to workspace paths
   - Ensures per-issue workspace directories exist
   - Runs workspace lifecycle hooks
   - Cleans workspaces for terminal issues

6. **MCP Config Writer** (`src/workspace/mcp.ts`)
   - Writes `.mcp-symphony.json` into each workspace before agent spawn
   - Injects `LINEAR_API_KEY` into MCP server environment (never into the prompt)

   > **DEVIATION D-6:** The upstream SPEC delivers `linear_graphql` via the Codex app-server protocol tool advertisement mechanism. CCS has no app-server protocol. Instead, a per-workspace MCP stdio server is injected via `--mcp-config`. See Section 10.

7. **Agent Runner** (`src/agent/runner.ts`)
   - Spawns Claude Code CLI as a subprocess
   - Streams `stream-json` events to the orchestrator
   - Manages session IDs and multi-turn resume

   > **DEVIATION D-1:** The upstream SPEC uses a Codex app-server JSON-RPC 2.0 subprocess over stdio. CCS uses `claude --print --verbose --output-format stream-json --dangerously-skip-permissions --mcp-config <path>` instead.

8. **MCP Server** (`src/mcp/linear-graphql-server.ts`)
   - Standalone stdio MCP process exposing `linear_graphql(query, variables?)`
   - Launched by Claude Code, not by the orchestrator directly

9. **TUI** (`src/tui/`)
   - Raw ANSI dashboard, pure `state → string` render function
   - 1 second refresh, no blessed/ink

10. **HTTP API** (`src/server/`)
    - Optional. Enabled via `server.port` in `WORKFLOW.md` or `--port` CLI flag
    - Routes: `GET /`, `GET /api/v1/state`, `GET /api/v1/:issue_identifier`, `POST /api/v1/refresh`

11. **Entry Point** (`src/index.ts`)
    - Parses CLI args, loads workflow path, wires all layers

### 3.2 Stack

| Concern | Technology |
|---|---|
| Language | TypeScript (strict mode) |
| Runtime | Node.js 20+ |
| Coding agent | Claude Code CLI (`claude` binary) |
| Tracker | Linear (GraphQL API) |
| Config | YAML front-matter + Liquid (gray-matter + liquidjs) |
| Schema validation | Zod |
| Testing | Vitest ≥ 80 % coverage |
| Logging | Pino (structured JSON, file sink when TUI active) |
| Dashboard | Raw ANSI TUI + optional HTTP API |

---

## 4. Core Domain Model

### 4.1 Entities

#### 4.1.1 Issue (Normalized)

```typescript
interface LinearIssue {
  id: string;                  // tracker-internal stable ID
  identifier: string;          // human-readable key, e.g. "ABC-123"
  title: string;
  description: string | null;
  priority: number | null;     // lower = higher priority; null sorts last
  state: {
    id: string;
    name: string;              // e.g. "Todo", "In Progress"
    type: string;              // e.g. "started", "completed", "cancelled"
  };
  relations: {
    nodes: Array<{
      type: string;
      relatedIssue: {
        id: string;
        identifier: string;
        state: { name: string; type: string };
      };
    }>;
  };
  createdAt: string | null;
}
```

`blocked_by` is derived at runtime by filtering `relations.nodes` where `type === "blocks"` and the related issue state type is not `completed` or `cancelled`.

#### 4.1.2 Workflow Definition

```typescript
interface LoadedWorkflow {
  config: WorkflowConfig;               // parsed + validated YAML front matter
  template: string;                     // Liquid template body (trimmed)
  renderPrompt: (ctx: IssueContext) => Promise<string>;
}
```

#### 4.1.3 WorkflowConfig (Typed)

```typescript
interface WorkflowConfig {
  tracker: {
    kind: 'linear';
    project_slug: string;
    api_key?: string;                    // falls back to LINEAR_API_KEY env var
    active_states: string[];             // default: ['Todo', 'In Progress', 'Merging', 'Rework']
    terminal_states: string[];           // default: ['Done', 'Cancelled', 'Duplicate']
    poll_interval_ms: number;            // default: 30000
  };
  workspace: {
    root: string;                        // ~ and $VAR expanded
  };
  hooks: {
    after_create?: string;
    before_agent?: string;
    after_complete?: string;
  };
  agent: {
    command: string;                     // default: 'claude'
    dangerously_skip_permissions: boolean; // default: true
    max_concurrent_agents: number;       // default: 10
    max_turns: number;                   // default: 20
    stall_timeout_ms: number;            // default: 300000
    normal_retry_delay_ms: number;       // default: 1000
    abnormal_retry_base_ms: number;      // default: 10000
    abnormal_retry_max_ms: number;       // default: 300000
  };
  server: {
    port?: number;
  };
}
```

> **DEVIATION D-7:** The upstream SPEC uses a `codex` block with `command: codex app-server`, `approval_policy`, `thread_sandbox`, `turn_sandbox_policy`. CCS replaces this with an `agent` block using Claude Code CLI flags. The `dangerously_skip_permissions` boolean maps to `--dangerously-skip-permissions`.

#### 4.1.4 Workspace

```typescript
interface Workspace {
  path: string;          // absolute path to workspace directory
  workspaceKey: string;  // sanitized issue identifier
  createdNow: boolean;   // true only when directory was created this call
}
```

#### 4.1.5 RunningEntry

```typescript
interface RunningEntry {
  issueId: string;
  issueIdentifier: string;
  issue: LinearIssue;
  sessionId: string | null;     // captured from 'system' stream event
  lastEventAt: Date | null;
  startedAt: Date;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  turnCount: number;
  attempt: number | null;
}
```

#### 4.1.6 RetryEntry

```typescript
interface RetryEntry {
  issueId: string;
  identifier: string;
  attempt: number;            // 1-based
  dueAtMs: number;            // monotonic clock
  error: string | null;
}
```

#### 4.1.7 OrchestratorState

```typescript
interface OrchestratorState {
  pollIntervalMs: number;
  maxConcurrentAgents: number;
  running: Map<string, RunningEntry>;  // keyed by issue ID
  claimed: Set<string>;
  retryAttempts: Map<string, RetryEntry>;
  completed: Set<string>;              // bookkeeping only
  tokenTotals: { input: number; output: number; total: number; secondsRunning: number };
}
```

### 4.2 Normalization Rules

- **Workspace key:** replace any character not in `[A-Za-z0-9._-]` with `_`
- **Issue state comparison:** lowercase before comparing to `active_states` / `terminal_states`
- **Session ID:** `<session_id>` captured from the `system` stream-json event
- **Labels:** normalize to lowercase
- **Blocked-by:** derived from `relations.nodes` where `type === "blocks"` and `relatedIssue.state.type` is neither `"completed"` nor `"cancelled"`

---

## 5. Workflow Specification (`WORKFLOW.md`)

### 5.1 File Format

`WORKFLOW.md` is a Markdown file with YAML front matter.

Parsing rules:
- If the file starts with `---`, parse lines until the next `---` as YAML front matter
- Remaining lines are the Liquid prompt template body
- YAML front matter must decode to an object; non-object YAML is an error
- Prompt body is trimmed before use
- If front matter is absent, treat the entire file as prompt body and use an empty config map

### 5.2 Front Matter Schema

Top-level keys: `tracker`, `workspace`, `hooks`, `agent`, `server`

Unknown keys are ignored for forward compatibility.

Full Zod schema:

```typescript
const WorkflowSchema = z.object({
  tracker: z.object({
    kind: z.literal('linear'),
    project_slug: z.string().min(1),
    api_key: z.string().optional(),
    active_states: z.array(z.string()).default(['Todo', 'In Progress', 'Merging', 'Rework']),
    terminal_states: z.array(z.string()).default(['Done', 'Cancelled', 'Duplicate']),
    poll_interval_ms: z.number().int().positive().default(30_000),
  }),
  workspace: z.object({
    root: z.string().transform(expandPath),
  }),
  hooks: z.object({
    after_create: z.string().optional(),
    before_agent: z.string().optional(),
    after_complete: z.string().optional(),
  }).default({}),
  agent: z.object({
    command: z.string().default('claude'),
    dangerously_skip_permissions: z.boolean().default(true),
    max_concurrent_agents: z.number().int().positive().default(10),
    max_turns: z.number().int().positive().default(20),
    stall_timeout_ms: z.number().int().positive().default(300_000),
    normal_retry_delay_ms: z.number().int().positive().default(1_000),
    abnormal_retry_base_ms: z.number().int().positive().default(10_000),
    abnormal_retry_max_ms: z.number().int().positive().default(300_000),
  }).default({}),
  server: z.object({
    port: z.number().int().positive().optional(),
  }).default({}),
});
```

### 5.3 Prompt Template Contract

The Liquid body is rendered per issue before each agent spawn.

Template variables available:
- `issue` — all normalized `LinearIssue` fields
- `attempt` — `null` on first attempt; integer on retry or continuation

Rendering is **strict**: unknown variables and unknown filters are errors. Template errors fail only the affected run; the orchestrator retries.

### 5.4 Dynamic Reload

- `chokidar` watches `WORKFLOW.md` for changes
- On change: re-read, re-validate, re-apply to orchestrator without restart
- Invalid reload: keep last known good config; emit operator-visible error
- Reload applies to: future dispatch, retry scheduling, reconciliation decisions, hook execution, agent spawns
- In-flight agent sessions are not automatically restarted on config change

### 5.5 Dispatch Preflight Validation

Before each poll tick:
- Workflow file is readable and parseable
- `tracker.kind` is `linear`
- `tracker.api_key` is present (after `$VAR` resolution) or `LINEAR_API_KEY` env is set
- `tracker.project_slug` is present
- `agent.command` is non-empty

Validation failure: skip dispatch for the tick, keep reconciliation active, emit error.

---

## 6. Issue Tracker Client — Linear

### 6.1 Candidate Issue Query

> **DEVIATION D-4:** The upstream SPEC uses `inverseRelations(type: "blocks")` to filter blocker relations server-side. Linear's GraphQL schema does not accept a `type` argument on `inverseRelations` — it returns HTTP 400. CCS fetches all relations and filters client-side.

```graphql
query CandidateIssues($projectId: String!, $states: [String!]!) {
  issues(filter: {
    project: { id: { eq: $projectId } }
    state: { name: { in: $states } }
  }) {
    nodes {
      id
      identifier
      title
      description
      priority
      createdAt
      state { id name type }
      relations {
        nodes {
          type
          relatedIssue {
            id
            identifier
            state { name type }
          }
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

### 6.2 State Refresh Query

> **DEVIATION D-5:** The upstream SPEC uses `nodes(ids: [...])` — a Relay root field. Linear does not implement this. Querying it returns a GraphQL validation error. CCS uses `issues(filter: ...)` instead.

```graphql
query RefreshIssueStates($ids: [ID!]!) {
  issues(filter: { id: { in: $ids } }) {
    nodes {
      id
      state { name type }
    }
  }
}
```

### 6.3 Terminal Issues Query (Startup Cleanup)

```graphql
query TerminalIssues($projectId: String!, $states: [String!]!) {
  issues(filter: {
    project: { id: { eq: $projectId } }
    state: { name: { in: $states } }
  }) {
    nodes { id identifier }
  }
}
```

### 6.4 Error Handling

| Error class | Orchestrator behavior |
|---|---|
| Candidate fetch failure | Skip dispatch for this tick; retry next tick |
| State refresh failure | Keep workers running; retry next tick |
| Startup terminal cleanup failure | Log warning; continue startup |

---

## 7. Workspace Management

### 7.1 Workspace Layout

```
<workspace.root>/
└── <sanitized_issue_identifier>/    ← per-issue workspace
    └── .mcp-symphony.json           ← written before each agent spawn
```

`workspace.root` has `~` and `$VAR` expanded by `resolver.ts`.

### 7.2 Workspace Key Sanitization

Replace any character not in `[A-Za-z0-9._-]` with `_`. Use the result as the directory name.

### 7.3 Create-or-Reuse Algorithm

1. Derive `workspaceKey` from `issue.identifier`
2. Compute `workspacePath = path.join(workspaceRoot, workspaceKey)`
3. Validate `workspacePath` starts with `workspaceRoot` (path traversal check)
4. Ensure directory exists (`mkdir -p`)
5. Set `createdNow = true` only if the directory was newly created
6. If `createdNow`, run `after_create` hook if configured
7. Write `.mcp-symphony.json` (always, to reflect current API key / MCP server path)

### 7.4 MCP Config Injection

> **DEVIATION D-6:** In the upstream SPEC, `linear_graphql` is delivered to the agent via the Codex app-server protocol. CCS injects it as a per-workspace MCP server config.

```typescript
const config = {
  mcpServers: {
    'symphony-linear': {
      command: 'node',
      args: [path.resolve(__dirname, '../mcp/linear-graphql-server.js')],
      env: {
        LINEAR_API_KEY: linearApiKey,    // API key is never in the prompt
        LINEAR_ENDPOINT: 'https://api.linear.app/graphql',
      },
    },
  },
};
await fs.writeFile(
  path.join(workspacePath, '.mcp-symphony.json'),
  JSON.stringify(config, null, 2)
);
```

### 7.5 Hooks

| Hook | Trigger | Failure semantics |
|---|---|---|
| `after_create` | Once when workspace directory is newly created | Fatal to workspace creation |
| `before_agent` | Before each agent spawn | Fatal to the current run attempt |
| `after_complete` | After each agent exit (success or failure) | Logged and ignored |

Each hook executes as `bash -lc <script>` with `cwd` set to the workspace path. Default timeout: 60 000 ms.

### 7.6 Safety Invariants

1. Agent `cwd` must equal `workspacePath`
2. `workspacePath` must have `workspaceRoot` as a prefix
3. `workspaceKey` must be sanitized to `[A-Za-z0-9._-]`

---

## 8. Agent Runner — Claude Code CLI

> **DEVIATION D-1, D-2, D-3:** The upstream SPEC uses a Codex app-server JSON-RPC 2.0 subprocess. CCS uses the Claude Code CLI directly. See below for the three concrete sub-deviations.

### 8.1 Spawn Command

```typescript
const args: string[] = [
  '--print',
  '--verbose',                           // D-3: required with stream-json
  '--output-format', 'stream-json',
  '--dangerously-skip-permissions',
  '--mcp-config', mcpConfigPath,
];
if (sessionId) args.push('--resume', sessionId);

const proc = spawn(config.agent.command, args, {
  cwd: workspacePath,
  stdio: ['pipe', 'pipe', 'pipe'],
});

// D-2: Always pipe prompt via stdin. Never use a positional argument.
proc.stdin.write(renderedPrompt);
proc.stdin.end();
```

**Why stdin-only (D-2):** When `--mcp-config` is present, the Claude CLI treats a positional string argument as a **file path**, not a prompt. Any prompt longer than ~255 characters produces an `ENAMETOOLONG` error immediately.

**Why `--verbose` (D-3):** Claude CLI enforces the rule: `--output-format stream-json` requires `--verbose` when used with `--print`. This rule is undocumented; omitting it produces:
```
Error: When using --print, --output-format=stream-json requires --verbose
```

### 8.2 Stream-JSON Event Parsing

Output is newline-delimited JSON. Parse stdout line by line:

```typescript
let buffer = '';
proc.stdout.setEncoding('utf8');
proc.stdout.on('data', (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      handleStreamEvent(event, runningEntry);
    } catch { /* skip malformed lines */ }
  }
});
```

Key event types:

| Type | Action |
|---|---|
| `system` | Extract `session_id`; store on `RunningEntry` |
| `assistant` | Update `lastEventAt` timestamp |
| `result` | Extract `usage.input_tokens` + `usage.output_tokens` |
| `error` | Trigger abnormal retry path |

### 8.3 Session Resume (Multi-Turn)

```typescript
// First turn within an issue: no --resume
// session_id captured from 'system' event

// Subsequent turns within the same issue:
const args = [...baseArgs];
if (sessionId) args.push('--resume', sessionId);
```

The session ID persists across turns for the same issue, allowing the agent to continue with prior context rather than starting fresh.

### 8.4 Stall Detection

The orchestrator checks `lastEventAt` on every reconciliation tick:

```
elapsed = now - (lastEventAt ?? startedAt)
if elapsed > stall_timeout_ms → kill process, schedule retry
```

If `stall_timeout_ms <= 0`, stall detection is disabled.

### 8.5 Token Accounting

- Extract `usage.input_tokens` and `usage.output_tokens` from `result` events
- Accumulate into `RunningEntry.inputTokens`, `outputTokens`, `totalTokens`
- On worker exit, add session totals to `OrchestratorState.tokenTotals`

---

## 9. MCP Server — `linear_graphql` Tool

> **DEVIATION D-6:** The upstream SPEC delivers this as a client-side tool via the Codex app-server protocol. CCS implements it as a standalone stdio MCP process launched by Claude Code when it reads `.mcp-symphony.json`.

### 9.1 Location

`src/mcp/linear-graphql-server.ts` — compiled to `dist/mcp/linear-graphql-server.js`

### 9.2 Tool Contract

**Tool name:** `linear_graphql`

**Input schema:**
```typescript
{
  query: string;         // non-empty; must contain exactly one GraphQL operation
  variables?: object;    // optional JSON object
}
```

**Response semantics:**

| Condition | Response |
|---|---|
| Transport success + no `errors` in body | `{ success: true, data: {...} }` |
| GraphQL `errors` present | `{ success: false, errors: [...], data: {...} }` |
| Invalid input / missing auth / transport failure | `{ success: false, error: "..." }` |

### 9.3 Secret Isolation

The `LINEAR_API_KEY` is injected into the MCP server's **environment variables** only. It is never:
- Written into the prompt body
- Passed as a CLI argument
- Present in the Claude session context

---

## 10. Orchestration State Machine

### 10.1 Internal Issue States

These are the orchestrator's internal claim states, independent of Linear states.

| State | Meaning |
|---|---|
| `Unclaimed` | Not running, no retry scheduled |
| `Claimed` | Reserved to prevent duplicate dispatch |
| `Running` | Worker task active in `running` map |
| `RetryQueued` | Timer pending in `retryAttempts` map |
| `Released` | Claim removed (terminal, non-active, or retry path exhausted) |

### 10.2 Poll Tick Sequence

1. Reconcile active runs (stall detection + state refresh)
2. Run dispatch preflight validation
3. Fetch candidate issues
4. Sort by dispatch priority
5. Dispatch eligible issues until slots are exhausted
6. Notify TUI / HTTP consumers

If step 2 fails: skip dispatch, keep reconciliation, emit error, reschedule tick.

### 10.3 Dispatch Eligibility

An issue may be dispatched only when **all** of the following are true:

1. Has `id`, `identifier`, `title`, and `state`
2. `state.name` is in `active_states` and not in `terminal_states`
3. Not in `running`
4. Not in `claimed`
5. `running.size < max_concurrent_agents`
6. If `state.name === 'Todo'`: `hasUnresolvedBlockers(issue) === false`

**Sort order:** priority ascending (nulls last) → `createdAt` oldest first → `identifier` lexicographic

### 10.4 Retry Queue

**Normal (clean worker exit):**
- Delay: `normal_retry_delay_ms` (default 1 000 ms), fixed
- Attempt number: `1`
- Purpose: re-check whether the issue is still active before closing the claim

**Abnormal (error / stall / timeout):**
- Delay: `min(abnormal_retry_base_ms × 2^(attempt-1), abnormal_retry_max_ms)`
- Default base: 10 000 ms; default cap: 300 000 ms (5 min)

### 10.5 Active-Run Reconciliation

Runs every tick, two parts:

**Part A — Stall detection:**
```
for each running issue:
  elapsed = now - (lastEventAt ?? startedAt)
  if elapsed > stall_timeout_ms:
    kill process
    schedule abnormal retry
```

**Part B — Tracker state refresh:**
```
refreshed = fetch_issue_states_by_ids(running_ids)
for each issue in refreshed:
  if state is terminal  → stop worker, clean workspace
  if state is active    → update RunningEntry.issue
  if state is other     → stop worker, do NOT clean workspace
```

If refresh fails: keep workers running; retry next tick.

### 10.6 Startup Terminal Cleanup

1. Query Linear for issues in `terminal_states`
2. For each: remove workspace directory if it exists
3. If fetch fails: log warning and continue startup

---

## 11. Rework Flow

> **DEVIATION D-8:** The upstream SPEC / reference `WORKFLOW.md` instructs the agent to close the existing PR, delete all progress notes, create a fresh branch from main, and restart implementation from scratch. This is a design flaw: a "rename this variable" review comment causes the agent to discard all prior work. CCS uses incremental patching instead.

### 11.1 CCS Rework Behavior

When `issue.state.name === "Rework"`:

1. **DO NOT** close the PR or create a new branch
2. **DO NOT** delete existing work
3. Checkout the **existing branch** for this issue
4. Read all review comments via `linear_graphql`
5. Apply targeted, minimal changes addressing each comment
6. Push to the same branch (the open PR updates automatically)
7. Update the workpad comment with what was changed
8. Transition issue back to "Human Review"

This is encoded in the `WORKFLOW.md` template's `{% if issue.state.name == "Rework" %}` block.

---

## 12. Prompt Construction

### 12.1 Inputs

- `workflow.template` — Liquid template body from `WORKFLOW.md`
- `issue` — normalized `LinearIssue` object
- `attempt` — `null` on first run; integer on retry/continuation

### 12.2 Rendering Rules

- Strict: unknown variables fail rendering; unknown filters fail rendering
- Template failures fail the run attempt; orchestrator retries normally

### 12.3 Example Template Structure

```markdown
You are working autonomously on Linear issue {{ issue.identifier }}.

Title: {{ issue.title }}
Description: {{ issue.description }}
Priority: {{ issue.priority }}
Attempt: {{ attempt }}

{% if issue.state.name == "Todo" %}
1. Transition the issue to "In Progress" immediately via linear_graphql
2. Create branch: {{ issue.identifier | downcase }}-{{ issue.title | slugify }}
...
{% endif %}

{% if issue.state.name == "Rework" %}
## REWORK MODE — incremental fix, NOT full reset

DO NOT close the PR or create a new branch.
1. Read all PR review comments
2. Checkout the existing branch
3. Apply targeted changes
4. Push to the same PR
{% endif %}

{% if issue.state.name == "Merging" %}
1. Confirm CI is green
2. Merge the PR
3. Transition issue to "Done"
{% endif %}
```

---

## 13. Logging and Observability

### 13.1 Required Log Fields

All issue-related log entries must include:
- `issue_id`
- `issue_identifier`

All agent session logs must additionally include:
- `session_id`

### 13.2 Pino Configuration

```typescript
const logger = pino({
  level: 'info',
  transport: tuiActive
    ? { target: 'pino/file', options: { destination: logFilePath } }
    : undefined,  // defaults to stdout
});
```

### 13.3 TUI

- Pure render function: `renderState(state: OrchestratorState): string`
- Controller manages alternate screen, cursor hide/restore, `SIGWINCH` resize
- 1-second refresh
- No blessed or ink dependencies — raw ANSI escape codes only

### 13.4 HTTP API (Optional)

Enabled when `server.port` is set in `WORKFLOW.md` or `--port` is passed at startup.

```
GET  /                          → Human-readable dashboard
GET  /api/v1/state              → Full orchestrator snapshot (JSON)
GET  /api/v1/:issue_identifier  → Per-issue runtime detail (JSON); 404 if unknown
POST /api/v1/refresh            → Queue immediate poll + reconcile; 202 Accepted
```

`GET /api/v1/state` response shape:
```json
{
  "generated_at": "...",
  "counts": { "running": 2, "retrying": 1 },
  "running": [
    {
      "issue_id": "...",
      "issue_identifier": "ABC-123",
      "state": "In Progress",
      "session_id": "...",
      "turn_count": 3,
      "last_event": "assistant",
      "started_at": "...",
      "last_event_at": "...",
      "tokens": { "input_tokens": 1200, "output_tokens": 800, "total_tokens": 2000 }
    }
  ],
  "retrying": [
    {
      "issue_id": "...",
      "issue_identifier": "ABC-124",
      "attempt": 2,
      "due_at": "...",
      "error": "stall timeout"
    }
  ],
  "token_totals": {
    "input_tokens": 5000,
    "output_tokens": 2400,
    "total_tokens": 7400,
    "seconds_running": 1834.2
  },
  "rate_limits": null
}
```

---

## 14. CLI Interface

```bash
# Default: WORKFLOW.md in cwd
npx tsx src/index.ts

# Custom workflow path
npx tsx src/index.ts /path/to/WORKFLOW.md

# Enable HTTP dashboard
npx tsx src/index.ts --port 8080

# Custom log directory
npx tsx src/index.ts --logs-root /var/log/symphony

# Compiled
npm run build && ./dist/index.js WORKFLOW.md
```

**Required environment variable:**
```
LINEAR_API_KEY=lin_api_xxxx
```

**Optional:**
```
SYMPHONY_WORKSPACE_ROOT=~/my-workspaces  # overrides workspace.root in WORKFLOW.md
SYMPHONY_LIVE_TEST=1                     # enables integration tests
```

---

## 15. Integration Testing

> **DEVIATION D-9:** The upstream SPEC provides no test guidance. CCS adds an integration test suite gated on an environment variable because the three-bug cascade (D-2, D-3, D-5) could only be reproduced end-to-end.

```typescript
// tests/integration/live.test.ts
const RUN_LIVE = process.env.SYMPHONY_LIVE_TEST === '1';

describe.skipIf(!RUN_LIVE)('live agent integration', () => {
  it('creates workspace, writes MCP config, spawns agent, parses stream, refreshes state', async () => {
    // Uses mock Linear API (nock) + real claude subprocess
  });
});
```

Unit tests (no env gate) cover all other modules. Coverage threshold: ≥ 80 % lines / functions / branches.

---

## 16. Deviation Register

| ID | SPEC Section | Original | CCS Implementation |
|---|---|---|---|
| D-1 | §10 Agent runner | Codex JSON-RPC 2.0 app-server over stdio | `claude` CLI subprocess + `--output-format stream-json` |
| D-2 | §10.1 Prompt delivery | Positional argument to agent binary | Always pipe via `stdin`; never positional |
| D-3 | §10.1 CLI flags | No `--verbose` mentioned | `--verbose` required alongside `stream-json` |
| D-4 | §11.2 Blocker query | `inverseRelations(type: "blocks")` | Fetch all relations; filter `type === "blocks"` client-side |
| D-5 | §11.2 State refresh | `nodes(ids: [...])` Relay root | `issues(filter: { id: { in: $ids } })` |
| D-6 | §10.5 `linear_graphql` | App-server tool advertisement | Per-workspace MCP stdio server + `--mcp-config` |
| D-7 | §5.3.6 Config schema | `codex` block | `agent` block (Claude CLI flag equivalents) |
| D-8 | Rework flow | Close PR, new branch, full reimplementation | Checkout existing branch; incremental targeted patch |
| D-9 | §17 Testing | No guidance | Gated live integration tests (`SYMPHONY_LIVE_TEST=1`) |

---

## 17. Conformance Checklist

### Core Conformance

- [ ] Workflow path selection: explicit runtime path overrides cwd default
- [ ] `WORKFLOW.md` parsed into `config` + `renderPrompt`
- [ ] Zod schema validates all fields with correct defaults
- [ ] `~` and `$VAR` expansion for path fields
- [ ] Dynamic reload via `chokidar`; invalid reload keeps last good config
- [ ] Polling orchestrator with single-authority mutable state
- [ ] Candidate issue query uses corrected Linear GraphQL (no `inverseRelations(type)`)
- [ ] Blocker detection is client-side
- [ ] State refresh uses `issues(filter: { id: { in: $ids } })`
- [ ] Workspace creation with sanitized key and root-containment check
- [ ] MCP config written to `.mcp-symphony.json` before each agent spawn
- [ ] Claude CLI spawned with exact flags: `--print --verbose --output-format stream-json --dangerously-skip-permissions --mcp-config <path>`
- [ ] Prompt delivered via stdin only
- [ ] `session_id` captured from `system` event; `--resume` used on subsequent turns
- [ ] Stream-json parser tolerates malformed lines
- [ ] Stall detection kills process and schedules retry
- [ ] Two-mode retry queue (normal fixed + abnormal exponential)
- [ ] Reconciliation stops workers on terminal/non-active tracker states
- [ ] Workspace cleanup for terminal issues (startup sweep + active transition)
- [ ] `after_create` / `before_agent` / `after_complete` hooks executed with timeout enforcement
- [ ] Rework flow uses incremental patching on existing branch (no PR reset)
- [ ] Structured logs include `issue_id`, `issue_identifier`, `session_id`
- [ ] `linear_graphql` MCP tool isolates API key from prompt context
- [ ] Unit tests ≥ 80 % coverage

### Extension Conformance

- [ ] Optional HTTP server: `GET /api/v1/state`, `GET /api/v1/:id`, `POST /api/v1/refresh`
- [ ] TUI renders live orchestrator state with 1 s refresh; raw ANSI, no blessed/ink
- [ ] Pino file sink when TUI is active

### Real Integration Profile

- [ ] Gated live integration test passes with valid `LINEAR_API_KEY`
- [ ] Real claude subprocess: workspace created, MCP config injected, stream parsed, state refreshed
- [ ] Lifecycle simulation: Todo → In Progress → Human Review → Rework → Merging → Done
