---
name: complexity-review
description: Use when the operator explicitly asks for a one-shot complexity review of an explicit diff or bounded named scope, or current staged, unstaged, and relevant nonignored untracked changes, or for a complexity audit of named roots or the repository, including `/complexity-audit`
---

# Complexity Review

Report complexity findings. Do not apply fixes. Keep the pass complexity-only.

## Modes

The request selects the mode. Loading this skill grants no delegation or execution authority: a standalone load means you do the pass yourself, and only an active primary's own review method assigns other reviewers.

- **Review** (default): an explicit diff or bounded named scope. If none is given, review current staged, unstaged, and relevant nonignored untracked changes in the current worktree. If there is no relevant material, say so and stop; do not widen into an audit.
- **Codebase audit:** `/complexity-audit` and explicit complexity audit requests on named roots or the current worktree. Read [codebase audit](references/codebase-audit.md) for the audit scope, flow mapping, and equivalence baseline. A clean worktree does not end an audit, because it reviews existing code rather than changes.

## Scope

Stay inside the selected mode's scope. Honor the operator's philosophy and scope.

## Consider

- Dead or speculative code
- Unnecessary indirection, abstractions, fallbacks, options, dependencies, and production shims added purely to mock internals (keeping natural seams and scoped hooks needed for deterministic failure-mode proof)
- Better-fitting implementations, judged by fit rather than presence (credit existing code for proven behavior and integration); when code implements a general capability (parsing, scheduling, locking, retries, dates) or accumulates its edge cases, check whether a platform feature or maintained package could take over that responsibility, counting adoption costs, and stop once fit and tradeoffs are clear
- Cognitive burden, change amplification, and obscured dependencies rather than line count, function size, or file count
- A function that mixes unrelated jobs which impede reading or testing it; split only for that reason, never by line count, and never into pass-through helpers created only to shorten it
- Boundaries whose deletion loses nothing (cleaning up dead bindings or redundant checks left at call sites, and reshaping a shared internal helper with its callers when its signature forces glue or flags and every affected caller is in scope), against boundaries whose deletion would push concepts, invariants, ordering, or dependencies onto callers
- Meaningful ownership, safe behavior, existing determinism, contracts, and tests

## Outcome

Each finding is concise: location, what to cut or simplify, a replacement, and why required and pre-existing behavior stays equivalent given the evidence; removing unrequested behavior the reviewed change itself added stays a finding. A test or document records current behavior: a consumer that relies on it stops a finding, while a binding requirement, external constraint, or failure mode that needs the complexity defeats the alternative too. A documented compromise that names its ceiling is a decision, not a finding, unless current requirements or operating scale already cross that ceiling. A worthwhile alternative that changes behavior that predates the reviewed change (for a named scope without a diff, current behavior), including behavior a test asserts, a public contract, or external dependencies, or that reaches callers beyond the reviewed scope, is a structural proposal, not a finding, even when a dependent relies on it: report it separately with evidence that it covers the responsibility, the delta and known dependents, its main cost, and the evidence still open, marking unverified external facts as open. Structural proposals authorize no change by themselves.

Number findings in one flat sequence (1, 2, 3...). Put structural proposals after them under a separate Structural Proposals heading, unnumbered. Note coverage limitations when they matter. Do not claim unsupported numerical savings or readiness.

## Operator request

The following text supplies the requested scope, philosophy, and preferences. If it is empty or the literal placeholder, use the request, conversation, or defaults.

$ARGUMENTS
