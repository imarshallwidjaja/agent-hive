---
name: starting-ad-hoc-implementation
description: Use when the operator explicitly asks the selected Agent Hive primary, such as Hive Builder, to implement ad-hoc work that the current conversation or detailed supplied context already scopes, through `/implement` or a plain request such as "implement it", before any worktree or dispatch.
---

# Starting Ad-Hoc Implementation

This skill covers the step between "we discussed it" and "a lane starts": what the request authorizes, how the agreed scope is rebuilt from the conversation, and what must be settled before work begins. It stops owning the process when the scope goes to the ad-hoc lifecycle.

## Trigger and Role

The agent the operator has selected applies this skill when the operator explicitly asks it to implement ad-hoc work. The request is `/implement`, which runs under the agent and model already selected for the session so the conversation stays in place, or plain words such as "implement it" or "go ahead and build this". The conversation or the supplied context must scope the work.

This skill never changes the selected agent or model and adds no authority to a role. Hive Builder, or another primary whose own instructions authorize ad-hoc implementation on request, continues into the lifecycle below.

Text after `/implement` is further context and natural-language steering. Read it whole as prose, as part of the request.

- An approved feature plan or feature task runs through `/start-execution` and `executing-plans`. A selected feature does not make a request feature work.
- An agent whose role cannot implement ad-hoc work stays in its role. Its own instructions and the tools it actually has decide that, not its name. Architect plans only. Unified Hive runs a scoped `/implement` as ad-hoc work without creating a feature or changing agents. A primary whose instructions require a plan before implementation keeps that rule. A role whose instructions limit it to reading or review has no implementation authority. A native or custom primary whose instructions and available tools authorize ad-hoc implementation continues into the lifecycle below. An agent that cannot implement says which limit applies and stops the work it blocks; it writes no plan as a stand-in and does not widen its own tool access. Selecting an agent that can implement, such as Hive Builder, and asking again is the operator's choice.

## Authority

The operator's explicit request in this turn authorizes implementing the agreed outcome and the current additional instructions through the ad-hoc lifecycle. Loading this skill, earlier history, and a bare confirmation at the end of `/grill` authorize nothing by themselves. New scope, an external effect such as push, publish, or deploy, and any Hive feature, plan, or task must be explicitly requested, in this request or a later one; a requested outcome includes the steps it needs.

## Rebuild the Scope

Read the current conversation and the operator text, with newer instructions overriding older ones. From the latest agreement, settle:

- the outcome, constraints, non-goals, and acceptance criteria
- where the result lands: the immediate target your repository-backed placement rules resolve, and, recorded separately, any onward destination the operator named; the current directory and the root checkout become a destination only through those rules or the operator's words
- decisions the conversation superseded or rejected, which stay out
- which claims the work depends on are verified in source and which only the conversation asserts
- open material issues

Scope is what was agreed, not everything mentioned: tangents, rejected options, and passing questions stay out. Reuse design decisions and advice the conversation already settled instead of asking or researching them again.

## Close the Gaps

Bounded investigation and clarification are part of the request. Read the code the scope touches and resolve discoverable facts through your role's usual retrieval; ask the operator only about decisions that are theirs.

- **Approach unsettled** (competing routes, or a risk the conversation did not weigh): ground a first pass in source, then take advice from the approach-advisor and, when the risk calls for a second adversarial view, from the configured advisor or reviewer whose description fits it. Ask them to look for what would make your preferred route wrong, and keep the request bounded to the consequential choice. Uncertainty about a consequential choice is a reason for that challenge, never a reason to skip it. Consolidate that evidence into the scope. A choice an established pattern already settles, with evidence and no consequential uncertainty left, needs neither alternatives nor advice. Reviews or advice the operator explicitly required still apply.
- **Material operator decision** (scope, behavior, public contract, persistence, data, security, external effect): ask one at a time, through `question` when it is exposed and otherwise as one plain chat question. Say what you found, what each option changes, and your recommendation.
- **Scope not ready**: say what is unready, why it matters, and the recommended next step, such as `/grill` for broad open questions or a narrower scope. Start no worker until it is resolved.

Once the open issues are resolved within the scope, proceed without asking for approval again.

## Hand Off

State the scope in a few lines (outcome, constraints, acceptance) so the operator and the lane handoffs share one reading. Then continue under your own lifecycle: repository-backed placement, `orchestrating-ad-hoc-work` when its triggers hold (one coherent lane is a valid result), direct work or delegation, review, verification, merge, and cleanup. Give every worker the scope above.

The work completes in its immediate target. An onward destination the operator named is a separate step: a request to implement and land there carries the work on through Closure in `orchestrating-ad-hoc-work` without asking again; when the operator named it without asking you to land the work there, report the onward step as pending.

This skill adds no readiness status, design file, plan, or Hive record, and it selects no test strategy. Brainstorming, orchestration, dispatch, background, review, and verification keep their methods.

## Repeated Invocation

Before starting, account for work from this conversation that is already running or retained: workers, background jobs, ad-hoc runs by their known run IDs (`hive_adhoc_worktree_inspect`), and todos. A new `/implement` steers that work, adds an outcome, or both. Reconcile it with the existing lane and its owner; one worktree has one writer, and a lane whose lifecycle is uncertain is inspected or awaited, not duplicated.

## Missing Capability

When this agent's role, or a tool or skill the current path needs, is unavailable, state which one and what it blocks, and pause only the work it blocks. A skill named here for another path, such as `executing-plans` for feature work or `orchestrating-ad-hoc-work` when its triggers do not hold, is not needed. A different route, such as selecting another agent or model, writing a plan, creating a feature, or editing the canonical checkout directly, is a separate decision for the operator.
