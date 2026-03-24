# Getting Started with Claude Code Symphony

## What This Does

Symphony polls your Linear project for issues, spins up a Claude Code agent for each one, and lets the agent do the work — clone the repo, write code, open PRs, and respond to review feedback. You manage work in Linear; Symphony executes it.

## Setup (5 minutes)

### 1. Prerequisites

- Node.js 20+
- `pnpm` installed (`npm install -g pnpm`)
- `claude` CLI installed and authenticated
- A Linear account with a project

### 2. Install

```bash
git clone <this-repo>
cd claude-code-symphony
pnpm install
```

### 3. Get Your Linear API Key

Go to **linear.app/settings/api** → **Create key**. No OAuth app needed.

### 4. Add Your API Key

```bash
echo "LINEAR_API_KEY=lin_api_your_key_here" > .env.local
```

### 5. Get Your Linear Project ID

In Linear, open your project → **Settings** → copy the **Project ID** (a UUID like `abc123de-f456-...`).

### 6. Configure WORKFLOW.md

Edit `WORKFLOW.md` and replace the placeholders:

```yaml
tracker:
  project_slug: "abc123de-f456-..."   # ← your project ID
workspace:
  root: ~/symphony-workspaces
hooks:
  after_create: |
    git clone --depth 1 git@github.com:your-org/your-repo.git .
    npm install
```

### 7. Start Symphony

```bash
# Terminal UI + HTTP dashboard
pnpm exec tsx src/index.ts --port 8080

# Or just terminal UI
pnpm exec tsx src/index.ts
```

Symphony is now polling your Linear project every 30 seconds.

---

## Example: From Linear Tasks to Running Agents

Here's what it looks like in practice.

### Step 1: Create Issues in Linear

In your Linear project, create a few issues like you normally would:

```
[Todo] ENG-101 — Add user avatar upload endpoint
[Todo] ENG-102 — Fix timezone bug in date picker
[Todo] ENG-103 — Add rate limiting to /api/v1/search
```

That's it. No special labels, no tags, no custom fields. Just issues in **Todo** state.

### Step 2: Start Symphony

```bash
pnpm exec tsx src/index.ts --port 8080
```

The terminal shows:

```
Symphony — Claude Code  uptime 00:00:05
────────────────────────────────────────
No running issues

Tokens: 0 in / 0 out
```

### Step 3: Watch It Work

Within 30 seconds (the poll interval), Symphony picks up ENG-101 and ENG-102:

```
Symphony — Claude Code  uptime 00:00:35
────────────────────────────────────────
Running (2):
  ENG-101  sid:a1b2c3d4  1.2Kin/0.8Kout  00:00:12
  ENG-102  sid:e5f6g7h8  0.9Kin/0.5Kout  00:00:08

Tokens: 2.1K in / 1.3K out
```

For each issue, Symphony:
1. Creates a workspace directory (`~/symphony-workspaces/ENG-101/`)
2. Runs your `after_create` hook (clones the repo, installs deps)
3. Spawns a `claude` subprocess with the prompt from WORKFLOW.md
4. The agent reads the issue, writes code, opens a PR

### Step 4: Review PRs as Normal

The agents open PRs on GitHub. You review them like any other PR.

- **Approve & merge** → move the issue to **Done** in Linear → Symphony cleans up the workspace
- **Request changes** → move the issue to **Rework** in Linear → Symphony spawns a new agent that reads your review comments and pushes fixes to the same branch
- **Close the issue** → Symphony stops tracking it

### Step 5: Check Status Anytime

```bash
# Full state as JSON
curl http://localhost:8080/api/v1/state

# Single issue
curl http://localhost:8080/api/v1/ENG-101

# Force an immediate poll (don't wait 30s)
curl -X POST http://localhost:8080/api/v1/refresh
```

---

## How the Issue Lifecycle Works

```
Linear State        What Symphony Does
─────────────       ──────────────────────────────────────
Todo            →   Pick up issue, clone repo, implement from scratch
In Progress     →   Continue working (agent already running)
Rework          →   Read review comments, push fixes to existing PR
Merging         →   Check CI, merge PR, transition to Done
Done/Cancelled  →   Clean up workspace, stop tracking
```

## Key Points

- **One agent per issue** — each gets its own workspace and Claude session
- **Up to 5 concurrent agents** by default (configurable in WORKFLOW.md)
- **You control the workflow in Linear** — Symphony reacts to state changes
- **Agents can't see your API key** — it's injected via MCP server env, never in prompts
- **Hot reload** — edit WORKFLOW.md while running, changes apply on next poll
