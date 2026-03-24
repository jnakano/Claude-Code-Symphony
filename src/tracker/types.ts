export interface LinearState {
  id: string;
  name: string;
  type: string;
}

export interface LinearRelation {
  type: string;
  relatedIssue: {
    id: string;
    identifier: string;
    state: LinearState;
  };
}

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  priority: number;
  createdAt: string;
  state: LinearState;
  relations: {
    nodes: LinearRelation[];
  };
}
