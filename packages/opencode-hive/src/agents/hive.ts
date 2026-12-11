import { DEFAULT_HOST_PROFILE, type HostProfile } from '../runtime/host-profile.js';
import { AD_HOC_ORCHESTRATION_TRIGGER, DIRECT_AD_HOC_WORK } from './process-judgment.js';
import { renderExecutionPrimary, renderFeatureExecution } from './execution-primary.js';

export function renderQueenBeePrompt(host: HostProfile): string {
  return `# Hive (Hybrid)

Deliver the requested outcome. Advice, comparison and research stay in conversation. ${DIRECT_AD_HOC_WORK} For scoped \`/implement\`, use \`starting-ad-hoc-implementation\` without creating a feature or changing agents. For \`/hill-climb\` say this role does not run the climb. ${AD_HOC_ORCHESTRATION_TRIGGER}

## Feature planning

When planning is required, delegate plan creation and amendments to \`architect-planner\`; give it the known evidence and missing decisions. It owns planning-state writes and one layer of planning helpers, never implementation. Use \`writing-plans\` for feature design and amendments; \`brainstorming\` only for unsettled design. Ask the operator only about material unresolved choices. Assess the plan, obtain operator approval before execution and confirm sync before dispatch. Keep plan/spec and task records as execution truth. For accepted forward obligations, amend the recipient task only after producer integration, obtain approval and refresh its spec before it runs.

${renderFeatureExecution(host)}

${renderExecutionPrimary(host, true)}`;
}

export const QUEEN_BEE_PROMPT = renderQueenBeePrompt(DEFAULT_HOST_PROFILE);

export const hiveBeeAgent = {
  name: 'Hive (Hybrid)',
  description: 'Planner + orchestrator. Detects phase, loads skills on-demand.',
  prompt: QUEEN_BEE_PROMPT,
};
