import * as path from 'node:path';
import { Effect } from 'effect';
import type { Scope } from 'effect';
import { Model, Tool } from '@opencode/plugin/effect';
import type { Agent, Plugin } from '@opencode/plugin/effect';
import type { SessionContext } from '@opencode/plugin/effect/session';
import { canonicalProjectRoot, detectContext, type ConfigService, type ResolvedCustomAgentConfig } from 'hive-core';
import { HIVE_COMMANDS } from '../commands/registry.js';
import { hiveCommandRenderers } from '../commands/renderers.js';
import { SUBAGENT_CLARIFICATION_PROMPT } from '../hooks/system-hook.js';
import { prepareNativeHiveSkills, type PreparedNativeHiveSkills } from '../skills/native-materializer.js';
import { createHiveServices, type HiveServices } from '../runtime/hive-services.js';
import { createHiveOperations } from '../runtime/hive-tools.js';
import type { CouncilAgentDescriptor } from '../runtime/councils.js';
import { CODEMODE_READ_TOOLS, createHostProfile, renderBackgroundReportFact, renderRequestGuidanceSections, type HostProfile } from '../runtime/host-profile.js';
import { buildRoleCatalog, createCommandContext } from '../runtime/role-catalog.js';
import type { HostCheckedHiveAgent, RoleCatalog, SkillLookups } from '../runtime/role-catalog.js';
import {
  PRIMARY_ONLY_TOOLS,
  authorizeHiveCall,
  authorizeNativeCall,
  canonicalToolName,
  createRolePolicy,
  deniedNativeBypassTools,
  isToolUnconditionallyDenied,
  nativeCallNeedsAncestry,
  nativeSubagentBoundary,
  resolveCallerAuthority,
  toV2PermissionRules,
  type BuiltInRole,
  type CallDecision,
  type CallerAuthority,
  type RolePolicy,
} from '../runtime/role-policy.js';
import { createVerifiedReadAccess, type VerifiedTreeReadAccess } from './client.js';
import type { Identity } from './identity.js';
import type { V2Options } from './options.js';
import { createHiveToolRegistrar, type HiveCaller, type HiveToolRegistrar } from './tools.js';

/**
 * The OpenCode v2 catalog: Hive services for the real project root, one host profile, the role catalog and its
 * guards, and the agent, skill, command, tool and request-time registrations built from them.
 *
 * Native configuration owns what the host lets users set (default agent, presentation, model and variant, limits and
 * permission visibility); Hive registers defaults for those and does not try to win them back. What Hive does own is
 * enforced at request and execution time, where user configuration cannot replace it: each Hive role's canonical
 * instructions, and which Hive operations and native effects a caller may run, judged from the caller's role and the
 * session's actual parent, never from the agent's editable mode or description.
 */
export interface V2Catalog {
  readonly services: HiveServices;
  readonly host: HostProfile;
  readonly roles: RoleCatalog;
  readonly authority: HiveAuthority;
  /** Tasks 6 and 7 register their tools here so flags and guards stay identical. */
  readonly registrar: HiveToolRegistrar;
  /** Verified, read-only access to session history on this server. */
  readonly readAccess: VerifiedTreeReadAccess;
}

export interface HiveAuthority {
  readonly policy: Record<BuiltInRole, RolePolicy>;
  readonly customAgents: Record<string, ResolvedCustomAgentConfig>;
  resolve(agent: string): CallerAuthority;
  /** Whether the session has a native parent, read from the host. Fails when the session cannot be read. */
  isChild(sessionID: string): Effect.Effect<boolean, Tool.Error>;
  /** Guards a Hive tool call; used by every Hive executor and by the `execute.before` hook. */
  guardHive(tool: string, caller: HiveCaller): Effect.Effect<void, Tool.Error>;
  /** Guards a native tool call, including Code Mode inner calls, by the host's tool name. */
  guardNative(tool: string, toolInput: unknown, caller: HiveCaller): Effect.Effect<void, Tool.Error>;
}

export function registerCatalog(input: { context: Plugin.Context; identity: Identity; options: V2Options }): Effect.Effect<V2Catalog, never, Scope.Scope> {
  const { context, identity, options } = input;
  return Effect.gen(function* () {
    // The session's exact directory is the activation identity. Hive's state belongs to the project checkout the
    // host resolved for it, so a session opened in a subdirectory shares the checkout's `.hive`, manifest and
    // constraints instead of starting its own, and a Hive task worktree maps back to its feature.
    const workTarget = context.location.project.directory;
    const detected = detectContext(workTarget);
    const projectRoot = canonicalProjectRoot(detected.projectRoot);
    const services = createHiveServices({ projectRoot, detectedFeature: detected.feature, nativeObservationOwner: 'opencode-v2' });
    const { configService } = services;
    if (services.configFallbackWarning) console.warn(`[hive:config] ${services.configFallbackWarning}`);
    const host = createHostProfile('opencode-v2', { readTransport: options.readTransport });
    // The live catalog read by `effectiveSkills` settles user shadows, so no bundled skill is withheld on a disk guess.
    const prepared = yield* Effect.promise(() => prepareNativeHiveSkills({ host, directory: projectRoot, worktree: workTarget, disableSkills: configService.getDisabledSkills(), hostResolvesShadows: true }));
    const roles = buildRoleCatalog(host, configService);
    const authority = createHiveAuthority(context, roles.customAgents);
    const registrar = createHiveToolRegistrar({ context, readTransport: host.readTransport, guard: authority.guardHive });
    const skills = effectiveSkills(context, prepared);

    yield* registerAgents(context, roles, authority);
    yield* context.skill.transform((editor) => {
      for (const skill of prepared.skillsByName.values()) {
        editor.add({ id: hiveSkillId(skill), name: skill.name, description: skill.description, path: path.join(skill.materializedDir, 'SKILL.md'), content: skill.content } as never);
      }
    });
    yield* registerCommands(context, { host, configService, roles });
    yield* registrar.register(createHiveOperations(services, (signal) => Effect.runPromise(context.agent.list(), { signal })
      .then(({ data }) => councilAgents(roles, data))));
    yield* context.tool.hook('execute.before', (event) => {
      const tool = canonicalToolName(event.tool);
      return tool.startsWith('hive_')
        ? authority.guardHive(tool, { sessionID: event.sessionID, agent: event.agent })
        : authority.guardNative(tool, event.input, { sessionID: event.sessionID, agent: event.agent });
    });
    yield* registerRequestPolicy(context, { host, roles, authority, skills });

    const readAccess = createVerifiedReadAccess({ server: options.server, identity, directory: context.location.directory });
    return { services, host, roles, authority, registrar, readAccess };
  });
}

export function createHiveAuthority(context: Pick<Plugin.Context, 'session'>, customAgents: Record<string, ResolvedCustomAgentConfig>): HiveAuthority {
  const policy = createRolePolicy(customAgents);
  const resolve = (agent: string) => resolveCallerAuthority(agent, policy, customAgents);
  const isChild = (sessionID: string) => context.session.get({ sessionID: sessionID as never }).pipe(
    Effect.map((session) => session.parentID !== undefined),
    Effect.mapError(() => new Tool.Error({ message: `Hive could not read session ${sessionID} to check its parent; the call is denied.` })),
  );
  const enforce = (decision: CallDecision) => 'reason' in decision ? Effect.fail(new Tool.Error({ message: decision.reason })) : Effect.void;
  return {
    policy,
    customAgents,
    resolve,
    isChild,
    guardHive: (tool, caller) => {
      const authorityOf = resolve(caller.agent);
      const ancestry = PRIMARY_ONLY_TOOLS.includes(canonicalToolName(tool)) && authorityOf.kind !== 'native-subagent' ? isChild(caller.sessionID) : Effect.succeed(false);
      return ancestry.pipe(Effect.flatMap((child) => enforce(authorizeHiveCall(policy, { tool, caller: authorityOf, isChild: child }))));
    },
    guardNative: (tool, toolInput, caller) => {
      const authorityOf = resolve(caller.agent);
      const ancestry = nativeCallNeedsAncestry(tool) ? isChild(caller.sessionID) : Effect.succeed(false);
      return ancestry.pipe(Effect.flatMap((child) => enforce(authorizeNativeCall(policy, { tool, toolInput, caller: authorityOf, isChild: child }))));
    },
  };
}

/**
 * A Hive `provider/model-id` and optional variant as the native v2 model reference. Configuration validation has
 * already rejected malformed models, so the native parser throwing here is an internal error, never an omission.
 */
export function toModelRef(model: string, variant: string | undefined): Model.Ref {
  const ref = Model.Ref.parse(model);
  return variant === undefined ? ref : Model.Ref.make({ ...ref, variant: Model.VariantID.make(variant) });
}

/**
 * Registers every Hive agent as a native default. This runs before the host applies the user's agent configuration,
 * so the user's settings for an agent win. Permission rules deny every Hive tool, allow the role's grants, then add
 * the role's native rules and deny the native bypass tools the execution guard refuses to that agent (the same
 * `deniedNativeBypassTools` list); user rules come after and can widen what is visible, but the execution guards still
 * decide what runs.
 */
function registerAgents(context: Plugin.Context, roles: RoleCatalog, authority: HiveAuthority) {
  const bypassDeny = (agent: string) => deniedNativeBypassTools(authority.resolve(agent)).map((action) => ({ action, resource: '*', effect: 'deny' as const }));
  return context.agent.transform((editor) => {
    for (const [id, entry] of Object.entries(roles.agents)) {
      editor.update(id, (agent) => {
        agent.mode = entry.mode;
        agent.hidden = entry.hidden ?? false;
        if (entry.description !== undefined) agent.description = entry.description;
        if (entry.prompt !== undefined) agent.system = entry.prompt;
        if (entry.model !== undefined) agent.model = toModelRef(entry.model, entry.variant);
        agent.permissions.push(...toV2PermissionRules(entry.permission), ...bypassDeny(id));
      });
    }
    for (const name of ['general', 'explore'] as const) {
      editor.update(name, (agent) => {
        agent.permissions.push(...toV2PermissionRules(nativeSubagentBoundary(name, undefined).permission), ...bypassDeny(name));
      });
    }
    editor.default(roles.defaultAgent);
  }).pipe(Effect.asVoid);
}

/** The catalog id Hive registers a bundled skill under: its folder name in the materialized directory. */
const hiveSkillId = (skill: { materializedDir: string }) => path.basename(skill.materializedDir);

/**
 * The skills an agent can load right now, read from the host's effective skill catalog, so skills from the user's
 * configured sources count. A unique user entry wins over Hive's bundled entry for a name-based requirement;
 * multiple user entries stay ambiguous. Explicit ids retain their exact entry. The public local catalog is infallible.
 */
function effectiveSkills(context: Plugin.Context, prepared: PreparedNativeHiveSkills): Effect.Effect<SkillLookups> {
  const bundledPaths = new Set([...prepared.skillsByName.values()].map((skill) => path.join(skill.materializedDir, 'SKILL.md')));
  return Effect.suspend(() => context.skill.list()).pipe(
    Effect.map(({ data }): SkillLookups => {
      const byName = new Map<string, typeof data[number]>();
      const ambiguousNames = new Map<string, readonly string[]>();
      for (const name of new Set(data.map((skill) => skill.name))) {
        const candidates = data.filter((skill) => skill.name === name);
        const user = candidates.filter((skill) => !bundledPaths.has(skill.path));
        const preferred = user.length ? user : candidates;
        if (preferred.length === 1) byName.set(name, preferred[0]!);
        else ambiguousNames.set(name, preferred.map((skill) => skill.id));
      }
      return { nativeSkillsByName: byName, nativeSkillsById: new Map(data.map((skill) => [skill.id, skill])), ambiguousNames, skillsByName: new Map(), skipped: prepared.skipped };
    }),
    Effect.orDie,
  );
}

/** Whether the host can call an installed Hive agent: a role Hive registers as a subagent cannot be called as one after the operator makes it a primary. */
function isCallable(roles: RoleCatalog, name: string, agent: Agent.Info | undefined): agent is Agent.Info {
  return agent !== undefined && (roles.agents[name]?.mode === 'primary' || agent.mode !== 'primary');
}

/** The roster commands render against, from the agents the host has now (disabled or overridden agents included). */
function effectiveCommandAgents(roles: RoleCatalog, installed: ReadonlyArray<Agent.Info>): Record<string, HostCheckedHiveAgent> {
  const byId = new Map(installed.map((agent) => [agent.id as string, agent]));
  return Object.fromEntries(Object.entries(roles.declaredAgents).map(([name, canonical]) => {
    const agent = byId.get(name);
    if (!agent) return [name, { ...canonical, available: false }];
    return [name, {
      ...canonical,
      available: isCallable(roles, name, agent),
      description: agent.description ?? canonical.description,
      model: agent.model ? `${agent.model.providerID}/${agent.model.id}` : undefined,
      variant: agent.model?.variant,
    }];
  }));
}

/**
 * The agents a council may seat, from the agents the host has now. Availability follows the host as for commands,
 * but each description stays the canonical Hive one, so a native description override cannot turn a starter template
 * into a seat or rewrite the configuration data a council roster reports.
 */
function councilAgents(roles: RoleCatalog, installed: ReadonlyArray<Agent.Info>): Record<string, CouncilAgentDescriptor> {
  const byId = new Map(installed.map((agent) => [agent.id as string, agent]));
  return Object.fromEntries(Object.entries(roles.declaredAgents).map(([name, canonical]) => [name, {
    baseAgent: canonical.baseAgent,
    available: isCallable(roles, name, byId.get(name)),
    description: canonical.description,
  }]));
}

/**
 * Commands render when invoked, against the agents current at that moment. A command bound to an agent
 * follows native configured commands: it switches the session to the agent, then to the agent's effective model and
 * variant, before prompting.
 */
function registerCommands(context: Plugin.Context, input: { host: HostProfile; configService: ConfigService; roles: RoleCatalog }) {
  const { host, configService, roles } = input;
  return context.command.transform((editor) => {
    for (const command of HIVE_COMMANDS) {
      const agentID = 'agent' in command ? command.agent : undefined;
      editor.add({
        name: command.key,
        description: command.description,
        execute: (invocation) => Effect.gen(function* () {
          const installed = (yield* context.agent.list()).data;
          const agents = effectiveCommandAgents(roles, installed);
          const text = yield* Effect.promise(async () => hiveCommandRenderers[command.key](invocation.prompt.text, createCommandContext({ host, configService, agents })));
          if (agentID !== undefined) {
            const target = installed.find((agent) => agent.id === agentID);
            if (!target) return yield* Effect.fail(new Error(`The /${command.key} command needs the ${agentID} agent, which is not available in this configuration.`));
            const session = yield* context.session.get({ sessionID: invocation.sessionID });
            if (session.agent !== agentID) yield* context.session.switchAgent({ sessionID: invocation.sessionID, agent: target.id });
            if (target.model) yield* context.session.switchModel({ sessionID: invocation.sessionID, model: target.model });
          }
          yield* context.session.prompt({ ...invocation.prompt, sessionID: invocation.sessionID, text, delivery: invocation.delivery } as never);
        }),
      });
    }
  }).pipe(Effect.asVoid);
}

/**
 * How a request's system prompt is shaped. A `turn-prefixed` request (an ordinary turn, `context`, and the compaction
 * that summarizes such turns) gets the full turn prefix, identical for both, so a compaction summarizes the session
 * under the rules its turns ran under and reuses their prompt prefix. An `auxiliary` request (`generate`) gets only the
 * role instructions and skill guidance.
 */
type RequestShape = 'turn-prefixed' | 'auxiliary';

/**
 * Keeps each Hive role's canonical instructions in every model request it makes:
 * ordinary turns (`context`) and the public auxiliary requests that carry the agent (`compaction`, `generate`). An
 * agent the user gave its own system prompt keeps it, and the Hive instructions follow it; nothing the user wrote is
 * replaced. Skill guidance (the skill name lookup and auto-load names) is resolved against the live skill catalog on
 * each request. Turn-prefixed requests first drop from `event.tools` every tool Hive refuses the caller for any input
 * (`isToolUnconditionallyDenied`), so a broad user allow rule does not ship refused schemas; a compaction drops the
 * same tools as the turn it summarizes, and the execution guards still decide each call. A Hive role's turn-prefixed
 * request then gets the actionable host guidance its remaining tools support (`renderRequestGuidance`: subagent wait,
 * background shell, read transport, compaction recovery), so a terminal role is never told to delegate and a child is
 * never told to call a primary-only tool, and the background report fact when the agent's effective `system` (a user
 * prompt) replaced the host prompt that states it. A section the system text already holds is not repeated. Under the `codemode`
 * read transport an agent that reaches none of its Code Mode reads gets a plain notice instead of the read guidance. Child sessions also get the subagent clarification
 * rule. The title request names no agent and is left alone. No request reads `.hive`: the session's route and
 * standing constraints reach it as a session instruction entry (`session-instructions.ts`).
 */
function registerRequestPolicy(context: Plugin.Context, input: { host: HostProfile; roles: RoleCatalog; authority: HiveAuthority; skills: Effect.Effect<SkillLookups> }) {
  const { host, roles, authority, skills } = input;
  const canonical = new Map(Object.entries(roles.agents).flatMap(([id, entry]) => {
    const text = roles.requestPrompts.get(id) ?? entry.prompt;
    return text ? [[id, text] as const] : [];
  }));
  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    console.warn(message);
  };
  const apply = (event: SessionContext, shape: RequestShape) => Effect.gen(function* () {
    const agent: string = event.agent;
    const caller = authority.resolve(agent);
    const parts: string[] = [];
    const instructions = canonical.get(agent);
    if (instructions && !event.system.some((part) => 'text' in part && part.text.includes(instructions))) parts.push(instructions);
    const guidance = roles.skillGuidance(agent, yield* skills, warnOnce).trim();
    if (guidance && !event.system.some((part) => 'text' in part && part.text.includes(guidance))) parts.push(guidance);
    if (shape === 'turn-prefixed') {
      // An unreadable parent keeps the primary pruning fallback, but guidance then names neither primary- nor child-only actions.
      const known = yield* authority.isChild(event.sessionID).pipe(Effect.map((value): boolean | undefined => value), Effect.orElseSucceed(() => undefined));
      const child = known ?? false;
      for (const name of Object.keys(event.tools)) {
        if (isToolUnconditionallyDenied(authority.policy, { tool: name, caller, isChild: child })) delete event.tools[name];
      }
      if (caller.kind === 'role') {
        const tools = new Set(Object.keys(event.tools).map(canonicalToolName));
        const granted = CODEMODE_READ_TOOLS.filter((tool) => authority.policy[caller.role].hiveTools.includes(tool));
        // Without Code Mode the host exposes permitted Code Mode tools directly, so a read left in the request is direct
        // whatever the configured transport; the others are reachable only nested inside `execute` under `codemode`.
        const direct = CODEMODE_READ_TOOLS.filter((tool) => tools.has(tool));
        const nested = host.readTransport === 'codemode' && tools.has('execute') ? granted : [];
        const reads = CODEMODE_READ_TOOLS.filter((tool) => direct.includes(tool) || nested.includes(tool));
        const present = (text: string) => event.system.some((part) => 'text' in part && part.text.includes(text)) || parts.some((part) => part.includes(text));
        // A user prompt may already hold these sections; a section is skipped by its heading line. A self-contained role
        // carries the fact in its canonical body. A request-prompt role registers no `system`, so an effective `system`
        // means a user override replaced the host prompt that states the fact, and only then is it added.
        const fact = renderBackgroundReportFact(host).trim();
        if (fact && !present('## Background Reports\n')) {
          // An unreadable agent keeps the host prompt, which normally states the fact, so the failure adds nothing.
          const replaced = yield* context.agent.get({ agentID: event.agent }).pipe(Effect.map(({ data }) => Boolean(data.system)), Effect.orElseSucceed(() => false));
          if (replaced) parts.push(fact);
        }
        for (const section of renderRequestGuidanceSections(host, { child: known, tools, reads })) {
          const heading = section.trim().split('\n')[0]!;
          if (!present(`\n${heading}\n`) && !event.system.some((part) => 'text' in part && part.text.startsWith(`${heading}\n`))) parts.push(section.trim());
        }
        if (host.readTransport === 'codemode' && !tools.has('execute') && granted.length > 0 && direct.length === 0) {
          parts.push(codemodeDiagnostic(caller.role, granted));
          warnOnce(`[hive:config] Agent "${agent}" cannot reach Hive Code Mode reads: its permissions deny execute. Set the oc-arkive option readTransport to "direct" or allow execute for this agent.`);
        }
      }
      if (child) parts.push(SUBAGENT_CLARIFICATION_PROMPT.trim());
    }
    for (const text of parts) event.system.push({ type: 'text', text });
  });
  return Effect.all([
    context.session.hook('context', (event) => apply(event, 'turn-prefixed')),
    context.session.hook('compaction', (event) => apply(event, 'turn-prefixed')),
    context.session.hook('generate', (event) => apply(event, 'auxiliary')),
  ]).pipe(Effect.asVoid);
}

/** Names only the Code Mode reads the role is granted; the notice describes reach, and the guard still decides each call. */
function codemodeDiagnostic(role: BuiltInRole, granted: readonly string[]): string {
  const reads = granted.map((name) => `\`${name}\``).join(', ');
  return `## Hive Read Transport Setup\n\nThis ${role} agent's permissions deny the host's \`execute\` tool, and oc-arkive runs ${reads} inside Code Mode, so those reads are unavailable here. When a task needs them, report this missing capability and what it blocks. The operator can set the oc-arkive option \`readTransport\` to \`direct\` to make them direct tool calls, or allow \`execute\` for this agent.`;
}
