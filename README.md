# Claude Code Symphony

An orchestration service that polls [Linear](https://linear.app) for issues and spawns [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI agents to implement them autonomously. You manage work in Linear; Symphony executes it.

Inspired by [OpenAI's Symphony](https://github.com/openai/symphony), reimplemented from scratch in TypeScript for the Claude Code CLI.

## What It Does

- Polls a Linear project for issues in active states (Todo, In Progress, Rework, Merging)
- For each issue, creates an isolated workspace, clones your repo, and spawns a Claude Code agent
- The agent reads the issue, writes code, runs tests, opens a PR, and responds to review feedback
- You control the workflow entirely from Linear — move issues between states and Symphony reacts

## Features

- **Concurrent agents** — run multiple agents in parallel (configurable limit)
- **Isolated workspaces** — each issue gets its own directory with a fresh repo clone
- **Session resume** — agents resume across turns using `--resume`
- **Two-mode retry** — normal retry for transient failures, exponential backoff for persistent ones
- **Hot-reload config** — edit `WORKFLOW.md` while running, changes apply on the next poll
- **Terminal UI** — real-time ANSI dashboard showing running agents, tokens, and uptime
- **HTTP API** — optional JSON API for monitoring and triggering refreshes
- **Secure API key handling** — `LINEAR_API_KEY` is injected via MCP server environment, never in prompts
- **Incremental rework** — agents fix PR feedback on the existing branch instead of starting over

## Prerequisites

- Node.js 20+
- [pnpm](https://pnpm.io/) (`npm install -g pnpm`)
- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) (`claude`) installed and authenticated
- A [Linear](https://linear.app) account with a project

## Quick Start

```bash
# 1. Clone and install
git clone https://github.com/jnakano/claude-code-symphony.git
cd claude-code-symphony
pnpm install

# 2. Add your Linear API key
#    Get one at linear.app/settings/api → Create key
echo "LINEAR_API_KEY=lin_api_your_key_here" > .env.local

# 3. Configure your workflow
#    Copy the example and fill in your Linear project ID and repo URL
cp WORKFLOW.example.md WORKFLOW.md
# Edit WORKFLOW.md with your settings

# 4. Start Symphony
pnpm exec tsx src/index.ts --port 8080
```

Symphony will begin polling your Linear project every 30 seconds. See [GETTING_STARTED.md](GETTING_STARTED.md) for a detailed walkthrough with examples.

## Configuration

All configuration lives in `WORKFLOW.md` — a single file with YAML front-matter (settings) and a Liquid template body (the prompt sent to each agent).

Copy `WORKFLOW.example.md` to `WORKFLOW.md` and customize:

| Field | Description |
|-------|-------------|
| `tracker.project_slug` | Your Linear project UUID |
| `tracker.poll_interval_ms` | How often to poll Linear (default: 30000) |
| `workspace.root` | Where to create per-issue directories |
| `hooks.after_create` | Shell commands to run after workspace creation (e.g., clone repo) |
| `agent.max_concurrent_agents` | Maximum parallel agents (default: 3) |
| `agent.model` | Claude model to use |
| `server.port` | HTTP API port (optional) |

See [WORKFLOW.example.md](WORKFLOW.example.md) for the full configuration reference.

## Architecture

```
Linear API ──poll──► Tracker ──candidates──► Orchestrator ──dispatch──► Agent Runner
                                                │                          │
                                                ├── Workspace Manager      ├── Claude CLI
                                                ├── Retry Queue            └── MCP Server
                                                └── Stall Detector              (linear_graphql)

                                           TUI Controller ◄── state snapshot
                                           HTTP Server    ◄── state snapshot
```

The system is organized into strict layers with one-way dependencies. See [ARCHITECTURE.md](ARCHITECTURE.md) for the full component map, data flow, and design decisions.

Design deviations from the original Symphony spec are documented in [SPEC-DEVIATIONS.md](SPEC-DEVIATIONS.md).

## Issue Lifecycle

```
Linear State        What Symphony Does
-----               ----------------------------------
Todo            →   Pick up issue, clone repo, implement from scratch
In Progress     →   Continue working (agent already running)
Rework          →   Read review comments, push fixes to existing PR
Merging         →   Check CI, merge PR, transition to Done
Done/Cancelled  →   Clean up workspace, stop tracking
```

## Development

```bash
pnpm run build              # Compile TypeScript
pnpm exec tsc --noEmit      # Typecheck only
pnpm exec vitest run        # Run unit tests
pnpm exec tsx src/index.ts  # Run Symphony
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines.

## License

[Apache License 2.0](LICENSE)
