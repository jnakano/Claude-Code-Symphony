import type { LinearIssue, LinearState } from './types.js';

const CANDIDATE_QUERY = `
query CandidateIssues($projectId: ID!, $states: [String!]!) {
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
          relatedIssue { id identifier state { id name type } }
        }
      }
    }
  }
}`;

const REFRESH_QUERY = `
query RefreshIssueStates($ids: [ID!]!) {
  issues(filter: { id: { in: $ids } }) {
    nodes { id state { id name type } }
  }
}`;

const TERMINAL_QUERY = `
query TerminalIssues($projectId: ID!, $states: [String!]!) {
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
          relatedIssue { id identifier state { id name type } }
        }
      }
    }
  }
}`;

export class LinearTracker {
  private apiKey: string;
  private endpoint: string;

  constructor(apiKey: string, endpoint?: string) {
    this.apiKey = apiKey;
    this.endpoint = endpoint ?? 'https://api.linear.app/graphql';
  }

  async fetchCandidateIssues(projectId: string, activeStates: string[]): Promise<LinearIssue[]> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: CANDIDATE_QUERY,
        variables: { projectId, states: activeStates },
      }),
    });

    const json = (await response.json()) as { data?: { issues?: { nodes?: LinearIssue[] } } };
    return json.data?.issues?.nodes ?? [];
  }

  async refreshIssueStates(ids: string[]): Promise<Map<string, LinearState>> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: REFRESH_QUERY,
        variables: { ids },
      }),
    });

    const json = (await response.json()) as {
      data?: { issues?: { nodes?: Array<{ id: string; state: LinearState }> } };
    };

    const map = new Map<string, LinearState>();
    for (const node of json.data?.issues?.nodes ?? []) {
      map.set(node.id, node.state);
    }
    return map;
  }

  async fetchTerminalIssues(projectId: string, terminalStates: string[]): Promise<LinearIssue[]> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: TERMINAL_QUERY,
        variables: { projectId, states: terminalStates },
      }),
    });

    const json = (await response.json()) as { data?: { issues?: { nodes?: LinearIssue[] } } };
    return json.data?.issues?.nodes ?? [];
  }
}

export function hasUnresolvedBlockers(issue: LinearIssue): boolean {
  return issue.relations.nodes.some(
    (rel) =>
      rel.type === 'blocks' &&
      rel.relatedIssue.state.type !== 'completed' &&
      rel.relatedIssue.state.type !== 'cancelled',
  );
}
