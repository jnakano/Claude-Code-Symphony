# SPEC-DEVIATIONS.md

This document tracks every deliberate deviation from the [OpenAI Symphony SPEC.md](https://github.com/openai/symphony/blob/main/SPEC.md) in this Claude Code port. Each entry records what the original spec says, what this implementation does instead, and the concrete reason — including bugs discovered during the initial port.

---

## Deviation 1 — Agent runner protocol

**SPEC:** Uses Codex `app-server` mode, communicating via JSON-RPC 2.0 over stdio (`codex app-server`).

**This implementation:** Spawns `claude` as a child process using the CLI exec interface with `--print --verbose --output-format stream-json --dangerously-skip-permissions`.

**Why:** Claude Code has no app-server or JSON-RPC protocol. The CLI subprocess approach is the correct equivalent — the orchestrator spawns Claude, parses the newline-delimited JSON event stream from stdout, and reacts to events. The CLI handles tool execution, permission enforcement, and session state internally.

---

## Deviation 2 — Prompt delivery method

**SPEC:** Prompt is passed as a positional argument to the agent binary.

**This implementation:** Prompt is always written to `stdin` and `stdin.end()` is called. The prompt is never passed as a positional argument.

**Why:** When `--mcp-config` is present, the Claude CLI changes how it parses positional arguments. A prompt string passed as a positional arg is interpreted as a **file path**, producing an `ENAMETOOLONG` error for any prompt longer than ~255 characters. This bug is silent and misleading — the process crashes in under 200ms with no useful output. Piping via stdin is unconditionally safe regardless of which flags are present.

```ts
// WRONG — do not do this
spawn('claude', ['--print', '--mcp-config', configPath, renderedPrompt])

// CORRECT
const proc = spawn('claude', ['--print', '--verbose', '--output-format', 'stream-json',
                               '--dangerously-skip-permissions', '--mcp-config', configPath],
                   { stdio: ['pipe', 'pipe', 'pipe'] });
proc.stdin.write(renderedPrompt);
proc.stdin.end();
```

---

## Deviation 3 — `--verbose` flag required

**SPEC:** No mention of a `--verbose` flag for Codex.

**This implementation:** `--verbose` is always included when `--output-format stream-json` is used.

**Why:** The Claude CLI enforces a validation rule: `--output-format stream-json` requires `--verbose` when used with `--print`. This rule is not documented in any changelog and appeared between development iterations. Omitting it produces the error:

```
Error: When using --print, --output-format=stream-json requires --verbose
```

This was the second of three cascading bugs discovered during the port — it only became visible after fixing the ENAMETOOLONG bug that was masking it.

---

## Deviation 4 — Linear `inverseRelations` query

**SPEC:** Filters blocker relations server-side using `inverseRelations(type: "blocks")`.

**This implementation:** Fetches all relations without a `type` argument, then filters client-side in the normalization layer.

**Why:** Linear's GraphQL schema does **not** accept a `type` argument on `inverseRelations`. Sending this query returns `HTTP 400 GRAPHQL_VALIDATION_FAILED`. The failure is silent — the poll loop logs no dispatch candidates and appears idle while actually crashing every 5 seconds.

```graphql
# WRONG — Linear rejects this
inverseRelations(type: "blocks") {
  nodes { issue { id state { name } } }
}

# CORRECT — fetch all, filter in application code
relations {
  nodes {
    type
    relatedIssue { id identifier state { name type } }
  }
}
```

```ts
// Client-side filter
function hasUnresolvedBlockers(issue: LinearIssue): boolean {
  return issue.relations.nodes.some(rel =>
    rel.type === 'blocks' &&
    rel.relatedIssue.state.type !== 'completed' &&
    rel.relatedIssue.state.type !== 'cancelled'
  );
}
```

---

## Deviation 5 — Linear state refresh query

**SPEC:** Uses `nodes(ids: [...])` — a Relay-convention root field — to fetch current issue states.

**This implementation:** Uses `issues(filter: { id: { in: $ids } })`.

**Why:** Linear does not implement the Relay `nodes` root field. Querying it produces:

```
Cannot query field "nodes" on type "Query".
```

This was the third cascading bug — it only surfaced after fixing Deviations 2 and 3, because no agent had ever completed a turn before it.

```graphql
# WRONG — Linear has no nodes() root field
query { nodes(ids: $ids) { ... on Issue { id state { name } } } }

# CORRECT
query RefreshIssueStates($ids: [ID!]!) {
  issues(filter: { id: { in: $ids } }) {
    nodes { id state { name type } }
  }
}
```

---

## Deviation 6 — `linear_graphql` tool delivery

**SPEC:** The `linear_graphql` tool is delivered to the agent via the app-server protocol's client-side tool advertisement mechanism during session startup.

**This implementation:** A per-workspace MCP stdio server exposes `linear_graphql` as a standard MCP tool. The orchestrator writes a JSON config file to each workspace before spawning Claude, and passes it via `--mcp-config`.

**Why:** No app-server protocol exists for Claude Code. The MCP approach is functionally equivalent — the agent calls `linear_graphql` as a normal tool and has no knowledge of the underlying auth or orchestrator. Each workspace gets its own isolated MCP config with its own credentials. API keys are never present in the prompt or session context.

```json
// Written to <workspace>/.mcp-symphony.json before agent spawn
{
  "mcpServers": {
    "symphony-linear": {
      "command": "node",
      "args": ["/path/to/mcp/linear-graphql-server.js"],
      "env": {
        "LINEAR_API_KEY": "lin_api_...",
        "LINEAR_ENDPOINT": "https://api.linear.app/graphql"
      }
    }
  }
}
```

---

## Deviation 7 — Config schema: `codex` block renamed to `agent`

**SPEC:** Configuration uses a `codex` block with fields `command`, `approval_policy`, `thread_sandbox`, and `turn_sandbox_policy`.

**This implementation:** Uses an `agent` block with Claude CLI-equivalent fields.

**Why:** The Codex-specific fields map to a different permission and sandboxing model. Claude CLI uses `--dangerously-skip-permissions` as a single bypass flag. The renamed block makes the config self-documenting for Claude Code users.

```yaml
# SPEC (Codex)
codex:
  command: codex app-server
  approval_policy: never
  thread_sandbox: workspace-write

# This implementation (Claude Code)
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

---

## Deviation 8 — Rework flow: incremental patch, not full reset

**SPEC / reference WORKFLOW.md:** The Rework state instructs the agent to close the existing PR, delete all progress notes, create a fresh branch from main, and start implementation from scratch.

**This implementation:** The Rework state instructs the agent to checkout the existing branch, read all PR review comments, apply targeted changes, and push to the same PR.

**Why:** The full-reset approach is a design flaw, not a spec requirement. A reviewer requesting "rename this variable" causes the agent to discard all prior work — potentially dozens of changed files and significant compute — before re-implementing from zero. Incremental rework is both cheaper and more accurate: the agent has the full context of what it already built when addressing review feedback.

```
# SPEC rework instruction (design flaw)
Close PR → delete notes → new branch from main → reimplement everything

# This implementation
Checkout existing branch → read review comments → targeted changes → push to same PR
```

---

## Deviation 9 — Integration test infrastructure

**SPEC:** No test guidance provided.

**This implementation:** Integration tests are included, gated on `SYMPHONY_LIVE_TEST=1`.

**Why:** The three-bug cascade (Deviations 2, 3, 5) would have been caught by a single integration test that spawned a real Claude process against a mock Linear API. Unit tests covering individual components in isolation cannot detect bugs that only appear when components interact across process boundaries. All three bugs required the full stack to reproduce.

```ts
// tests/integration/live.test.ts
const RUN_LIVE = process.env.SYMPHONY_LIVE_TEST === '1';

describe.skipIf(!RUN_LIVE)('live agent integration', () => {
  it('spawns agent, parses stream, refreshes state', async () => {
    // ...
  });
});
```

---

## Summary table

| # | SPEC section | Original | This implementation | Root cause |
|---|---|---|---|---|
| 1 | §5 Agent runner | Codex app-server JSON-RPC 2.0 | `claude` CLI subprocess + stream-json | No app-server protocol in Claude Code |
| 2 | §5 Prompt delivery | Positional argument | stdin pipe only | `--mcp-config` changes positional arg parsing → ENAMETOOLONG |
| 3 | §5 CLI flags | No `--verbose` needed | `--verbose` required | Undocumented CLI validation rule for `stream-json` |
| 4 | §4.2 Blocker query | `inverseRelations(type:"blocks")` | Fetch all relations, filter client-side | Linear rejects `type` arg → HTTP 400, silent poll failure |
| 5 | §4.2 State refresh | `nodes(ids:[...])` Relay query | `issues(filter:{id:{in:$ids}})` | Linear has no Relay `nodes` root field |
| 6 | §6 linear_graphql | Delivered via app-server protocol | Per-workspace MCP stdio server + `--mcp-config` | No app-server protocol; MCP is the correct equivalent |
| 7 | §3.1 Config schema | `codex` block | `agent` block | Different permission model; renamed for clarity |
| 8 | Rework flow | Full reset (close PR, new branch, reimplement) | Incremental patch (existing branch, targeted fixes) | Design flaw — full reset discards all prior work |
| 9 | Testing | No guidance | Integration tests gated on env var | Three cascading bugs only reproducible end-to-end |
