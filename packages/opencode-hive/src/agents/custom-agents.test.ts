import { describe, expect, it } from 'bun:test';
import type { ResolvedCustomAgentConfig } from 'hive-core';
import { FORAGER_BEE_PROMPT } from './forager';
import { CODE_REVIEWER_PROMPT } from './code-reviewer';
import { PLAN_REVIEWER_PROMPT } from './plan-reviewer';
import { SIMPLICITY_REVIEWER_PROMPT } from './simplicity-reviewer';
import { APPROACH_ADVISOR_PROMPT } from './approach-advisor';
import { VULNERABILITY_REVIEWER_PROMPT } from './vulnerability-reviewer';
import { SCOUT_BEE_PROMPT, renderScoutBeePrompt } from './scout';
import { createHostProfile } from '../runtime/host-profile';
import { buildCustomSubagents } from './custom-agents';
import type { RuntimeSubagentConfig } from './custom-agents';
import { CUSTOM_AGENT_RESERVED_NAMES } from 'hive-core';
import { ENGINEERING_JUDGMENT_PROMPT } from './engineering-judgment';

function countOccurrences(content: string, needle: string): number {
  return content.split(needle).length - 1;
}

describe('buildCustomSubagents', () => {
  it('derives a custom subagent from its base prompt and permission rules unchanged', () => {
    const permission: RuntimeSubagentConfig['permission'] = [{ action: 'edit', resource: '*', effect: 'deny' }];
    const host = createHostProfile();
    const basePrompt = renderScoutBeePrompt(host) + '\n## host system\n';
    const derived = buildCustomSubagents({
      customAgents: { 'scout-docs': { baseAgent: 'scout-researcher', description: 'Docs research.', autoLoadSkills: [] } },
      baseAgents: { 'scout-researcher': { mode: 'subagent', description: 'Base Scout', prompt: basePrompt, permission } },
    });
    expect(derived['scout-docs']?.prompt).toBe(basePrompt);
    expect(derived['scout-docs']?.prompt).toContain(`\`${host.shell.tool}\` writes`);
    expect(derived['scout-docs']?.permission).toBe(permission);
  });

  it('builds derived subagents for scout, forager, and reviewer bases', () => {
    const rule = (action: string, effect: 'allow' | 'ask' | 'deny', resource = '*') => ({ action, resource, effect });
    const scoutPermission: RuntimeSubagentConfig['permission'] = [
      rule('hive_*', 'deny'), rule('hive_context_read', 'allow'), rule('edit', 'deny'), rule('subagent', 'deny'),
      rule('skill', 'allow'), rule('webfetch', 'allow'), rule('shell', 'ask'), rule('shell', 'allow', 'git status*'),
    ];
    const foragerPermission: RuntimeSubagentConfig['permission'] = [rule('subagent', 'deny'), rule('skill', 'allow')];
    const reviewerPermission: RuntimeSubagentConfig['permission'] = [rule('edit', 'deny'), rule('subagent', 'deny'), rule('skill', 'allow')];

    const baseAgents = {
      'scout-researcher': {
        model: 'base/scout-model',
        variant: 'low',
        mode: 'subagent' as const,
        description: 'Base Scout',
        prompt: SCOUT_BEE_PROMPT,
        permission: scoutPermission,
      },
      'forager-worker': {
        model: 'base/forager-model',
        variant: 'medium',
        mode: 'subagent' as const,
        description: 'Base Forager',
        prompt: FORAGER_BEE_PROMPT,
        permission: foragerPermission,
      },
      'plan-reviewer': {
        model: 'base/plan-model',
        variant: 'low',
        mode: 'subagent' as const,
        description: 'Base Plan Reviewer',
        prompt: PLAN_REVIEWER_PROMPT,
        permission: reviewerPermission,
      },
      'code-reviewer': {
        model: 'base/code-model',
        variant: 'low',
        mode: 'subagent' as const,
        description: 'Base Code Reviewer',
        prompt: CODE_REVIEWER_PROMPT,
        permission: reviewerPermission,
      },
      'simplicity-reviewer': {
        model: 'base/simplicity-model',
        variant: 'low',
        mode: 'subagent' as const,
        description: 'Base Simplicity Reviewer',
        prompt: SIMPLICITY_REVIEWER_PROMPT,
        permission: reviewerPermission,
      },
      'approach-advisor': {
        model: 'base/advisor-model',
        variant: 'low',
        mode: 'subagent' as const,
        description: 'Base Approach Advisor',
        prompt: APPROACH_ADVISOR_PROMPT,
        permission: reviewerPermission,
      },
      'vulnerability-reviewer': {
        model: 'base/security-model',
        variant: 'high',
        mode: 'subagent' as const,
        description: 'Base Vulnerability Reviewer',
        prompt: VULNERABILITY_REVIEWER_PROMPT,
        permission: reviewerPermission,
      },
    };

    const customAgents: Record<string, ResolvedCustomAgentConfig> = {
      'scout-docs': {
        baseAgent: 'scout-researcher',
        description: 'Use for documentation-heavy research tasks.',
        model: 'custom/scout-model',
        variant: 'medium',
        autoLoadSkills: [],
      },
      'forager-ui': {
        baseAgent: 'forager-worker',
        description: 'Use for UI-heavy implementation tasks.',
        model: 'custom/model',
        variant: 'high',
        autoLoadSkills: ['test-driven-development'],
      },
      'reviewer-security': {
        baseAgent: 'code-reviewer',
        description: 'Use for security-focused review passes.',
        model: 'base/code-model',
        variant: 'low',
        autoLoadSkills: [],
      },
      'reviewer-minimalist': {
        baseAgent: 'simplicity-reviewer',
        description: 'Use for adversarial deletion-biased cleanup passes.',
        autoLoadSkills: ['adversarial-review'],
      },
      'security-supply-chain': {
        baseAgent: 'vulnerability-reviewer',
        description: 'Use for dependency and build-chain attack paths.',
        model: 'custom/security-model',
        variant: 'xhigh',
        autoLoadSkills: [],
      },
    };

    const derived = buildCustomSubagents({ customAgents, baseAgents });

    expect(derived['scout-docs'].mode).toBe('subagent');
    expect(derived['scout-docs'].prompt).toContain(SCOUT_BEE_PROMPT);
    expect(derived['scout-docs'].prompt).toContain('Do not diagnose the cause of an observed failure');
    expect(derived['scout-docs'].prompt).not.toContain('Use for documentation-heavy research tasks.');
    expect(derived['scout-docs'].permission).toEqual(scoutPermission);
    expect(derived['scout-docs'].description).toBe('Use for documentation-heavy research tasks.');
    expect(derived['scout-docs'].model).toBe('custom/scout-model');
    expect(derived['scout-docs'].variant).toBe('medium');

    expect(derived['forager-ui'].mode).toBe('subagent');
    expect(derived['forager-ui'].prompt).toContain(FORAGER_BEE_PROMPT);
    expect(derived['forager-ui'].permission).toEqual(baseAgents['forager-worker'].permission);
    expect(derived['forager-ui'].description).toBe('Use for UI-heavy implementation tasks.');
    expect(derived['forager-ui'].model).toBe('custom/model');
    expect(derived['forager-ui'].variant).toBe('high');
    expect(countOccurrences(derived['forager-ui'].prompt!, ENGINEERING_JUDGMENT_PROMPT)).toBe(1);

    expect(derived['reviewer-security'].mode).toBe('subagent');
    expect(derived['reviewer-security'].prompt).toContain(CODE_REVIEWER_PROMPT);
    expect(derived['reviewer-security'].permission).toEqual(baseAgents['code-reviewer'].permission);
    expect(derived['reviewer-security'].description).toBe('Use for security-focused review passes.');
    expect(derived['reviewer-security'].model).toBe('base/code-model');
    expect(countOccurrences(derived['reviewer-security'].prompt!, ENGINEERING_JUDGMENT_PROMPT)).toBe(1);

    expect(derived['reviewer-minimalist'].mode).toBe('subagent');
    expect(derived['reviewer-minimalist'].prompt).toContain(SIMPLICITY_REVIEWER_PROMPT);
    expect(derived['reviewer-minimalist'].permission).toEqual(baseAgents['simplicity-reviewer'].permission);
    expect(derived['reviewer-minimalist'].description).toBe('Use for adversarial deletion-biased cleanup passes.');
    // A custom agent without a resolved Hive model registers none and inherits the native model.
    expect(derived['reviewer-minimalist']).not.toHaveProperty('model');
    expect(derived['reviewer-minimalist']).not.toHaveProperty('variant');
    expect(derived['security-supply-chain']).toMatchObject({
      mode: 'subagent',
      description: 'Use for dependency and build-chain attack paths.',
      model: 'custom/security-model',
      variant: 'xhigh',
      permission: baseAgents['vulnerability-reviewer'].permission,
    });
    expect(derived['security-supply-chain'].prompt).toContain(VULNERABILITY_REVIEWER_PROMPT);
  });

  it('registers custom forager runtime prompts when the base forager prompt is runtime-only', () => {
    const registeredRuntimePrompts: Record<string, string> = {};
    const baseAgents = {
      'scout-researcher': {
        mode: 'subagent' as const,
        description: 'Base Scout',
        prompt: SCOUT_BEE_PROMPT,
      },
      'forager-worker': {
        mode: 'subagent' as const,
        description: 'Base Forager',
        permission: [{ action: 'subagent', resource: '*', effect: 'deny' }],
      },
      'plan-reviewer': {
        mode: 'subagent' as const,
        description: 'Base Plan Reviewer',
        prompt: PLAN_REVIEWER_PROMPT,
      },
      'code-reviewer': {
        mode: 'subagent' as const,
        description: 'Base Code Reviewer',
        prompt: CODE_REVIEWER_PROMPT,
      },
      'simplicity-reviewer': {
        mode: 'subagent' as const,
        description: 'Base Simplicity Reviewer',
        prompt: SIMPLICITY_REVIEWER_PROMPT,
      },
      'approach-advisor': {
        mode: 'subagent' as const,
        description: 'Base Approach Advisor',
        prompt: APPROACH_ADVISOR_PROMPT,
      },
    };

    const derived = buildCustomSubagents({
      customAgents: {
        'forager-ui': {
          baseAgent: 'forager-worker',
          description: 'Use for UI-heavy implementation tasks.',
          autoLoadSkills: ['test-driven-development'],
        },
      },
      baseAgents: baseAgents as any,
      baseRuntimePrompts: {
        'forager-worker': `${FORAGER_BEE_PROMPT}\n\n# Base forager skills`,
      },
      registerRuntimePrompt: (agentName: string, prompt: string) => {
        registeredRuntimePrompts[agentName] = prompt;
      },
    } as any);

    expect(derived['forager-ui'].prompt).toBeUndefined();
    expect(derived['forager-ui'].description).toBe('Use for UI-heavy implementation tasks.');
    expect(derived['forager-ui'].permission).toEqual(baseAgents['forager-worker'].permission);
    expect(registeredRuntimePrompts['forager-ui']).toContain(FORAGER_BEE_PROMPT);
    expect(registeredRuntimePrompts['forager-ui']).toContain('# Base forager skills');
    expect(registeredRuntimePrompts['forager-ui']).not.toContain('Use for UI-heavy implementation tasks.');
    expect(countOccurrences(registeredRuntimePrompts['forager-ui'], ENGINEERING_JUDGMENT_PROMPT)).toBe(1);
  });
});

describe('CUSTOM_AGENT_RESERVED_NAMES', () => {
  it('includes hive-builder and builder as reserved names', () => {
    expect(CUSTOM_AGENT_RESERVED_NAMES).toContain('hive-builder');
    expect(CUSTOM_AGENT_RESERVED_NAMES).toContain('builder');
  });
});
