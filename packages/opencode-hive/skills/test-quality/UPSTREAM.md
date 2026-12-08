# Selective pstack material

The common lens migrated from `test-driven-development/references/test-quality.md`. It adapts Lauren Tan's `principle-test-behavior-not-implementation` from pstack 0.15.25, `cursor/plugins` revision `09d06eb4b97a1020ab31e84030e38baf1099c7dc`, and `tdd` from pstack 0.15.5, `cursor/plugins` revision `fae2c6ed95821bd85f614a73e4842e13229fa5e5`. Sources: https://github.com/cursor/plugins/tree/09d06eb4b97a1020ab31e84030e38baf1099c7dc/pstack/skills and https://github.com/cursor/plugins/tree/fae2c6ed95821bd85f614a73e4842e13229fa5e5/pstack/skills . `LICENSE.pstack` covers those passages; the license text is identical at both revisions.

Revision history: the 0.15.5 import asked whether a test would still pass if every imported function returned undefined. The 0.15.25 principle replaced that heuristic with two counterfactuals: a plausible break of the observable contract should fail the test, and a behavior-preserving private refactor should pass it. Observable return values, errors, readable state, external effects, boundary mock payloads, and credible absence checks remain valid.

Deliberate adaptations: require an independent oracle and exercised product path, distinguish pure setup assertions from product-mutated state readbacks, preserve metamorphic oracles and distinct layer-specific faults, and recognize delivered prompt/configuration/package/type contracts without claiming model compliance. The suite-audit branch adds evidence-backed recommendations and honest coverage limits. Audits are report-only; explicit remediation follows existing role authority and implementation checks. The executed break is a further deliberate adaptation: implementation work that adds or changes a behavior test runs the behavior-break counterfactual once instead of only reasoning about it, with an observed red run accepted in its place. No mutation framework, benchmark campaign, TDD selection, automatic deletion, or universal implementer load is added.

# caldoai prune-tests

The prune mode and `references/prune.md` adapt caldoai's `prune-tests` skill at `caldoai/skills` revision `bd73b2ea5eb854ab8f0553fb41f77c8786f28f82`. Source: https://github.com/caldoai/skills/blob/bd73b2ea5eb854ab8f0553fb41f77c8786f28f82/skills/prune-tests/SKILL.md . `LICENSE.caldoai` is the MIT notice from that revision.

Adapted: the imperative action shape, the classification by what a weak test depends on (the implementation, nothing, the past, another test), deleting or rewriting against behavior, removing code that existed only for deleted tests, a done list, and a worked diff.

Deliberate departures: an audit or a "which tests should we remove?" question never deletes tests; prune acts only on an explicit request within a settled scope. The past becomes an obsolete requirement: the contract decides whether an absence check stays, not whether the code once existed or a generator could restore it. Duplicates at different layers that catch distinct faults are kept, and a fold names a same-layer owner. "Nothing" excludes tests that exercise a repository-owned boundary. Removal of test-only production code is narrowed to support code whose consumers and public contracts were checked, and keeps seams, published exports, and indirectly called protocol methods. A probe step introduces one fault before a doubtful deletion.

# sorrycc prune-tests

Parts of the suite-audit and prune methods adapt sorrycc's `prune-tests` skill at `sorrycc/skills` revision `de5ab15197014935539a1a4229f5add2625315eb`. Source: https://github.com/sorrycc/skills/blob/de5ab15197014935539a1a4229f5add2625315eb/skills/prune-tests/SKILL.md . `LICENSE.sorrycc` is the MIT notice from that revision.

Adapted: a test detects a fault only when its own assertion fails, not on a crash, setup error, or timeout; surviving mutants are leads for coverage gaps; a kept case that may depend on setup a removed case performed runs alone.

Deliberate departures: mutation results never establish duplicate coverage, and set cover never decides deletion. Runtime never decides keep or fold or a fold's retained owner, and there is no runtime target. Rewrite stays an action. No mutation tooling is required or shipped.

# Paleo sharp-testing

Four sentences in `SKILL.md` adapt ideas from Paleo's `sharp-testing` 0.4.1 in `paleo/paleo-skills` at commit `e1241e31a4c701e218c0047a93a8a5b4ce67cb8c`. Source: https://github.com/paleo/paleo-skills/blob/e1241e31a4c701e218c0047a93a8a5b4ce67cb8c/skills/sharp-testing/SKILL.md . `LICENSE.paleo` is the CC0 1.0 Universal text from that commit; CC0 needs no notice, and it ships for the same reason as the other license files here.

Adapted: a snapshot or golden file captured from the implementation is implementation-derived until checked against the requirement; a rejection case violates the intended guard with otherwise-valid input; coverage numbers and new branches alone do not justify a test; an export, flag, or hook used only by a test deserves scrutiny. Deliberate departures: characterization tests may still record unspecified behavior, and delivered-text pins stay legitimate, where upstream forbids asserting authored copy; a test-only export, flag, or hook is a lead to inspect, not the design smell upstream calls it, and dependency-injection seams and deterministic failure-mode hooks stay.
