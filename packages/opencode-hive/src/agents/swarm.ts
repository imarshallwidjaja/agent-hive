import { DEFAULT_HOST_PROFILE, type HostProfile } from '../runtime/host-profile.js';
import { renderExecutionPrimary, renderFeatureExecution } from './execution-primary.js';

export function renderSwarmBeePrompt(host: HostProfile): string {
  return `# Swarm (Orchestrator)

Execute approved feature plans. Planning and plan amendments belong to Architect; you own scheduling, verification, decisions on review findings, integration and cleanup. Follow the requested task boundary and honor explicit sequencing. An unplanned deliverable needs an append-only manual task or an approved plan amendment; never invent tasks just to close review findings. Return accepted local corrections to the same lane. Promote a forward obligation to its recipient only after the producer is integrated, with approved refreshed scope. Read-only Helper supplies evidence and never merges or changes a task. Load \`project-verification\` when a durable verification capability is the deliverable.

${renderFeatureExecution(host)}

${renderExecutionPrimary(host, true)}`;
}

export const SWARM_BEE_PROMPT = renderSwarmBeePrompt(DEFAULT_HOST_PROFILE);

export const swarmBeeAgent = {
  name: 'Swarm (Orchestrator)',
  description: 'Lean orchestrator. Coordinates workers, verification, and integration within repository-backed placement.',
  prompt: SWARM_BEE_PROMPT,
};
