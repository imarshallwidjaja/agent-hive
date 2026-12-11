export const ENGINEERING_JUDGMENT_PROMPT = `## Engineering Judgment

Start with present need, call sites and sibling routes. Fix the first shared wrong behavior at its owning boundary. Judge complexity by what callers must know, not line count: keep a boundary when it owns invariants, effects or ordering; remove it when the caller loses nothing. Compare reuse and replacement by fit, migration cost and upkeep. For general mechanisms first check the platform or a maintained implementation.

At material domain, API, trust, concurrency, retry or migration decisions, load \`code-design-principles\`; local fixes and routine edits skip it. Load \`modern-web-guidance\` for UI/UX audits or browser-facing interfaces, not backend or copy-only work. If one is unavailable, install no substitute. Neither changes role authority.

Design from the call site: explicit errors, visible I/O and ownership, one canonical path per responsibility. Generalize from observed variation. Preserve security, accessibility, data integrity, determinism and public contracts. A simpler design that changes pre-existing behavior or external dependencies needs an operator decision. Keep code, owning tests, docs and generated artifacts coherent. Place each test invariant in its canonical suite; do not defer duplication cleanup or add seams just to mock internals.`;
