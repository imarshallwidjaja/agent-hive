import type { CustomAgentBase, ResolvedCustomAgentConfig } from 'hive-core';
import type { PermissionRule } from '../runtime/role-policy.js';

/** A registered agent's settings. `model` and `variant` are present only when Hive configuration chose them. */
export type RuntimeSubagentConfig = {
  model?: string;
  variant?: string;
  mode: 'subagent';
  description: string;
  prompt?: string;
  permission: PermissionRule[];
};

type BuildCustomSubagentsInput = {
  customAgents: Record<string, ResolvedCustomAgentConfig>;
  baseAgents: Partial<Record<CustomAgentBase, RuntimeSubagentConfig>>;
  baseRuntimePrompts?: Partial<Record<CustomAgentBase, string>>;
  registerRuntimePrompt?: (agentName: string, prompt: string) => void;
};

export function buildCustomSubagents({
  customAgents,
  baseAgents,
  baseRuntimePrompts = {},
  registerRuntimePrompt,
}: BuildCustomSubagentsInput): Record<string, RuntimeSubagentConfig> {
  const derived: Record<string, RuntimeSubagentConfig> = {};

  for (const [agentName, customConfig] of Object.entries(customAgents)) {
    const baseAgent = baseAgents[customConfig.baseAgent];
    if (!baseAgent) {
      continue;
    }

    const baseRuntimePrompt = baseRuntimePrompts[customConfig.baseAgent];
    const prompt = baseRuntimePrompt === undefined ? baseAgent.prompt : undefined;
    if (baseRuntimePrompt !== undefined) {
      registerRuntimePrompt?.(agentName, baseRuntimePrompt);
    }

    // The resolved custom configuration already carries any model and variant inherited from its Hive base role.
    derived[agentName] = {
      ...(customConfig.model !== undefined ? { model: customConfig.model } : {}),
      ...(customConfig.variant !== undefined ? { variant: customConfig.variant } : {}),
      mode: 'subagent',
      description: customConfig.description,
      ...(prompt !== undefined ? { prompt } : {}),
      permission: baseAgent.permission,
    };
  }

  return derived;
}
