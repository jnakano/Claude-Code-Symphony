import { z } from 'zod';
import { expandPath } from './resolver.js';

export const TrackerSchema = z.object({
  kind: z.literal('linear'),
  project_slug: z.string().min(1),
  api_key: z.string().optional(),
  active_states: z.array(z.string()).default(['Todo', 'In Progress', 'Merging', 'Rework']),
  terminal_states: z.array(z.string()).default(['Done', 'Cancelled', 'Duplicate']),
  poll_interval_ms: z.number().default(30000),
});

export const HooksSchema = z.object({
  after_create: z.string().optional(),
  before_agent: z.string().optional(),
  after_complete: z.string().optional(),
}).default({});

export const AgentSchema = z.object({
  command: z.string().default('claude'),
  model: z.string().optional(),
  dangerously_skip_permissions: z.boolean().default(true),
  max_concurrent_agents: z.number().default(10),
  max_turns: z.number().default(20),
  stall_timeout_ms: z.number().default(300000),
  normal_retry_delay_ms: z.number().default(1000),
  abnormal_retry_base_ms: z.number().default(10000),
  abnormal_retry_max_ms: z.number().default(300000),
}).default({});

export const WorkflowSchema = z.object({
  tracker: TrackerSchema,
  workspace: z.object({
    root: z.string().transform(expandPath),
  }),
  hooks: HooksSchema,
  agent: AgentSchema,
  server: z.object({
    port: z.number().optional(),
  }).default({}),
});

export type WorkflowConfig = z.infer<typeof WorkflowSchema>;
export type AgentConfig = z.infer<typeof AgentSchema>;
export type TrackerConfig = z.infer<typeof TrackerSchema>;
