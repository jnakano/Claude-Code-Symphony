---
tracker:
  kind: linear
  project_slug: "test-project"
  active_states: [Todo, In Progress, Merging, Rework]
  terminal_states: [Done, Cancelled, Duplicate]
  poll_interval_ms: 30000
workspace:
  root: /tmp/test-workspaces
agent:
  command: claude
  max_concurrent_agents: 5
---
You are working on issue {{ issue.identifier }}: {{ issue.title }}.

{% if issue.state.name == "Todo" %}
Implement the feature from scratch. Create a branch, write code, open a PR.
{% endif %}

{% if issue.state.name == "Rework" %}
DO NOT close the PR or create a new branch from main. Review the feedback and push fixes to the existing branch.
{% endif %}

{% if issue.state.name == "Merging" %}
Check CI status and merge the PR if all checks pass. Transition to Done.
{% endif %}

Attempt: {{ attempt }}
