---
# ─── Tracker Configuration ───────────────────────────────────────────
# Symphony polls your Linear project for issues in active states.
tracker:
  kind: linear
  project_slug: "YOUR_LINEAR_PROJECT_ID"       # Linear project UUID (find it in project settings)
  active_states: [Todo, In Progress, Merging, Rework]   # States that Symphony will pick up
  terminal_states: [Done, Cancelled, Duplicate, Closed]  # States that trigger workspace cleanup
  poll_interval_ms: 30000                       # Poll every 30 seconds

# ─── Workspace Configuration ─────────────────────────────────────────
# Each issue gets its own directory under this root.
workspace:
  root: ~/symphony-workspaces

# ─── Hook Configuration ──────────────────────────────────────────────
# Shell commands that run at specific lifecycle points.
# after_create: runs once when the workspace directory is first created.
#               Use it to clone your repo and install dependencies.
hooks:
  after_create: |
    git clone --depth 1 git@github.com:YOUR_ORG/YOUR_REPO.git .
    npm install

# ─── Agent Configuration ─────────────────────────────────────────────
# Controls how Claude Code CLI is spawned for each issue.
agent:
  command: claude                               # Path to the Claude CLI binary
  model: claude-sonnet-4-6                      # Model to use
  dangerously_skip_permissions: true            # Required for autonomous operation
  max_concurrent_agents: 3                      # Max parallel agents
  max_turns: 20                                 # Max conversation turns per session
  stall_timeout_ms: 300000                      # 5 min — kill agent if no output
  normal_retry_delay_ms: 1000                   # Retry delay for transient failures
  abnormal_retry_base_ms: 10000                 # Base delay for exponential backoff
  abnormal_retry_max_ms: 300000                 # Max delay for exponential backoff

# ─── HTTP Server (optional) ──────────────────────────────────────────
# Exposes a JSON API for monitoring. Remove this section to disable.
server:
  port: 8080
---

{# ─── Prompt Template ─────────────────────────────────────────────── #}
{# This Liquid template is rendered for each issue and piped to the    #}
{# Claude CLI agent via stdin. Available variables:                     #}
{#   issue.identifier  — e.g. "ENG-101"                                #}
{#   issue.title       — issue title from Linear                       #}
{#   issue.description — issue body from Linear                        #}
{#   issue.state.name  — current Linear state                          #}
{#   attempt           — retry attempt number (for Rework state)       #}

You are an autonomous coding agent working on issue {{ issue.identifier }}: {{ issue.title }}.

{{ issue.description }}

---

{% if issue.state.name == "Todo" %}
## New Implementation

1. Create a feature branch: `git checkout -b {{ issue.identifier | downcase }}`
2. Read the issue description carefully and plan your approach
3. Implement the required changes with tests
4. Run the test suite and fix any failures
5. Commit your changes with a descriptive message
6. Push the branch and open a Pull Request targeting your default branch
7. Use the linear_graphql tool to transition the issue to "In Progress"

{% endif %}

{% if issue.state.name == "In Progress" %}
## Continue Work

Continue working on the existing branch. Check the current state of the PR and any CI results.
If there are failing checks, fix them and push.

{% endif %}

{% if issue.state.name == "Rework" %}
## Rework Required

DO NOT close the PR or create a new branch from main.

1. Use the linear_graphql tool to read all review comments on the existing PR
2. Checkout the existing branch — do NOT create a new branch from main
3. Apply targeted, minimal changes addressing each review comment
4. Push to the same branch (the PR updates automatically)
5. Re-request review once all comments are addressed
6. Use the linear_graphql tool to transition the issue to "In Progress"

Attempt: {{ attempt }}

{% endif %}

{% if issue.state.name == "Merging" %}
## Merge

1. Check CI status on the PR — all checks must pass
2. If checks pass, merge the PR using the GitHub CLI or API
3. Use the linear_graphql tool to transition the issue to "Done"
4. If checks fail, diagnose the issue, fix it, push, and wait for CI

{% endif %}
