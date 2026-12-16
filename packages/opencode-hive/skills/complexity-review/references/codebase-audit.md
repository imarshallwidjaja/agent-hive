# Codebase audit

This reference covers `/complexity-audit` and explicit complexity audit requests. The lens, finding shape, structural proposal rules, authority limits, and finding numbering in SKILL.md still apply; this file changes only the scope, the equivalence baseline, and the method.

## Scope and baseline

Audit the named roots or natural-language scope; when none is named, audit the current worktree. State the scope and candidate identity before drawing conclusions. Read-only inspection can still have effects: do not install dependencies, update generated files, or run the candidate without the required authorization.

The equivalence baseline is current behavior. Read SKILL.md's "pre-existing behavior" and "behavior that predates the reviewed change" as current behavior, and "the reviewed scope" as the audited roots. An alternative that changes current behavior or reaches callers beyond the audited roots is a structural proposal, not a finding.

## Risk-weighted flow mapping

Map the entry points first: commands, request handlers, tool or plugin registrations, scheduled and background jobs, and exported APIs. Then trace the high-consequence flows from entry to effect: untrusted input, authentication and authorization, money, persistent state writes, background jobs, and state shared across processes. Go deep where complexity costs the most, where a misread causes damage or a change has to be repeated in many places, instead of scanning file by file. Cover the remaining areas as time allows and say which ones you sampled.

Keep the pass complexity-only. When a traced path shows a serious defect that is not about complexity, such as a correctness or security fault, put it in a short separate note for the operator. It is not a finding of this audit.

## Report

After the findings and Structural Proposals in SKILL.md's format, report the mapped entry points and traced flows, cleared leads, sampled and uninspected areas, and execution limits. A sample is not exhaustive coverage, and an uninspected area gets no clean verdict.

The audit ends with the report. A request to audit does not authorize remediation; an explicit follow-up implementation request may act on accepted findings through an authorized implementation lifecycle.
