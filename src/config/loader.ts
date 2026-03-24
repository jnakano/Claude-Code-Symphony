import matter from 'gray-matter';
import { Liquid } from 'liquidjs';
import { readFile } from 'node:fs/promises';
import { WorkflowSchema, type WorkflowConfig } from './schema.js';

export async function loadWorkflow(filePath: string): Promise<{
  config: WorkflowConfig;
  renderPrompt: (context: Record<string, unknown>) => string;
}> {
  const raw = await readFile(filePath, 'utf-8');
  const { data, content } = matter(raw);

  const config = WorkflowSchema.parse(data);

  const liquid = new Liquid();
  const template = liquid.parse(content);

  const renderPrompt = (context: Record<string, unknown>): string => {
    return liquid.renderSync(template, context) as string;
  };

  return { config, renderPrompt };
}
