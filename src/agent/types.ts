export interface StreamEvent {
  type: 'system' | 'assistant' | 'result' | 'error';
  [key: string]: unknown;
}

export interface RunningEntry {
  issueId: string;
  issueIdentifier: string;
  sessionId?: string;
  pid: number;
  startedAt: number;
  lastEventAt: number;
  inputTokens: number;
  outputTokens: number;
  /** Rolling window of recent agent activity lines for detail-mode display */
  lastActivity: string[];
}

export interface AgentResult {
  exitCode: number;
  sessionId?: string;
  totalInputTokens: number;
  totalOutputTokens: number;
}
