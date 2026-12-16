import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILT_IN_AGENT_NAMES,
  ConfigService,
  CUSTOM_AGENT_BASES,
  CUSTOM_AGENT_RESERVED_NAMES,
  DEFAULT_HIVE_CONFIG,
  getNativeSessionsPath,
  getNextIndexedFeatureDirectoryName,
  RepositoryManifestService,
  WorktreeService,
} from 'hive-core';
import { HIVE_TOOL_NAMES } from '../utils/plugin-manifest.js';
import { parseNativeSkillMarkdown, resolvePackagedSkillsDir } from './native-materializer.js';
import { CODEMODE_READ_TOOLS, createHostProfile, renderRequestGuidance } from '../runtime/host-profile.js';
import { renderHiveSystemPrompt } from '../hooks/system-hook.js';

type PackagedSkill = {
  name: string;
  description: string;
  template: string;
};

function readPackagedSkills(): PackagedSkill[] {
  const skillsDir = resolvePackagedSkillsDir();
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(skillsDir, entry.name, 'SKILL.md'))
    .filter((filePath) => existsSync(filePath))
    .map((filePath) => {
      const parsed = parseNativeSkillMarkdown(filePath, readFileSync(filePath, 'utf8'));
      if (!parsed) {
        throw new Error(`Invalid packaged skill source: ${filePath}`);
      }
      return {
        name: parsed.name,
        description: parsed.description,
        template: parsed.content.trim(),
      };
    });
}

const BUILTIN_SKILLS = readPackagedSkills();

function readRepoFile(relativePath: string): string {
  return readFileSync(path.resolve(import.meta.dir, '../../../../', relativePath), 'utf8');
}

function readSkillReference(skill: string, file: string): string {
  return readFileSync(path.join(resolvePackagedSkillsDir(), skill, 'references', file), 'utf8');
}

function readSkillTemplate(skill: string): string {
  return BUILTIN_SKILLS.find((entry) => entry.name === skill)!.template;
}

function expectInSessionDesignDocumentationPolicy(content: string) {
  expect(content).not.toContain('docs/plans/YYYY-MM-DD-<topic>-design.md');
  expect(content).not.toContain('Commit the design document to git');
  expect(content).toContain('in-session');
  expect(content).toMatch(/explicitly.*tracked artifact|tracked artifact.*explicitly/i);
}

describe('skill content', () => {
  it('packages the design, explanation, and writing families with self-contained references and provenance', () => {
    const root = resolvePackagedSkillsDir();
    const names = ['code-design-principles', 'how', 'why', 'unslop', 'stop-design-slop', 'writing-for-humans', 'stop-slop', 'humanizer', 'modern-web-guidance', 'black-box-testing', 'sharpening'];
    for (const name of names) {
      const skill = BUILTIN_SKILLS.find((entry) => entry.name === name);
      expect(skill, name).toBeDefined();
      expect(skill!.description, name).toMatch(/^Use when /);
      const directory = path.join(root, name);
      expect(existsSync(path.join(directory, 'UPSTREAM.md')), name).toBe(true);
      for (const relative of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
        if (!relative.endsWith('.md')) continue;
        const file = path.join(directory, relative);
        const content = readFileSync(file, 'utf8');
        for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
          const target = match[1];
          if (/^https?:|^#/.test(target)) continue;
          const resolved = path.resolve(path.dirname(file), target.split('#')[0]);
          expect(path.relative(directory, resolved).startsWith('..'), `${name}/${relative}: ${target}`).toBe(false);
          expect(existsSync(resolved), `${name}/${relative}: ${target}`).toBe(true);
        }
      }
    }
  });

  it('gives writing routing and its overlays distinct ownership without compulsory cleanup', () => {
    const get = (name: string) => BUILTIN_SKILLS.find((entry) => entry.name === name)!.template;
    expect(get('unslop')).toContain('Load only matching rows');
    expect(get('unslop')).toContain('Parent-loaded skills do not imply child loading');
    expect(get('unslop')).toContain('does not authorize delegation');
    expect(get('writing-for-humans')).toContain('A rewrite adds nothing');
    expect(get('writing-for-humans')).toContain('A clear reader-facing defect, such as an unclear relation or empty hype, merits repair on its own');
    expect(get('writing-for-humans')).toContain('when calibrating a rewrite, explaining a system, or drafting technical or product prose where actors, terminology, conditions, comparisons, or evidence need clarification');
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'writing-for-humans')!.description).toContain('authoring emails, announcements, posts, release notes, or product copy');
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'writing-for-humans')!.description).toContain('Routine code-task replies and internal worker or reviewer reports do not trigger it');
    expect(get('writing-for-humans')).toContain('This is not an absolute ban');
    expect(get('writing-for-humans')).toContain('without claiming exhaustive scope');
    expect(get('writing-for-humans')).toContain('safety prohibitions at each applicable step');
    expect(get('writing-for-humans')).toContain('every remaining exclusion meeting the boundaries test');
    expect(get('writing-for-humans')).toContain('Where must the reader reread or guess');
    expect(get('writing-for-humans')).toContain('what a quantity or delta measures and its baseline or conditions');
    expect(get('writing-for-humans')).toContain('keep the reader\'s domain terms and concise known referents');
    expect(get('writing-for-humans')).toContain('do not invent an actor, condition, metric, baseline');
    expect(get('writing-for-humans')).toContain('concrete consequence for this reader');
    expect(get('writing-for-humans')).toContain('never invent its converse');
    expect(get('writing-for-humans')).toContain('prior presence or implied-but-not-explicit alone is insufficient');
    expect(get('unslop')).toContain('check requested sections against the reader outcome before dispatch');
    expect(get('unslop')).toContain("reviewer checks the prose against the reader outcome alongside factual fidelity within the role's finding bar");
    for (const name of ['writing-for-humans', 'humanizer']) expect(get(name)).toContain('required wording, examples, exceptions, and normative force');
    expect(get('stop-slop')).toContain('never add, merge, or remove list items for cadence');
    expect(get('stop-slop')).toContain('boundaries test in `writing-for-humans`');
    expect(get('stop-slop')).not.toContain('denials are live constraints');
    expect(get('unslop')).toContain("operator's stated reader outcome");
    expect(get('humanizer')).toContain('Do not invent personality');
    expect(get('humanizer')).toContain('sample outranks these defaults');
    expect(get('humanizer')).toContain('returns the numbered questions');
    expect(get('humanizer')).toContain('a proposal must not become a promise');
    expect(get('humanizer')).toContain('never goes inside a file');
    expect(get('humanizer')).toContain('Write it fresh when the draft is AI-composed');
    expect(get('humanizer')).toContain('explicit light-edit or faithful-copy contract');
    expect(get('stop-slop')).toContain('at most one crafted, quotable line per piece');
    expect(get('stop-slop')).toContain('Uniformly short and choppy');
    expect(get('writing-for-humans')).toContain('Never reroute a removed dash into a semicolon');
    expect(get('unslop')).toContain("composing from a writer's notes");
    for (const name of ['stop-slop', 'humanizer']) expect(get(name)).toContain('Load with `writing-for-humans`');
  });

  it('gives unslop a positive baseline and a route that names its skills without widening a role', () => {
    const get = (name: string) => BUILTIN_SKILLS.find((entry) => entry.name === name)!.template;
    const unslop = get('unslop');
    for (const phrase of [
      '**Concrete nouns, literal words.**', '**One reading.**', '**Enough words.**', '**Meaning and authority.**', 'guess what a number means',
      '**Claim in the subject and verb.**', '**End the sentence on the fact.**', '**Headings that withhold nothing.**',
      'Guards, required limits, unrun checks, and unknowns stay, each as its own sentence',
      'State a limit as what was done and what was not',
      'Make the topic the subject and its action the verb; name a source-given actor when it matters',
      'A non-human subject does only what it literally can; state the finding', 'with literal verbs and adjectives',
      'Keep a contrast the reader asked for or a correction to a value they have seen',
      'Use a noun phrase the reader would search for, or the finding in full', "Question headings are the reader's own questions",
      'Headings a role or template requires stay', 'check sentence endings and headings',
      'binding guards at their original force', 'regardless of length',
      'Routing is a load obligation', 'the baseline suffices when none applies', 'a clear defect or a contextual cluster',
      "It changes no role's authority, finding bar, verdict, or required output format",
      'A read-only reviewer names the defect and the direction of the repair',
      "instruction whose conditions apply to that artifact", 'requester\'s identity alone does not select an overlay',
      'do not turn an inferred register into an operator requirement',
    ]) expect(unslop, phrase).toContain(phrase);
    expect(unslop).not.toContain('A short reply stays short and needs nothing further loaded');
    expect(unslop).not.toContain('Substantial docs');
    expect(unslop).toContain('supplied prose is requested for an audit or check');
    expect(unslop).toContain('authoring emails, announcements, posts, release notes, or product copy');
    for (const name of ['writing-for-humans', 'stop-slop', 'humanizer', 'writing-for-agents', 'pr-writing', 'stop-design-slop']) {
      expect(unslop, name).toContain(`\`${name}\``);
      expect(BUILTIN_SKILLS.some((entry) => entry.name === name), name).toBe(true);
    }
  });

  it('preserves reader context, conditions, procedure guards, and passage-specific rhythm', () => {
    const unslop = readSkillTemplate('unslop');
    const writing = readSkillTemplate('writing-for-humans');
    const stop = readSkillTemplate('stop-slop');
    const humanizer = readSkillTemplate('humanizer');
    expect(unslop).toContain('In text read outside the conversation');
    expect(unslop).toContain('A reader who used the term, such as a parent in a brief they wrote, needs no explanation');
    expect(unslop).toContain('Keeping every condition does not require one sentence');
    expect(writing).toContain('Open a document and each section with its answer, decision, finding, or instruction');
    expect(writing).toContain('An explanation or argument can build to its conclusion');
    expect(writing).toContain('A writer\'s own notes keep their order');
    expect(writing).toContain('Length is a cue, never a limit or target');
    expect(writing).toContain('adds no relation the source lacks');
    expect(writing).toContain('Put the condition before the instruction');
    expect(writing).toContain('Put a warning before the step it guards');
    expect(humanizer).toContain('In a guard you write, spell out "do not" and "cannot"');
    expect(humanizer).toContain("Keep quoted or imported guards' wording");
    expect(stop).toContain('Steps, reference entries, and reported facts can keep short uniform sentences');
    expect(stop).not.toContain('around 25 to 40 words');
    const script = readFileSync(path.join(resolvePackagedSkillsDir(), 'humanizer', 'check.py'), 'utf8');
    expect(script).not.toContain('merge short ones');
  });

  it('keeps humanizer focused on a draft audit apart from the full rewrite and limits the shorter option', () => {
    const humanizer = readSkillTemplate('humanizer');
    expect(humanizer).toContain('Apply the deletion test in rewrite step 5');
    expect(humanizer).toContain('keep a definition or connection the intended reader needs');
    expect(humanizer).toContain('without extra reconstruction, even if it is inferable');
    expect(humanizer).toContain('cutting irrelevant, inflated, or unsupported material');
    const description = BUILTIN_SKILLS.find((entry) => entry.name === 'humanizer')!.description;
    expect(description).toContain('your own draft shows a clear defect or contextual cluster');
    expect(humanizer).toContain('**Draft audit.**');
    expect(humanizer).toContain('There is no interview, no fresh rewrite, no shorter option, and no change notes unless asked');
    expect(humanizer).toContain('A full rewrite (the rewrite, interview, and notes modes below) also loads `stop-slop`');
    expect(humanizer).toContain('A draft audit loads it only when staging or cadence tells appear');
    expect(humanizer).toContain('checks 3 and 4 when `stop-slop` applies');
    expect(humanizer).toContain('A requested rewrite uses rewrite mode regardless of length');
    expect(humanizer).not.toContain('The facts are already right');
    expect(humanizer).not.toContain('a short draft you are asked to check');
    expect(readSkillReference('humanizer', 'patterns.md')).toContain('`writing-for-humans` owns calibration');
    expect(readSkillReference('humanizer', 'patterns.md')).toContain('A non-human subject gets only a verb it can literally perform, and the sentence states the finding');
    expect(humanizer).toContain('Complete all applicable in-text tightening and checks before deciding whether to offer a shorter option');
    expect(humanizer).toContain('Ordinary technical answers, reports, docs, plans, and status updates get no shorter option unless the writer asks for one');
    expect(readSkillTemplate('stop-slop')).toContain('A full `humanizer` rewrite loads this skill');
  });

  it('ports one visual foundation with scoped references, an accessibility check, and no scoring gate', () => {
    const directory = path.join(resolvePackagedSkillsDir(), 'stop-design-slop');
    const skill = readSkillTemplate('stop-design-slop');
    for (const phrase of [
      '**Operate:**', '**Read:**', '**Persuade:**', '**The brief wins.**', '**Density follows the task.**',
      'Distinctiveness never trades them away', 'show nothing rather than a plausible number, chart, customer logo, or activity feed',
      'Without code execution, report the contrast as unchecked', 'This skill does not change what a role may do',
      'not pass or fail gates',
    ]) expect(skill, phrase).toContain(phrase);
    for (const reference of ['composition', 'diagnostics', 'refinement', 'source-index']) {
      expect(existsSync(path.join(directory, 'references', `${reference}.md`)), reference).toBe(true);
      expect(skill, reference).toContain(`(references/${reference}.md)`);
    }
    const refinement = readSkillReference('stop-design-slop', 'refinement.md');
    expect(refinement).toContain('**Refinement preserves.**');
    expect(refinement).toContain('**Redesign replaces.**');
    expect(refinement).toContain('Ask before replacing factual copy or adding a claim');
    expect(refinement).toContain('Diagnose and recommend');
    const diagnostics = readSkillReference('stop-design-slop', 'diagnostics.md');
    expect(diagnostics).toContain('none is a gate, and no total score is kept');
    expect(diagnostics).toContain('Distinctiveness never outweighs a usability or accessibility defect');
    for (const text of [skill, diagnostics, refinement, readSkillReference('stop-design-slop', 'composition.md')]) {
      expect(text).not.toMatch(/18\/24|release gate|score each|answer all of these/i);
    }
    expect(BUILTIN_SKILLS.some((entry) => /visual-humanizer/.test(entry.name))).toBe(false);
    for (const unshipped of ['assets', 'examples', 'scripts/audit_ui.py', 'references/research-basis.md']) {
      expect(existsSync(path.join(directory, unshipped)), unshipped).toBe(false);
    }
    const provenance = readFileSync(path.join(directory, 'UPSTREAM.md'), 'utf8');
    expect(provenance).toContain('no license is claimed for the whole local copy');
    expect(provenance).not.toContain('no Apache notice is bundled');
    expect(provenance).toContain('adapted from the operator-maintained `impeccable` skill');
    expect(provenance).toContain('No script, command table, setup procedure, document system, absolute ban, or aesthetic default was taken from it');
    expect(readFileSync(path.join(directory, 'LICENSE.antislop'), 'utf8')).toContain('Copyright (c) 2026 Miqdad Badjuber');
    // The ported mode text includes an upstream sentence verbatim, so the Apache 2.0 license and copyright travel with it.
    expect(skill).toContain('Brand lives in precise details.');
    const apache = readFileSync(path.join(directory, 'LICENSE.impeccable'), 'utf8');
    expect(apache).toContain('Apache License\n                           Version 2.0, January 2004');
    expect(apache).toContain('Copyright 2025 Paul Bakaus');
    for (const text of [skill, refinement]) expect(text).toContain('`impeccable` (Apache 2.0)');
    expect(readSkillReference('stop-design-slop', 'source-index.md')).not.toContain('without copying its text');
    expect(provenance).toContain('Damir Sokolovsky');
    expect(provenance).toContain('4652254daff586ff4739849395a127b56f7f8cc7');
    expect(readFileSync(path.join(directory, 'LICENSE.heydamir'), 'utf8')).toContain('Creative Commons Attribution 4.0 International Public License');
    for (const specialist of ['imagegen-frontend-web', 'ui-mockups', 'aero-design', 'animate']) {
      expect(skill, specialist).toContain(`\`${specialist}\``);
    }
  });

  it('computes contrast with the packaged stop-design-slop script', () => {
    const script = path.join(resolvePackagedSkillsDir(), 'stop-design-slop', 'scripts', 'contrast_check.py');
    const run = (...args: string[]) => spawnSync('python3', [script, ...args], { encoding: 'utf8' });
    const selftest = run('--selftest');
    expect(selftest.error).toBeUndefined();
    expect(selftest.status, selftest.stderr).toBe(0);
    const failing = run('#FFFFFF', '#777777');
    expect(failing.stdout).toContain('ratio: 4.48:1');
    expect(failing.stdout).toContain('normal text (4.5:1): FAIL');
    expect(failing.status).toBe(1);
    expect(run('000', 'fff').status).toBe(0);
    expect(run('zzz', 'fff').status).toBe(2);
  });

  it('ships no writing-policy skill and no active packaged pointer to it', () => {
    const root = resolvePackagedSkillsDir();
    expect(existsSync(path.join(root, 'writing-policy'))).toBe(false);
    expect(BUILTIN_SKILLS.some((entry) => entry.name === 'writing-policy')).toBe(false);
    for (const relative of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!relative.endsWith('.md') || /(^|\/)(UPSTREAM|LICENSE[^/]*)\.md$/.test(relative)) continue;
      expect(readFileSync(path.join(root, relative), 'utf8'), relative).not.toContain('writing-policy');
    }
  });

  it('sweeps prose mechanically with the packaged humanizer check script', () => {
    const script = path.join(resolvePackagedSkillsDir(), 'humanizer', 'check.py');
    const sweep = (text: string) => {
      const result = spawnSync('python3', [script, '-'], { input: text, encoding: 'utf8' });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };

    const punctuation = sweep('The release \u2014 finally \u2014 shipped; users noticed.');
    expect(punctuation).toContain('em/en dashes: 2');
    expect(punctuation).toContain('semicolons: 1');
    const uniform = sweep('Check the host. Check the flag. Start the job. Record the result.');
    expect(uniform).toContain('100% within 5 words of the median (uniform length)');

    const vocabulary = sweep('We delve into a vibrant tapestry that will seamlessly empower your team.');
    expect(vocabulary).toContain('AI words');
    expect(vocabulary).toContain('delve');
    expect(vocabulary).toContain('marketing words');

    const plain = 'We cut no-shows from 18% to 7% in six months by switching to two-way texts. '
      + 'Patients reschedule by replying, which saved the front desk about 11 hours a week. '
      + 'Sopot only got to 12%, and nobody knows why yet.';
    expect(sweep(plain)).toBe(`words: ${plain.split(/\s+/).length}`);

    const code = sweep('Run the retry loop.\n\n```ts\nconst a = 1; const b = 2;\n```\n\nThen call `reset(); flush();` once.');
    expect(code).not.toContain('semicolons');

    const longerCloser = sweep('```js\nconst a = 1;\n````\nAfter the fence; prose counts.');
    expect(longerCloser).toContain('semicolons: 1');

    const tilde = sweep('~~~\nx; y;\n```\nz;\n~~~~\nAfter the fence; prose counts.');
    expect(tilde).toContain('semicolons: 1');

    const unterminated = sweep('Before the fence; prose counts.\n```\na; b; c;');
    expect(unterminated).toContain('semicolons: 1');

    const doubleBacktick = sweep('Call ``a ` b;`` first; then flush.');
    expect(doubleBacktick).toContain('semicolons: 1');

    // A stripped inline code span leaves a space, so a following colon cannot form a pause-and-point match.
    expect(sweep('`foo`: ship now.')).toBe('words: 3');

    // Each local detector has one true case and one false alarm it must skip
    // or that check.py documents as a known false alarm.
    const sample = sweep('## What this establishes\n\n'
      + 'These are inspected worker results, not independent execution. The check is load-bearing.\n\n'
      + '- Scope: bounded sample evidence, not a whole-home audit.\n'
      + '- The plan uses polling rather than webhooks.\n\n'
      + 'Short answer: yes. It is not a cache. It is a log.');
    expect(sample).toContain('trailing exclusions: 2 ["not independent execution", "not a whole-home audit"]');
    expect(sample).toContain('rather-than tails: 1 ["rather than webhooks"]');
    expect(sample).toContain('two-sentence negation: 1');
    expect(sample).toContain('question-word headings: 1 ["What this establishes"]');
    expect(sample).toContain('figures: 1 [load-bearing]');
    expect(sample).toContain('label openers: 1 ["Short answer: yes."]');

    // Documented false alarms: a numeric correction and a template "## Why" match by form.
    expect(sweep('The p99 latency is 18 ms, not 20 ms.')).toContain('trailing exclusions: 1');
    expect(sweep('## Why\n\nThis PR fixes the build.')).toContain('question-word headings: 1 ["Why"]');
    const fencedTail = sweep('Ship it.\n\n```\nkeep a, not b.\n```\n\nDone here today.');
    expect(fencedTail).not.toContain('trailing exclusions');
    const parenthetical = sweep('Keep the field (not the alias, which is deprecated).');
    expect(parenthetical).not.toContain('trailing exclusions');
    expect(sweep('- Scope is bounded, not\n- Another task is pending.')).not.toContain('trailing exclusions');
    expect(sweep('Rather than poll, we subscribe to events.')).not.toContain('rather-than tails');
    expect(sweep('- The plan uses polling rather than\n- Another task is pending.')).not.toContain('rather-than tails');
    expect(sweep("It's not a cache. It's a log.")).not.toContain('two-sentence negation');
    expect(sweep('## Results\n\nAll checks ran.')).not.toContain('question-word headings');
    expect(sweep('Add a test seam around the clock.')).not.toContain('figures');

    const crowns = sweep('The real issue is the retry budget, and it is worth noting here.');
    expect(crowns).toContain('significance crowns: 2 ["The real issue", "worth noting"]');
    expect(sweep('The actual files are listed below.')).not.toContain('significance crowns');

    expect(sweep('One caveat:\nthe cache expires after an hour.')).toContain('label openers: 1 ["One caveat:"]');
    const reportLabels = sweep('Bottom Line:\nThe change is safe to merge.\n\nCoverage:\nUnit tests cover both branches.');
    expect(reportLabels).not.toContain('label openers');

    expect(sweep('The fix is genuinely simple and truly small.')).toContain('intensifiers: 2 [genuinely, truly]');
    expect(sweep('The truthful answer came deep in the log.')).not.toContain('intensifiers');
  });

  it('separates design depth, present behavior, and historical rationale from execution authority', () => {
    const design = BUILTIN_SKILLS.find((entry) => entry.name === 'code-design-principles')!;
    const how = BUILTIN_SKILLS.find((entry) => entry.name === 'how')!;
    const why = BUILTIN_SKILLS.find((entry) => entry.name === 'why')!;
    expect(design.description).toContain('Not for mechanical edits');
    expect(design.template).toContain('existing scope, authority, and output contract');
    expect(how.template).toContain('primary owns the explanation');
    expect(how.template).toContain('"Where should this live?"');
    // /walkthrough defers depth, pacing, history and the no-quiz rule to this skill instead of restating them.
    expect(how.template).toContain('Historical motivation belongs to `why` when explicitly requested or assigned');
    expect(how.template).toContain('rather than quizzing the user');
    expect(how.template).toContain('Give the smallest complete account that answers the request, then add depth when asked');
    expect(how.template).toContain('A request for a thorough one-shot explanation still deserves the complete answer');
    expect(why.description).toContain('explicitly asks for historical design rationale');
    expect(why.template).toContain('not operator constraints');
    expect(why.template).toContain('unavailable source is not a negative search result');
    expect(why.template).toContain('does not authorize code changes or external writes');
    const lifecycle = readFileSync(path.join(resolvePackagedSkillsDir(), 'code-design-principles/references/lifecycle-and-migration.md'), 'utf8');
    expect(lifecycle).toContain('No external users depend on backward compatibility');
    expect(lifecycle).toContain('does not authorize deleting a lock');
  });

  it('carries partial-context design leads, test counterfactuals and measured-number reasoning as conditional guidance', () => {
    const root = resolvePackagedSkillsDir();
    const modeling = readFileSync(path.join(root, 'code-design-principles/references/domain-modeling.md'), 'utf8');
    const design = BUILTIN_SKILLS.find((entry) => entry.name === 'code-design-principles')!.template;
    expect(design).toContain('checking that a locally plausible edit cannot break a distant invariant');
    for (const lead of ['Duplicate routes', 'Importable internals', 'Split ownership', 'Hand-synced lists']) expect(modeling).toContain(`**${lead}.**`);
    for (const preserved of ['These are leads, not findings', 'intentional API variants', 'public and persisted compatibility', 'one-caller boundaries that own real knowledge', 'repeated trust or mutation checks', 'not a duplicate route']) {
      expect(modeling).toContain(preserved);
    }
    expect(modeling).toContain('Limit test seams to natural boundaries');
    expect(modeling).toContain('scoped hooks needed to prove a real failure mode deterministically');
    expect(modeling).toContain('added purely to mock internals');
    expect(modeling).toContain('every affected caller is inside the authorized scope, reshape the helper and callers together');
    expect(modeling).toContain('remove any dead bindings, redundant checks, or intermediate variables left at the call sites');

    const quality = BUILTIN_SKILLS.find((entry) => entry.name === 'test-quality')!.template;
    expect(quality).toContain('Judge a changed behavior test against two counterfactual edits');
    expect(quality).toContain('**Break the behavior.**');
    expect(quality).toContain('**Change the internals.**');
    expect(quality).toContain('Keep a test that catches the first edit and survives the second');
    expect(quality).toContain('The payload a mocked external service receives is behavior');
    expect(quality).toContain('a call to a private helper is not');
    expect(quality).toContain('Prompt, configuration, and packaging pins can be legitimate');
    expect(quality).not.toContain('returned `undefined`');
    expect(quality).toContain('Loading it does not select TDD');
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'test-quality')!.description).toContain('Adding a straightforward regression test alone does not trigger it');
    const breakStepThree = '3. Reverse only the break edit by hand, never with a checkout, restore, reset, or stash over a file that holds uncommitted work. Rebuild whatever you rebuilt for the break, including tracked build output, confirm the diff holds no trace of the break, and rerun the test green before committing';
    for (const executedBreak of [
      'When your implementation work adds or changes a behavior test, make this edit for real, in this order (a reviewer only reasons about it and runs nothing)',
      'rebuild any compiled output the test reads',
      'Record the edit and the failing assertion',
      breakStepThree,
      "only when the test's own assertion fails for the promised reason",
      'an unconditional throw (unless throwing is the contract), a deleted symbol, or an edited expectation does not count',
      'One break may cover several tests',
      'remove it only after naming the retained owner that covers its behavior',
      'A break that cannot run is a gap to report, not a reason to delete the test',
      'the added or changed assertion was seen failing for the missing or incorrect behavior before the production change was made, including an assertion added to an existing test and a bug-fix regression test',
      'A test written or changed alongside or after the production change needs the executed break',
      'prompt, configuration, and packaging wording pins, and suites too slow for a local iteration loop keep the reasoning check',
      'When an added or changed behavior test gets no executed break, state in one line which case applies and why: the observed red run and its failing assertion',
      'why no focused run of that test was feasible',
      'report a break record that is missing without a fitting exemption, or a break or red run that misses the behavior the requirement names; a stated exemption that fits is not a finding, and a stated obstruction is a verification gap to note, not a defect in the test',
      'The reviewer reads the record and runs nothing',
      'No role needs mutation tooling',
    ]) expect(quality, executedBreak).toContain(executedBreak);
    const breakSteps = ['1. Change the value, branch, or effect the requirement names', '2. Run the test. Record the edit', breakStepThree].map((step) => quality.indexOf(step));
    expect(breakSteps[0]).toBeGreaterThan(-1);
    expect(breakSteps[0]).toBeLessThan(breakSteps[1]);
    expect(breakSteps[1]).toBeLessThan(breakSteps[2]);
    for (const contract of ['public observable result, exercised subject and path, independent oracle', 'valid metamorphic relation', 'Reading a fixture after the product mutates it can prove observable state', "asserting only the fixture's setup data cannot", 'credible observability', 'distinct faults', 'not LLM compliance or model behavior', 'Audit is report-only', 'is the implementation request; no separate follow-up request is needed', 'Establish the baseline, preserve unique coverage, and run affected checks']) {
      expect(quality, contract).toContain(contract);
    }
    // Mode authority stays in SKILL.md; the prune reference adds method only.
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'test-quality')!.description).toContain('explicitly asked to audit a suite or prune duplicate tests');
    for (const authority of ['Suite audit covers `/test-audit`, explicit audit requests, and questions such as "which tests should we remove?"', 'report within the assigned scope and never enter prune mode', 'to prune, rewrite, or remove weak or redundant tests is the implementation request', 'A request to review, audit, investigate, or fix failing tests is not one', 'when no scope is settled, ask instead of defaulting to the whole repository', 'a role that plans before implementing keeps that rule', 'names `test-quality` as a required skill for the worker', 'Pre-existing failures stay findings', 'remove support code only inside the settled scope after checking its consumers and public contracts', 'keep the test or code and report the question that would settle it', 'grants no write access to a reviewer or planner', '](references/prune.md)']) {
      expect(quality, authority).toContain(authority);
    }
    for (const lead of ['the contract and the observed product path decide', 'misses the behavior break or fails the behavior-preserving refactor', 'Ask what would be wrong if they came back', 'An absence check that observes a continuing requirement stays', "an invariant the repository's instructions require to stay pinned", 'neither establishes nor rules out the requirement', 'redundant only when it exercises no repository-owned behavior, integration, configuration, or runtime boundary', 'a retained owner at the same layer', 'stays until a contract test replaces it']) {
      expect(quality, lead).toContain(lead);
    }
    // Captured output, rejection guards, coverage-driven tests, test-only hooks, and a declared black-box contract.
    for (const addition of [
      'A snapshot or golden file captured from the implementation is implementation-derived until its expected values are checked against the requirement',
      'a characterization test may still record unspecified behavior',
      'violate the intended guard with otherwise-valid input and assert the error code, type, or exit status the contract specifies',
      'Coverage numbers and new branches alone do not justify a test',
      'An export, flag, or hook used only by a test is a lead to inspect, not proof',
      'keep dependency-injection seams and deterministic failure-mode hooks',
      'When repository instructions declare a black-box test contract, follow it for test placement and the expected-file record',
      'which the same-layer fold rule here does not cover',
    ]) expect(quality, addition).toContain(addition);
    expect(readSkillReference('test-quality', 'suite-audit.md')).toContain('`black-box-testing` owns the audit of that contract');
    expect(readSkillReference('test-quality', 'prune.md')).toContain('is not a same-layer fold; it belongs to a black-box migration under `black-box-testing`');
    expect(readFileSync(path.join(root, 'test-quality/UPSTREAM.md'), 'utf8')).toContain('e1241e31a4c701e218c0047a93a8a5b4ce67cb8c');
    expect(existsSync(path.join(root, 'test-quality/LICENSE.paleo'))).toBe(true);
    const prune = readSkillReference('test-quality', 'prune.md');
    for (const method of ['before deleting it', 'also read the governing instructions, provenance notes, and the history of the removal', 'one fault per run, never batched', 'isolated clean placement', 'rebuild it after introducing the fault', 'Restore the exact original bytes immediately after each probe, before the next probe or any edit', 'does not prove two tests equivalent', 'when its file is inside the writable scope and only after checking its remaining consumers and public contracts', 'published or workspace-internal', 'protocol methods called indirectly', 'Keep dependency-injection seams, such as an injected clock or client, whether or not a retained test uses them', 'removed, folded, rewritten, or uncertain test', 'count of kept tests', 'No probe edit remains']) {
      expect(prune, method).toContain(method);
    }
    expect(prune.indexOf('**Probe')).toBeGreaterThan(-1);
    expect(prune.indexOf('**Probe')).toBeLessThan(prune.indexOf('**Act.**'));
    const audit = readSkillReference('test-quality', 'suite-audit.md');
    for (const contract of ['when none is named, use the current repository', 'owning layer (unit, integration, or end-to-end)', 'Test and source anchors', 'plausible undetected fault', "duplicate's retained canonical owner", 'Unique coverage that must survive', '**keep**, **rewrite**, **fold**, or **remove**', 'Do not describe a sample as exhaustive', 'Test count and coverage percentage alone are not quality verdicts', 'does not authorize remediation']) {
      expect(audit, contract).toContain(contract);
    }
    expect(existsSync(path.join(root, 'test-driven-development/references/test-quality.md'))).toBe(false);
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'test-driven-development')!.template).toContain('Load `test-quality`');
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'test-driven-development')!.template).toContain('Loading this skill means that selection has been made');

    const verification = BUILTIN_SKILLS.find((entry) => entry.name === 'verification')!.template;
    const measured = verification.slice(verification.indexOf('### Measured numbers and eval results'), verification.indexOf('## Adversarial Probes'));
    for (const requirement of ['equivalent completed work', 'an untuned side left on default settings', 'needs an observed mechanism', 'A descriptive delta can be reported with its mechanism labelled unknown', 'run count and spread when noise could change the conclusion', 'routine verification gains no profiling or benchmark stage']) {
      expect(measured).toContain(requirement);
    }

    // Each adapted passage keeps its license beside a record of both pstack revisions.
    for (const skill of ['code-design-principles', 'test-quality', 'verification']) {
      const upstream = readFileSync(path.join(root, skill, 'UPSTREAM.md'), 'utf8');
      expect(upstream, skill).toContain('09d06eb4b97a1020ab31e84030e38baf1099c7dc');
      expect(upstream, skill).toContain('fae2c6ed95821bd85f614a73e4842e13229fa5e5');
      expect(upstream, skill).toContain('0.15.25');
      expect(upstream, skill).toContain('0.15.5');
      expect(existsSync(path.join(root, skill, skill === 'code-design-principles' ? 'LICENSE' : 'LICENSE.pstack')), skill).toBe(true);
    }
    expect(readFileSync(path.join(root, 'test-quality/UPSTREAM.md'), 'utf8')).toContain('bd73b2ea5eb854ab8f0553fb41f77c8786f28f82');
    expect(readFileSync(path.join(root, 'test-quality/LICENSE.caldoai'), 'utf8')).toContain('MIT License');
    // Runner selection, mutation leads, runtime reporting, and case-identity reconciliation.
    expect(quality).toContain('would report its assertion failing');
    expect(quality).toContain('An audit or review reports it; authorized prune or implementation work restores required coverage');
    for (const lead of ['Shared detections do not establish duplicate coverage', 'a crash, setup error, or timeout is not detection', "never picks a fold's retained owner", "A fold's saving is a projection from that test's recorded duration until a before-and-after run measures it"]) {
      expect(audit, lead).toContain(lead);
    }
    for (const reconciliation of ["each case's identity and skip status", 'an unexplained difference blocks a clean result', 'any case difference those rows do not explain']) {
      expect(prune, reconciliation).toContain(reconciliation);
    }
    expect(readFileSync(path.join(root, 'test-quality/UPSTREAM.md'), 'utf8')).toContain('de5ab15197014935539a1a4229f5add2625315eb');
    const sorrycc = readFileSync(path.join(root, 'test-quality/LICENSE.sorrycc'), 'utf8');
    expect(sorrycc).toContain('MIT License');
    expect(sorrycc).toContain('Copyright (c) 2026 sorrycc');
  });

  it('carries plan decisions, points to the plan assessment, and keeps planning and execution cues conditional', () => {
    const plans = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans')!.template;
    expect(plans).toContain('state the decision, its reason, the accepted tradeoff, and the observation that would justify reconsidering it');
    expect(plans).toContain('Mark binding decisions (scope, contracts, ownership, dependencies, gates) apart from illustrative sketches');
    expect(plans).toContain('A routine change needs no such entry and no new template');
    expect(plans).toContain('The Design Summary holds the full rationale; a task\'s References point to the decision it depends on');
    expect(plans).toContain('- Design Summary: [the decision or shared contract this task depends on, when one applies] - [why]');
    expect(plans).toContain('`plan-reviewer` (readiness) and `approach-advisor` (architecture) assessments of the same `contentHash` before approval');
    expect(plans).toContain("Feature Plan Assessment owns when and how");
    expect(plans).not.toContain('ask whether to consult');

    const brainstorming = BUILTIN_SKILLS.find((entry) => entry.name === 'brainstorming')!.template;
    expect(brainstorming).toContain('Ad-hoc or direct work continues through its own placement and verification and needs no plan');
    expect(brainstorming).toContain('When the route is a Hive feature plan, use `skill({ id })` for the catalog entry named "writing-plans"');
    expect(brainstorming).not.toContain('- Use `skill({ name: "writing-plans" })` to create detailed implementation plan');

    const executing = BUILTIN_SKILLS.find((entry) => entry.name === 'executing-plans')!.template;
    expect(executing).toContain('Review critically for a material unresolved issue');
    expect(executing).toContain('A concern the plan, an assessment, or the operator already dispositioned stays closed without new evidence');
    expect(executing).toContain('continue independent authorized work');
    expect(executing).not.toContain('identify any questions or concerns about the plan');
    expect(executing).toContain("the plan's binding decisions. Adapt nonbinding implementation details when evidence warrants it and report consequential adaptations");
  });

  it('discovers pr-writing for author and reviewer drafts without publication authority', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'pr-writing');

    expect(skill).toBeDefined();
    expect(skill!.description).toMatch(/^Use when /);
    for (const trigger of ['title', 'description', 'general code review comment', 'inline review comment']) {
      expect(skill!.description).toContain(trigger);
    }
    for (const requirement of [
      'applicable template', 'current candidate', 'For an author title or description',
      'tradeoffs, migrations, and verification', 'For reviewer comments',
      'relevant consumer or reader consequence', 'tradeoff or question',
      'unresolved material concerns', 'current source anchor',
      'When the operator asks for findings or comments without requesting solutions, finish each finding at the observed condition and consequence',
      'resolved or nonissue investigation notes out of public comments unless they answer an existing discussion',
    ]) expect(skill!.template).toContain(requirement);
    expect(skill!.template).toContain('a full `/dash-review` is not a prerequisite');
    expect(skill!.template).toContain('does not authorize posting');
    expect(skill!.template).toContain('only when the operator explicitly selects one');
  });

  it('bundles grilling as a general-purpose dependency-aware alignment engine', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'grilling');

    expect(skill).toBeDefined();
    expect(skill!.description).toMatch(/^Use when /);
    // The frontier stays internal: the per-answer consequence speaks in decisions and questions, never the tree.
    expect(skill!.template).toContain('Maintain an internal dependency-aware frontier of unresolved material items. Do not expose the tree.');
    expect(skill!.template).toContain('exactly one material operator question at a time');
    expect(skill!.template).not.toContain('per turn');
    // One invocation keeps going between questions: the exposed question tool returns answers to the same run.
    for (const requirement of [
      'One invocation is one continuing loop',
      'When the `question` tool is exposed, ask every operator question through it',
      'carry on with the next research step, check, or question in the same turn',
      // Unavailable tool: one unavoidable yield, then the same loop resumes; nothing is pretended.
      'When the `question` tool is not exposed, ask one plain chat question',
      'resume the same loop where it stopped',
      'Never claim a tool call, answer, or check result that did not happen',
      // Progress and status are steps inside the loop, not a reason to end the turn.
      'A progress update, a status summary, or an offer to continue is a step inside the loop',
      // After-answer falsification, ordering, and the preference/fact distinction.
      'Falsify before settling',
      'including those inside operator answers',
      'with a proportional check that could disprove it',
      // Conversation scope forbids durable workflow state, not the temporary metadata an invocation may allow.
      'This interaction is conversation-scoped: persist no durable workflow state and create no resume infrastructure.',
      // The invoking request owns authority; the skill alone grants no experiment.
      'The invoking request owns authority: loading this skill grants none, so without a grant from that request your evidence work stays read-only.',
      'look for a discriminating counterexample, or run an experiment the invocation authorizes',
      'Resolve a discoverable fact before asking a question that depends on it',
      'Accepting an operator preference settles the preference, not the facts it assumes: check only those factual premises, and research nothing to validate the preference itself',
      // Pause/stop, confirmation transport, and corrections returning through validation.
      'If the operator pauses or stops, stop asking',
      'leave alignment unconfirmed',
      'asked through the same question transport as the loop',
      'check any factual claims they introduce',
      'restate the corrected brief and ask for confirmation again',
      'return to the loop with the single most material unresolved question',
    ]) expect(skill!.template, requirement).toContain(requirement);
    // The turn-ending rules are not a closed list: a legitimate native completion wait must stay available.
    expect(skill!.template).not.toContain('End the turn only');
    // Audit preparation is an early branch that overrides the experiment grant and both Separate Action Boundary exceptions.
    const audit = skill!.template.indexOf('When the subject is preparing a security audit or vulnerability review, load the `security-audit` skill');
    expect(audit).toBeGreaterThan(-1);
    expect(audit).toBeLessThan(skill!.template.indexOf('## Continuous Loop'));
    expect(skill!.template).toContain("its limits replace the invoking request's experiment grant and the Separate Action Boundary's upfront continuation and named destination, so the confirmed brief stays in this conversation, and its next step replaces the Next Step menu");
    // Static text-consistency scenarios for the paths a live run can take; they are not model-behavior evidence.
    const scenarios: Record<string, string[]> = {
      'exposed question call is rejected or returns no answer': [
        'Only an operator answer settles a question',
        '(rejected, cancelled, dismissed, or errored), keep that item unresolved and alignment unconfirmed',
        'disclose it and yield with the open question in chat',
        'do not supply an answer, retry a call already known to fail, or work around the denied interaction',
      ],
      'operator cancels, pauses, or stops': [
        'Treat an explicit operator cancellation, pause, or stop as a stop',
        'If the operator pauses or stops, stop asking and starting evidence work, stop and clean up what you started where that is safe, and state settled and unresolved material items, including questions left unanswered or cancelled and anything still running or retained; leave alignment unconfirmed',
      ],
      // Research is scheduled by dependency and split into owned, non-overlapping slices with no global lane count, and
      // every material lane settles before the close.
      // Evidence work runs actively between questions, scheduled by dependency, with no schedule, quota, or per-answer ban.
      'research scheduling': [
        'Gather evidence actively between questions: research what the subject depends on, verify the factual premises in each answer, and, where the invocation authorizes local disposable experiments, run one when reading cannot settle a material premise',
        'Dependency, not a fixed order, decides when evidence work runs: never ask a question or draw a conclusion before the evidence it depends on',
        'reading as far as a sound first question needs',
        'Use a direct read for a cheap, known lookup',
        'Split slow or material evidence needs into independently answerable, non-overlapping slices. Each slice has one owner',
        'Independent slices may fan out; never start a duplicate lane for a slice already covered.',
        'No fixed schedule, lane minimum or maximum, or forced delegation applies',
        "Run experiments under your instructions' Experiments method where you have it, including its placement, evidence, and serialization of runs that share a mutable resource, and keep one writer per worktree or shared resource. An operator or assignment instruction not to work in the background still holds.",
        'Incorporate each result before any question or conclusion that depends on it',
        'When a result changes the premise of an earlier answer, say which answer and ask about it again',
        'never turn a discoverable fact into an operator question because delegation is unavailable',
      ],
      // Every lane and owned resource settles before confirmation; unknown settlement or a refused cleanup blocks it.
      'settlement before confirmation': [
        'Before you ask for alignment confirmation, settle and clean up everything you started, even when its evidence became moot or its report already arrived: children, your own shell commands and other processes, scratch copies, and experiment placements',
        // Stopping and cleanup are required whatever the outcome; the result or the gap is a separate obligation.
        'Whatever the outcome, establish that its processes and descendants have stopped and that its owned resources are cleaned up. Separately, incorporate its result, or disclose a failed or stopped lane as an explicit gap.',
        'Unknown settlement or cleanup counts as unsettled',
        'When cleanup refuses or completes only partly, keep the retained resource as an open blocker; never force the cleanup or interrupt a writer whose state is unclear',
        'While anything is unsettled, report it and leave alignment unconfirmed',
        'If the operator says `wrap up`, stop expanding the frontier and starting evidence work, settle what is running',
        'stop and clean up what you started where that is safe',
        'anything still running or retained; leave alignment unconfirmed',
      ],
      // The skill owns the one brief and the next-step recommendation; acceptance criteria apply only to work.
      'brief and next step': [
        '- constraints and scope, with acceptance criteria when the subject is work to build or change',
        '- open risks, including evidence gaps and retained resources',
        'Once the operator confirms alignment, recommend the next step the result calls for: a direct answer or decision when that settles it, `/implement` when the scope is clear enough to build as ad-hoc work, `/hive-plan` when it needs a reviewed plan and task breakdown, `/hill-climb` when the goal is a measurable result to improve step by step against an existing check, `/investigate` when an open question needs evidence first, or none',
        'When that step needs a different agent from the one running, name the agent to select instead of switching',
        'When more than one step fits, give the main alternative with a pro and a con for each',
        'When the operator already asked upfront for the next stage, name that stage instead of recommending one; it proceeds under the Separate Action Boundary without a second request',
      ],
      // The brief and current records carry wording, corrections, and non-answers; a transcript is opt-in.
      'operator confirms Aligned': [
        'Aligned: the brief is accurate. This ends the interaction; any error left in the brief carries forward',
        'Confirmed alignment ends the interaction.',
        'disagreements, contradictions, and corrections that changed an earlier answer',
        'open questions, including any left unanswered or cancelled\n- open risks',
        'Give a full transcript of the questions and answers only when the operator asks for one',
        'naming any part that is missing instead of reconstructing it',
      ],
    };
    for (const [scenario, phrases] of Object.entries(scenarios)) {
      for (const phrase of phrases) expect(skill!.template, `${scenario}: ${phrase}`).toContain(phrase);
    }
    // The closing readback and its per-answer transcript echo are gone; the brief carries what the operator needs.
    expect(skill!.template).not.toMatch(/readback|reads back/i);
    expect(skill!.template).not.toContain('record the exchange in ordinary reply text');
    // Replaced wording must not coexist with its replacement: the consequence names decisions, not the frontier, and a
    // returned report alone no longer passes the lane gate.
    expect(skill!.template).not.toContain('how the open frontier changed');
    expect(skill!.template).not.toContain('Every material lane must return, fail as an explicit gap, or be stopped as unneeded before you ask for alignment confirmation');
    // Shared-understanding dialogue: orient before asking, explain plainly with calibrated confidence, and treat
    // options, corrections, and the final confirmation as parts of the same method.
    const dialogue: Record<string, string[]> = {
      'orient before the first question': [
        'Orient before the first question, then run the loop below until no unresolved item could materially change shared understanding, and end the whole dialogue with an explicit three-way confirmation',
        'Get your bearings before the first question',
        'what the conversation, the supplied context, and the repository or project context already say',
      ],
      'settled decisions are not asked again': [
        'A decision the operator already made there is settled',
        'do not ask it again unless new evidence contradicts it',
      ],
      'explain what, how and why plainly without quizzing': [
        'what the thing is, how it works, and why it is that way where the evidence shows why',
        'Give the smallest complete account first',
        'Skip what they plainly already know',
        'no quizzes, no asking them to repeat it back, no lecture',
      ],
      'factual and historical uncertainty survives': [
        'Say what a source establishes, what it only suggests, and what you could not find',
        'Never promote an inferred reason to a stated fact',
      ],
      'every option has grounded benefits, costs, and a recommendation': [
        "**Explain each option you present.** Give its real benefits and costs, grounded in what you found: the files, behavior, constraints, or evidence that make the difference. Add a concrete example when it makes a cost or benefit easier to see.",
        'when an option has none worth naming, say so instead of inventing one',
        '**Recommend.** Give your recommendation and the reason it wins here.',
      ],
      'a confident recommendation does not settle a choice': [
        'A recommendation does not settle a decision',
        'a material choice the operator has not made stays on the frontier',
        'never fold it into the brief as an assumption',
      ],
      'operator corrections are incorporated and checked': [
        'When the operator corrects your explanation, a fact, or a recommendation, accept it',
        'say what changed in your account',
      ],
      'confirmation options carry costs and a recommendation': [
        'Give each outcome its cost and benefit, and recommend Aligned only when no material item is open',
        'It costs another round and keeps the brief accurate',
        'right when a material item is wrong or missing',
      ],
      'bare confirmation is understanding only': [
        'A bare confirmation is understanding only',
        'requires a separate operator request',
        'Grilling itself creates no Hive feature, plan, or other durable Hive state',
      ],
      'upfront instruction authorizes one next stage': [
        '"then create a plan after alignment"',
        'authorizes the one next stage it names, only once alignment is confirmed, and you do not ask for authorization a second time',
        "the active role's existing planning, approval, and tool boundaries",
        'never implies approval, task sync, or execution',
      ],
    };
    for (const [scenario, phrases] of Object.entries(dialogue)) {
      for (const phrase of phrases) expect(skill!.template, `${scenario}: ${phrase}`).toContain(phrase);
    }
    // Each material question arrives inside reply-text explanation: the answer's consequence, why the decision comes
    // next, the explained options, and a recommendation, in that order, before the one question. Static text
    // scenarios only; whether a model writes such turns is a live-run question.
    const turnStart = skill!.template.indexOf('## Question Turns');
    const turnEnd = skill!.template.indexOf('\n## ', turnStart + 1);
    expect(turnStart).toBeGreaterThan(-1);
    const turn = skill!.template.slice(turnStart, turnEnd);
    const turnScenarios: Record<string, string[]> = {
      'the explanation lives in reply text before the question': [
        'Write that explanation as ordinary reply text before the question: before the `question` call when the tool is exposed, or above the plain chat question.',
        "The question's option labels and descriptions are a compact selection aid that restates the choice; they are not where the explanation lives.",
      ],
      'question calls in one turn are never chained without a response': [
        'When several question calls happen in one turn, write this reply text between each answer and the next call',
      ],
      'natural prose, not a repeated template': [
        'Write them as connected prose shaped by the moment',
        'with no fixed headings and no template repeated every turn',
      ],
      // A consequential answer becomes a decision consequence in the operator's terms; a plain preference stays plain.
      'an answer returns': [
        "After each answer, state its consequence in ordinary reply text before the next step, in the operator's own terms",
        'what the answer settles, what it commits to or rules out, which factual premise, evidence, or pending research bears on it, and which decisions or questions became material or moot',
        'A plain preference needs only the note that it is settled; do not manufacture implementation consequences for it',
        'When a question gets no answer, say so',
        // Length follows the consequence: a short answer that changes a premise still gets its explanation.
        "Match the length to the consequence, not to the answer's length: a plain preference gets a sentence, and a short answer that corrects a premise or rules out an option gets the explanation that change needs.",
        'The first question responds to no answer, so open it from what orientation found and never invent an earlier answer.',
      ],
      // A clarification is answered first; anything else the message settles is incorporated, and the original
      // choice returns only while it is still open.
      'a clarification request is answered before any still-open decision returns': [
        'When the operator asks for a simpler explanation, an example, or clarification, answer that request first in plainer terms',
        'A request that only asks for clarification settles nothing.',
        'When the same message also answers, corrects, or makes the open choice moot, incorporate that as the Interaction Engine describes and recompute the frontier.',
        'Return to the original decision only while it is still material and unresolved: then say what the simpler account shows about the options, give the recommendation again, and ask it again.',
        'Rewording the earlier question alone does not answer the request.',
      ],
    };
    for (const [scenario, phrases] of Object.entries(turnScenarios)) {
      for (const phrase of phrases) expect(turn, `${scenario}: ${phrase}`).toContain(phrase);
    }
    const parts = ['**Respond to the previous answer.**', '**Explain why this decision comes next.**', '**Explain each option you present.**', '**Recommend.**', '**Ask exactly one question.**'];
    const positions = parts.map((part) => turn.indexOf(part));
    for (const [index, position] of positions.entries()) expect(position, parts[index]).toBeGreaterThan(-1);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(skill!.template).not.toContain('a short pro, a short con');
    expect(skill!.template).not.toContain('Then return to the same decision');
    // The worked turn is a disclosed reference; the pointer and shared reference checks live with the other disclosed
    // references. Its body keeps the assumption label and the reply-text-before-question shape.
    const example = readSkillReference('grilling', 'question-turn-example.md');
    for (const phrase of [
      'The example is illustrative. The subject, the answer, and every platform fact in it are assumed for the example',
      'The reply text before the next question call:',
      'The cost moves outside the tool: every CI setup has to provision, scope, and rotate that token itself',
      'The question call then asks one question, "How should the tool get a token on machines without a system secret store?"',
    ]) expect(example, phrase).toContain(phrase);
    // The skill stays usable outside `/grill` (hill-climb preparation loads it), so it names no invoking command.
    expect(skill!.template).not.toContain('/implementation-brief');
    expect(skill!.template).not.toContain('/interview');
    expect(skill!.template).not.toContain('/grill');
    expect(skill!.template).not.toContain('The invoking command may name further content');
    expect(skill!.template).not.toContain('a lane per operator answer');
    expect(skill!.template).toContain('operator decisions, operator preferences, assumptions');
    expect(skill!.template).not.toContain('operator decisions and preferences');
    expect(skill!.template).toContain('discoverable facts');
    expect(skill!.template).toContain('wrap up');
    expect(skill!.template).toContain('three-way alignment confirmation');
    expect(skill!.template).toContain('No fixed question cap');
    expect(skill!.template).toContain('conversation-scoped');
    expect(skill!.template).toContain('If research or an experiment is unavailable or fails');
    expect(skill!.template).toContain('keep the fact unresolved');
    expect(skill!.template).toContain('carry it as an explicit assumption');
    expect(skill!.template).toContain('Never guess');
    expect(skill!.template).toContain("- operator decisions in the operator's terms, each with its reason when the operator or the evidence gave one, and what it commits to or rules out\n- operator preferences");
    expect(skill!.template).toContain('A named destination authorizes writing only the confirmed alignment brief there');
    expect(skill!.template).not.toMatch(/After 2-3|mandatory fan-out|minimum lanes|maximum lanes/i);
  });

  it('bundles adversarial-review as a read-only posture inside the reviewing role', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'adversarial-review');

    expect(skill).toBeDefined();
    expect(skill!.template).toContain('neverinfamous/memory-journal-mcp');
    expect(skill!.template).toContain('dementev-dev/adversarial-review');
    expect(skill!.template).toContain('poteto/noodle');
    expect(skill!.description).toContain('explicitly asked');
    expect(skill!.description).toContain('adversarial');
    expect(skill!.template).toContain('Stay read-only. Do not edit files');
    expect(skill!.template).toContain('If any review step mutates the artifact under review, stop and report the mutation');
    expect(skill!.template).toContain('Report missing, empty, stale, or invalid review inputs');
    expect(skill!.template).toContain('Host output format wins');
    expect(skill!.template).toContain('`git --no-optional-locks status --short`');
    // The posture is an adjuster: roles keep their own method, labels and finding bar, and it adds no authority.
    expect(skill!.template).toContain('the host agent contract still wins');
    expect(skill!.template).toContain('Code and simplicity reviewers keep the shared Review Investigation steps; plan review and approach advice keep their own methods and do not adopt those steps');
    expect(skill!.template).toContain('adds no authority, verdict, reviewer, roster, finding quota, or required sequence of passes');
  });

  it('retires the adversarial mode detection, lens roster and baseline-then-attack sequence', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'adversarial-review')!.template;
    const upstream = readFileSync(path.join(resolvePackagedSkillsDir(), 'adversarial-review', 'UPSTREAM.md'), 'utf8');

    // These competed with each role's own method; the source influences stay named in the Reference Basis.
    for (const retired of ['## Mode Detection', '## Review Protocol', 'Separate baseline from attack', 'Use the smallest lens set', '### Lens Coverage', 'Boundary Breaker', 'Stress Tester', 'Skeptic + Architect']) {
      expect(template, retired).not.toContain(retired);
    }
    expect(template).toContain('does not keep their mode detection, lens panels, or fixed baseline-then-attack sequence');
    expect(upstream).toContain('Deliberate adaptation');
    expect(upstream).toContain('a fixed lens roster would add a second reviewer-selection scheme beside configured reviewers');
    expect(upstream).toContain('the requirement that a required reviewer or companion still runs');
  });

  it('keeps the role report substance and the clean-result validity under the adversarial posture', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'adversarial-review')!.template;

    expect(template).toContain('its assessment label, the Review Basis and Coverage entries');
    expect(template).toContain('the file:line anchor, the decisive quoted line, the reachable consequence, and what you did to disprove it');
    expect(template).toContain('Material leads you rejected keep their clearing evidence in Coverage');
    expect(template).toContain('No structured output is added for the adversarial pass');
    expect(template).toContain('do not invent findings, praise, or extra structure to look thorough');
    expect(template).toContain('look for both sides: a counterexample that breaks the assumption, and a guard, contract, or test that already defeats the concern');
    // Illustration: a supported source finding, its guarded control, and the limit of source evidence.
    expect(template).toContain('It is a source-based finding; it does not show that anything ran or that a test fails');
    expect(template).toContain('Guarded control');
    expect(template).toContain('APPROVE with No action');
    expect(template).toContain('ALREADY_MINIMAL');
    // The fictional example must not reuse identifiers from the evaluation scenarios.
    for (const fixtureName of ['firstItemId', 'lastItemId', 'clampLimit']) {
      expect(template).not.toContain(fixtureName);
    }
  });

  it('bundles adversarial-review external validation as optional and failure-reporting', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'adversarial-review');

    expect(skill).toBeDefined();
    expect(skill!.template).toContain('External or cross-model validation is useful but not required');
    expect(skill!.template).toContain('remains required; this posture neither adds it nor drops it');
    expect(skill!.template).toContain('Confirm the output exists and is non-empty before using it');
    expect(skill!.template).toContain('Report missing, failed, timed out, or empty output as a validation failure');
    expect(skill!.template).toContain('Do not let external tools mutate the artifact under review');
  });

  it('uses host finding bars for adversarial falsification and permits clean results', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'adversarial-review')!.template;
    expect(template).toContain('Try to falsify the claims the artifact depends on');
    expect(template).toContain('A failed attempt to find a defect is a legitimate clean result');
    expect(template).toContain('Severity:');
    expect(template).toContain('severity separate from certainty');
    expect(template).toContain('A plausible failure path alone is a lead');
    expect(template).toContain('REVISE`: a supported material failure or applicable requirement violation');
    expect(template).toContain('approach-advisor` gives advice without an approval verdict');
    expect(template).toContain('simplicity-reviewer` keeps `SIMPLIFY/MINOR_TWEAKS/ALREADY_MINIMAL/NEEDS_DISCUSSION`');
    expect(template).toContain('`plan-reviewer` keeps `OKAY/REJECT`');
    expect(template).toContain('[APPROVED / REVISE / NEEDS_DISCUSSION]');
    expect(template).not.toContain('Assume the baseline missed something material');
    expect(template).not.toContain('at least one critical/high/medium finding needs action');
  });

  it('keeps brainstorming design in-session without mandatory tracked design documents', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'brainstorming');

    expect(skill).toBeDefined();
    expectInSessionDesignDocumentationPolicy(skill!.template);
  });

  it('lets concrete corrective feedback bypass brainstorming dialogue without bypassing engineering gates', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'brainstorming');
    const template = skill!.template;

    expect(skill).toBeDefined();
    expect(skill!.description).toContain('Skip well-specified fixes and scoped implementation tasks');
    for (const qualifier of [
      'wrong behavior',
      'desired behavior',
      'affected artifact',
      'correction direction',
    ]) {
      expect(template).toContain(qualifier);
    }
    expect(template).toContain('Bare bug reports and vague feature requests do not qualify');
    expect(template).toContain(
      'If the operator explicitly asks to explore alternatives, discuss the change, or design it, keep the work exploratory even when the feedback is concrete.'
    );
    expect(template).toContain('Skip only the brainstorming dialogue and readiness prompt');
    expect(template).toContain('planning, isolation, testing, and verification');
    expect(template).toContain('Ask exactly one targeted question only when');
    for (const ambiguity of [
      'correctness',
      'safety',
      'data scope',
      'persistence',
      'UX',
      'public contract',
    ]) {
      expect(template).toContain(ambiguity);
    }
    expect(template).toContain(
      'If the question is unanswered, or material ambiguity remains after the answer, stop rather than guess or enter the ordinary brainstorming process'
    );
    expect(template).toContain(
      '**Be flexible** - During ordinary brainstorming, go back and clarify when something does not make sense'
    );
    expect(template).toContain(
      '**Challenge assumptions** - During ordinary brainstorming, surface fragile assumptions, ask what changes if they fail, and offer lean fallback options'
    );
    expect(template).toMatch(
      /^- \*\*One question at a time\*\* - Don't overwhelm with multiple questions during ordinary brainstorming$/m
    );
    expect(template).toContain('Compare genuinely different shapes at material uncertain decisions');
    expect(template).toContain('not after every paragraph');
    expect(template).toContain('without asking for the same authority again');
    expect(template).not.toContain('200-300 words');
    expect(template).not.toMatch(
      /^- \*\*Explore alternatives\*\* - Always propose 2-3 approaches before settling$/m
    );
    expect(template).not.toMatch(/^- Ask: "Ready to set up for implementation\?"$/m);
    expect(template).not.toMatch(
      /^- \*\*Incremental validation\*\* - Present design in sections, validate each$/m
    );
    expect(template).not.toMatch(
      /^- \*\*Be flexible\*\* - Go back and clarify when something doesn't make sense$/m
    );
    expect(template).not.toMatch(
      /^- \*\*Challenge assumptions\*\* - Surface fragile assumptions, ask what changes if they fail, offer lean fallback options$/m
    );
  });

  it('documents overview-first execution truth in writing-plans', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans');

    expect(skill).toBeDefined();
    expect(skill!.template).toContain('context/overview.md');
    expect(skill!.template).toContain('human-facing review surface');
    expect(skill!.template).toContain('progress and revision history belong in the feature Worklog');
    expect(skill!.template).not.toContain('primary human-facing review surface and history');
    expect(skill!.template).toContain('plan.md` remains execution truth');
    expect(skill!.template).toContain('Design Summary');
    expect(skill!.template).not.toContain('Treat `plan.md` as the human-facing review surface and execution truth');
  });

  it('makes writing plans evidence-led and testing-strategy-aware without implementation ceremony', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans');
    const template = skill!.template;

    expect(skill).toBeDefined();
    for (const requirement of [
      'repository evidence',
      'requested behavior',
      'call-site contracts',
      'ownership boundaries',
      'acceptance criteria',
      'verification',
      'preparatory refactoring',
      'selected testing strategy',
      'coordination boundaries, not module boundaries',
      'binding repository/operator requirements',
      'broader coherent existing check',
      'integrated-only deferral',
      'expected signal',
      'unique integrated acceptance',
    ]) {
      expect(template.toLowerCase(), requirement).toContain(requirement.toLowerCase());
    }
    expect(template).toContain('Code snippets only when exact syntax removes material ambiguity');
    expect(template).not.toContain('Complete code in plan');
    expect(template).not.toContain('Write the failing test');
    expect(template).not.toContain('frequent commits');
    expect(template).toContain('When tests are selected');
    expect(template).toContain('owning layer');
    expect(template).toContain('canonical suite');
    expect(template).toContain('must not plan a later test-cleanup pass');
    expect(template).toContain('Apply Process Judgment before adding scope or blockers.');
    expect(template).toContain('hive_feature_complete` does not enforce these checks');
  });

  it('plans candidate-bound gates and reconciles amendment evidence before approval', () => {
    const template = readSkillTemplate('writing-plans');
    const baseline = template.slice(template.indexOf('## Verification Planning'), template.indexOf('## Worker-Branch Task Granularity'));
    const method = readSkillReference('writing-plans', 'verification-planning.md');

    // Baseline: what a planner must hold even when the reference is missing or overridden.
    for (const token of ['local iteration', 'task acceptance', 'integration checkpoint', 'release certification']) {
      expect(baseline, token).toContain(`\`${token}\``);
    }
    for (const requirement of [
      'candidate and input identity',
      "replaces the task's current `Verify` list and decision table",
      'an approved explicit gate stays binding until an approved amendment',
      'Name an integrated-only deferral in the task and mirror it under `## Final Verification`',
      'A later commit neither keeps nor discards evidence by itself',
      'a plan cannot narrow an operator-defined outcome on its own',
    ]) {
      expect(baseline, requirement).toContain(requirement);
    }

    // Method: the disclosed reference carries the full decision model.
    for (const token of [
      'local iteration', 'task acceptance', 'integration checkpoint', 'release certification',
      'passed and applies', 'invalidated', 'not run', 'failed', 'blocked',
      'retain', 'replace', 'invalidate', 'defer', 'drop',
    ]) {
      expect(method, token).toContain(`\`${token}\``);
    }
    for (const requirement of [
      'canonical test layer',
      'candidate and input identity',
      'A cheap gate with no mutable inputs needs one line: owner, command, expected signal, and "no mutable inputs"',
      'replaces the task\'s current `Verify` list and decision table',
      'A certificate is the set of candidate-bound gate records',
      'A record counts only while it is `passed and applies`',
      'an approved explicit gate stays binding until an approved amendment',
      'A blanket "preserve all earlier gates" is unreconciled',
      'what failure can it detect from this delta',
      'why is a cheaper owning gate insufficient',
      'is the same gate already due at a later boundary',
      'what role does each run serve',
      'Reproduce the failure red with the smallest valid check at the owning layer',
      'Verify the owner and affected consumers',
      'Physical-STAC correction.',
      'Justified broad rerun.',
    ]) {
      expect(method, requirement).toContain(requirement);
    }
    const recovery = [
      'Retain the first failure and its cleanup evidence',
      'Reproduce the failure red with the smallest valid check at the owning layer',
      'Verify the owner and affected consumers',
      'Decide from input impact whether the certificate is invalidated',
    ].map((step) => method.indexOf(step));
    expect(recovery.every((index) => index >= 0)).toBe(true);
    expect(recovery).toEqual([...recovery].sort((a, b) => a - b));
    expect(template).toContain('replacing each rather than appending');
    expect(template).toContain('- [Integrated acceptance gate record per Verification Planning; match any task-named integrated-only deferral]');
    // The inline baseline does not carry the disclosed method a second time.
    expect(template).not.toContain('Physical-STAC correction.');
    expect(template).not.toContain('A certificate is the set of candidate-bound gate records');
  });

  it('plans verification-efficiency goals across the delivery schedule while preserving required proof', () => {
    const template = readSkillTemplate('writing-plans');
    const method = readSkillReference('writing-plans', 'verification-planning.md');
    const section = method.slice(method.indexOf('## Verification-efficiency goals'), method.indexOf('## After a broad gate fails'));

    expect(section.length).toBeGreaterThan(0);
    for (const requirement of [
      'initial validation, one representative correction after a failure, and integration',
      'preparation and setup, queueing and locks, execution, cleanup, and repeated acceptance',
      'mark the rest unknown',
      'which costly executions disappear and which remain',
      'Faster focused checks alone do not establish a whole-delivery improvement',
      "judge the outcome's stated scope against the complete schedule evidence",
      'Keeping every required acceptance run is valid when that evidence supports the improvement the outcome claims',
      'An explicitly local feedback outcome stays local',
      'report no end-to-end gain without evidence',
      "changing the requirement needs the operator's agreement",
      'sets no numerical limit or measured-baseline requirement',
      'Keep indivisible composition, state, order, and default-routing proofs',
      'needs evidence that it preserves the relevant invariants and coverage',
      'an unrun node never counts',
      'stays one invocation until an authorized amendment changes it',
      'plan wording cannot override a repository requirement',
      'identify its intended scope first',
      'each retained exception and each unchanged default',
      'scope similarity alone does not authorize amending a task',
    ]) {
      expect(section, requirement).toContain(requirement);
    }
    expect(method).toContain('an unrelated commit does not invalidate it');
    expect(method).toContain('a new commit identity alone is not that reason');
    expect(method).toContain('A binding whole-invocation gate reruns whole');
    for (const text of [template, method]) {
      expect(text).not.toContain('or when the gate has never passed on this candidate');
      expect(text).not.toContain('while the acceptance runs they feed are unchanged');
    }
    // Baseline selects the reference for an efficiency outcome and keeps the outcome scope binding without it.
    expect(template).toContain('A stated verification-efficiency outcome is planned against the scope it states');
    expect(template).toContain('work from a stated verification-efficiency outcome');
  });

  it('ties verification claims to observed output and the candidate and inputs tested', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'verification');
    const template = skill!.template;

    expect(skill).toBeDefined();
    expect(skill!.description).not.toContain('fresh');
    expect(template).toContain('actual command output or tool-result evidence');
    expect(template).toContain('Worker reports are attributed evidence. They do not count as independent verification');
    expect(template).toContain('A source-backed trace can expose tool output');
    expect(template).toContain('is not a result cache');
    expect(template).toContain('Session recency neither proves nor invalidates evidence');
    expect(template).toContain('relevant dirty changes');
    expect(template).toContain('fixtures, configuration, toolchain, generated artifacts, and live or deployed state');
    expect(template).toContain('A branch result proves that branch only');
    expect(template).toContain('task-named integrated-only deferral');
    expect(template).toContain('Once applicable required evidence and reviews are sufficient, stop');
    expect(template).toContain('Any required `FAIL` makes the verdict `FAIL`');
    expect(template).toContain('an empty or incomplete set is missing proof');
    expect(template).toContain('A required `PARTIAL`, `UNVERIFIED`, or `BLOCKED` result, or any other missing required proof, prevents `PASS`');
    expect(template).toContain('use `PARTIAL` only when an environmental or tool limitation is the sole reason required proof is missing');
    expect(template).toContain('A final `FAIL` means required acceptance failed or remains unproven; it does not imply that an executed command exited unsuccessfully');
  });

  it('states each verification obligation once and keeps the observed-failure and worker-prose rules', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'verification')!.template;

    expect(template.match(/skipped, unrun, failed, or blocked are not PASS/g)).toHaveLength(1);
    expect(template.match(/An unexplained green retry does not resolve an intermittent failure/g)).toHaveLength(1);
    expect(template).toContain('unaffected results stay under the reuse rule above');
    expect(template).not.toContain('Retain unaffected results only with a short, defensible non-impact reason');
    expect(template).not.toContain('Report required skips and unrun checks honestly');
    expect(template).not.toContain('run the required check on the current target or report the claim as unverified/blocked');
    // Owners of the condensed repetition remain.
    expect(template).toContain('Run the check on the current target when required output or applicability is unavailable');
    expect(template).toContain('report UNVERIFIED or BLOCKED, never PASS');
    expect(template).toContain('Worker prose alone cannot support a PASS');
    expect(template).toContain('3. Mark the result FAIL');
    expect(template).toContain('Do not explain it away unless repository docs or code prove the behavior is intentional');
    expect(template).toContain('End standalone reports with exactly one verdict line');
  });

  it('requires whole-schedule evidence for end-to-end speedup claims', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'verification')!.template;

    expect(template).toContain('### End-to-end speedup claims');
    expect(template).toContain('on the same workload and measurement surface as the baseline');
    expect(template).toContain('a measured speedup, an observed elimination');
    expect(template).toContain('a projected benefit from the schedule');
    expect(template).toContain('A faster focused check supports a claim about that check only');
    expect(template).toContain('is not a failure unless a measured goal requires it');
    expect(template).toContain('a speedup claim never overrides them');
    expect(template).toContain('a new commit identity alone neither keeps nor discards it');
    expect(template).toContain('an unrun node never counts');
  });

  it('finishes a scoped change on fresh focused proof while keeping claim scope, obligations, and cost questions explicit', () => {
    const template = readSkillTemplate('verification');
    const scoped = template.slice(template.indexOf('### Scoped Claims'), template.indexOf('## Rigor By Risk'));

    expect(scoped.length).toBeGreaterThan(0);
    for (const rule of [
      // No historic whole-product pass is a prerequisite; coverage selects checks but is not an execution.
      'fresh, executed proof covers the behavior it changed and the connections that behavior reaches',
      'An earlier whole-product pass is not a prerequisite for finishing it',
      'a pass needs an observed execution that applies to this candidate, either run now or an earlier result kept under the reuse rule above',
      // Smallest sufficient proof, read from the actual command expansion and fixture lifetimes.
      'deterministic owning tests, a constrained integration, or a walkthrough of the changed flow',
      'what it actually expands to, the setup it performs, and how long its fixtures and state live',
      // Affectedness follows inputs, not package membership; a material shared input broadens; true docs-only stays light.
      'source, fixtures, schemas and contracts, lockfiles and configuration, generated artifacts, the build or runner, or relevant runtime inputs',
      'Sharing a package or file with the change does not show that by itself',
      'extends the affected set to every check that reads it',
      'Content that no build, generator, prompt, test, check, or runtime reads needs a content and format check, not a runtime run',
      'changed prompts, generated content, and documents a test or check reads still get their owning checks',
      // Claim scope and binding obligations.
      'never as full-product certification',
      'binding repository, operator, and plan gates, necessary build, artifact, isolation, and release checks, and known in-scope failures remain obligations',
      'Never weaken an assertion, a fixture, or a trial count to reach green',
      // Disproportionate proof: bounded alternative, then explain and ask; proportionate checks need no permission, and an unbounded-impact fallback gets no exemption.
      'look for a bounded alternative first',
      'explain the gap, the proof that would close it, and its cost, and ask whoever assigned the work before expanding',
      'report the claim unproven',
      'Proportionate owning checks and required gates run without this question',
      'The broader fallback for impact that cannot be bounded follows the bounded-alternative-then-ask rule above when no requirement demands it and its cost is materially disproportionate',
      'never counted as a pass',
    ]) {
      expect(scoped, rule).toContain(rule);
    }
    expect(scoped).not.toMatch(/\d+\s*(%|minutes?|min\b|x\b)/);

    // Corrections rerun corrected cases and affected consumers; retained evidence is recovered and kept honestly.
    const failure = template.slice(template.indexOf('## Failure Handling'), template.indexOf('## Output Formats'));
    for (const rule of [
      'After a correction to product, test, fixture, harness, or content',
      'rerun the corrected cases and the owning regression',
      'a commit, session, or merge alone does not invalidate them',
      'Before a costly rerun, recover retained evidence that still applies',
      "Keep each run's actual exit status and output before truncation or cleanup",
      'A required gate that is still missing runs within your authority or is reported unmet',
    ]) {
      expect(failure, rule).toContain(rule);
    }
    expect(template).toContain('run the owning checks of any prompt, generated, test, check, or runtime consumer that reads it');
    expect(template).toContain('**Scope**: [what the evidence covers, earlier evidence reused with its reason, and obligations still open]');

    // Workflow owners point to Scoped Claims rather than restating it.
    for (const caller of ['writing-plans', 'executing-plans', 'orchestrating-ad-hoc-work']) {
      expect(readSkillTemplate(caller), caller).toContain('Scoped Claims');
      expect(readSkillTemplate(caller), caller).not.toContain('Sharing a package or file with the change does not show that by itself');
    }
    // Ad-hoc entry stays scope routing, not a second verification owner.
    const starting = readSkillTemplate('starting-ad-hoc-implementation');
    expect(starting).not.toContain('Scoped Claims');
  });

  it('sizes plan verification to the delivery path in proportion without a mandatory benchmark', () => {
    const template = readSkillTemplate('writing-plans');
    const baseline = template.slice(template.indexOf('## Verification Planning'), template.indexOf('## Worker-Branch Task Granularity'));
    const method = readSkillReference('writing-plans', 'verification-planning.md');

    expect(baseline).toContain('Size verification to the delivery path, in proportion to the change: what proves the initial work, what a representative correction would rerun, what integration adds, and what the final content needs');
    expect(baseline).toContain('Each task proves its changed behavior and affected consumers under the Scoped Claims rules in `verification`');
    expect(baseline).toContain('a task does not copy the complete union by habit');
    expect(baseline).toContain('This needs no timing benchmark or comparison table unless a verification-efficiency outcome is stated');
    // The default sizing does not import the efficiency comparison.
    expect(method).toContain('Plans without such an outcome need none of this beyond the proportionate delivery-path sizing in `SKILL.md`');
  });

  it('selects unsettled checks from the candidate repository AGENTS.md guidance without a fixed layout', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'verification')!;
    const choosing = skill.template.slice(skill.template.indexOf('### Choosing Checks'), skill.template.indexOf('### Candidate and Input Applicability'));

    expect(skill.description).toContain('the right checks are unclear, their results are ambiguous, or a formal verification report is requested');
    expect(skill.template).toContain("use `project-verification`, and keep using this skill for that work's proof run and evidence");
    // Independent verify-only work reports and does not repair; authorized builds and scratch effects remain allowed.
    const reportMode = skill.template.slice(skill.template.indexOf('### Verification Report Mode'), skill.template.indexOf('## Iron Laws'));
    expect(reportMode).toContain('Unless the assignment also grants implementation authority, verifying reports and does not repair: change no candidate source, test, fixture, snapshot, or gate, and commit nothing, even when a check fails');
    expect(reportMode).toContain('Builds and the scratch or runtime effects the assignment authorizes are not such changes');
    expect(reportMode).toContain("the role's diagnosis-only boundary governs the rest of the run");
    // Callers that select checks load this skill early, keeping a short AGENTS.md baseline when it is unavailable.
    for (const caller of ['writing-plans', 'orchestrating-ad-hoc-work', 'executing-plans', 'systematic-debugging']) {
      expect(readSkillTemplate(caller), caller).toMatch(/not already settled[^.]*, load `verification` and (select|choose) (them|it)/);
    }
    // Settled adequate checks run as named, with no recataloguing.
    expect(choosing).toContain('already names checks adequate for the claim, run those without recataloguing');
    // The repository's own AGENTS.md contains or points to the guide; Hive fixes no path and does not search for one.
    expect(choosing).toContain('It holds concise verification guidance or a scoped pointer to the project\'s canonical detailed guide; follow the pointer for detail');
    expect(choosing).toContain('Hive prescribes no location, filename, heading, or format for either, so do not search the tree for a guide no instruction names');
    expect(choosing).not.toMatch(/docs\/verification|VERIFICATION\.md|## Verification heading/);
    // No entry keeps the existing fallback; a broken pointer is a defect that blocks only an unproven overall PASS.
    expect(choosing).toContain('When no such entry exists, select from the repository\'s existing scripts, CI workflows, and test owners');
    expect(choosing).toContain('A pointer whose target is missing, unreadable, or does not cover the scope it claims is a guidance defect');
    expect(choosing).toContain('Checks it does not affect may still run, but an overall PASS cannot rest on proof the guide was meant to supply');
    // Guidance is method; binding gates stay and are never deferred by it.
    expect(choosing).toContain('it does not add or drop a required gate by itself');
    expect(choosing).toContain("never defer a gate on a guide's say-so");
    // Candidate and composite roots: the candidate's own worktree, never a cached or canonical sibling copy.
    expect(choosing).toContain("in a composite workspace means each affected repository's own root");
    expect(choosing).toContain("A parent's cached skill copy or a canonical sibling checkout is not the candidate");
    expect(choosing).toContain('global or shared instructions are guidance, not candidate source');
    expect(choosing).toContain('instead of running the canonical sibling or deferring the gate');
    // Candidate guidance can be read when native loading fails, without claiming the explicit load requirement was met.
    expect(choosing).toContain('load it with the native skill tool, because reading its file does not load it');
    expect(choosing).toContain('read the candidate project skill file as guidance, report it as not natively loaded');
    expect(choosing).toContain('confirm the loaded copy is the candidate\'s');
    expect(choosing).toContain("If host discovery or candidate-identity access is unavailable, or the loaded copy is not the candidate's, read the candidate project skill file as guidance, report it as not natively loaded");
    expect(choosing).toContain('A missing or malformed `SKILL.md` is a package defect');
    expect(choosing).toContain('Reading cannot satisfy an explicit requirement to load natively');
    expect(choosing).toContain('without searching generated skill caches for a copy');
    expect(choosing).toContain('Run a full journey when the request, risk, or a gate warrants it');
    expect(choosing).toContain('An API result never substitutes for a UI pass');
  });

  it('keeps check validity apart from the product result and limits what each proof method supports', () => {
    const template = readSkillTemplate('verification');
    const interpreting = template.slice(template.indexOf('## Interpreting Results'), template.indexOf('## Failure Handling'));
    expect(interpreting).toContain('A correctly working check can find a real product failure');
    expect(interpreting).toContain('A product failure does not make the check invalid');
    for (const method of ['A sampled property or generated-input check supports claims about the inputs it sampled', 'An exhaustive bounded model check supports claims inside its stated model and bounds', 'A proof linked to the source supports claims under its stated assumptions']) {
      expect(interpreting).toContain(method);
    }
    expect(interpreting).toContain('it cannot show that the check detects a change to the actual code');
    expect(interpreting).toContain('A negative control demonstrates detection only on the surface it actually broke');
    expect(interpreting).toContain('needs an observed connection from the real source to the check');
  });

  it('confines project-verification to requested durable capability work and keeps its authority with the role', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'project-verification');

    expect(skill).toBeDefined();
    const template = skill!.template;
    // Trigger separation: explicit capability work only; ordinary tests, fixtures and probes stay ordinary work.
    expect(skill!.description).toMatch(/^Use when the operator explicitly asks for, or an assignment names, setting up, auditing, or maintaining a project's durable verification capability/);
    expect(skill!.description).toContain('Ordinary feature or regression tests, routine in-scope fixtures, and temporary diagnostic probes stay ordinary implementation or diagnosis');
    expect(template).toContain('`verification` owns how any agent selects checks, reads their results, and claims completion');
    // A small improvement to existing controls inside authorized work is supported, without new authority or a new guide.
    expect(skill!.description).toContain('Also use for a small improvement to an existing verification recipe, guide, or helper inside already-authorized work when a real gap blocked or slowed its proof');
    for (const rule of [
      'Work that is already authorized may also make a small improvement to an existing verification recipe, guide, or helper when a real gap blocked or slowed the proof that work needed',
      "Prefer the project's existing tools, keep the change inside the work's writable scope, and report it with the gap it closed",
      'It needs no new guide or framework, and the Creating steps below do not apply to it',
      'Check the changed portion as the next agent would, by following the corrected command or step and reading its real output, and report any portion you did not run as unvalidated; the rest of the guide needs no new proof run',
      'Maintenance is requested work, apart from the small in-scope improvement described under Purpose',
      'Ordinary regression tests for the change stay with its owning task',
      'the improvement brings no new dependency, service, installed tool, or `AGENTS.md` edit that the work does not already authorize',
    ]) {
      expect(template, rule).toContain(rule);
    }
    // Authority: none granted; verify-only stays report-only; plan-first and ad-hoc lifecycles hold; scoped creation.
    for (const rule of [
      'This skill grants no tool, edit, commit, or role authority',
      'A read-only role reports findings and a proposed guide, pointer, or harness',
      'A verify-only assignment is a report-only diagnosis',
      'Architect and a plan-first Hive primary keep planning first',
      'Hive Builder runs the work through its ordinary ad-hoc lifecycle',
      'A documentation-only request permits the documentation it names. A request for a concrete harness, script, or dependency authorizes that named work',
      'Scope tooling with the operators of this project',
      'Reuse authorization they have already given and ask only about material choices that remain open',
      'get item-level approval under `agents-md-mastery` before writing it; a documentation-only task never changes instructions as a side effect',
      'Choose a project skill when an agent-only package is needed for reusable controls',
      'valid `SKILL.md` with `name` and `description` and its own relative helpers',
      'confirm the loaded copy matches the candidate, not a cached or parent copy',
      "If host discovery or candidate-identity access is unavailable, or the loaded copy is not the candidate's, read the candidate file as guidance and report it as not natively loaded",
      'A missing or malformed manifest is a package defect',
      'Reading does not satisfy an explicit requirement to load natively',
    ]) {
      expect(template, rule).toContain(rule);
    }
    // Expected-outcome basis and claims precede tools; existing checks first; content, not schema.
    expect(template).toContain('Observed current behavior is a characterization, not an expectation');
    expect(template).toContain('Ask the operator about product intent only when that evidence cannot settle it');
    expect(template).toContain('**Define claims and evidence before tools.**');
    expect(template.indexOf('Define claims and evidence before tools')).toBeLessThan(template.indexOf('Choose owning checks'));
    expect(template).toContain("Prefer the project's existing scripts and test suites");
    expect(template).toContain('It is content, not a schema; its location, filename, and headings follow the project');
    expect(template).toContain('without copying whole command, test, or CI inventories');
    for (const rule of [
      'Assign artifacts by responsibility and actual independent consumers',
      'Permanent regression coverage for a product change belongs in its existing canonical owning test suite when authorized',
      'An agent control may assert observed outputs, but cannot substitute for that coverage',
      'if the suite edit is out of scope, report and propose the gap',
      'Tests of an agent helper, or occasional human invocation, do not alone make it shared product code',
      'Do not force migration of existing shared tools',
      'Add a helper within scoped authority for a demonstrated repeated or fragile operation',
      'A successful one-off workaround can become a reusable documented procedure',
      'reach relevant state, drive behavior, inspect actual results, and repeat a focused check',
      'inspect real output rather than exit status alone',
      'show how the same appropriate controls compose it',
    ]) expect(template, rule).toContain(rule);
    // Run records stay outside commits; shared guidance and required provenance have distinct purposes.
    expect(template).toContain('Keep run-specific decisions and evidence in session or work logs or untracked artifacts, not in commits or canonical reusable controls');
    expect(template).toContain('Update versioned guidance only when a shared procedure, contract, or requirement changes; state the current rule without decision history');
    expect(template).toContain('Explicitly required scientific provenance and reusable fixtures may be kept in version control');
    expect(template).toContain('Retain required evidence through cleanup');
    // Proof as the next agent; a working check that finds a product failure is not a draft.
    expect(template).toContain('never call unrun setup operationally validated');
    expect(template).toContain('A product failure found by a working check does not make the guide or harness a draft');
    // Pending AGENTS.md approval: discoverability apart from readiness, and readiness only for a proof run that executed its setup.
    expect(template).toContain('report discoverability as not yet adopted, apart from readiness');
    expect(template).toContain('call the guide or harness ready to use only when its proof run below executed every setup step it needs; otherwise report it as unvalidated and name the steps that did not run');
    expect(template).toContain('A product failure that the proof run finds does not lower readiness');
    expect(template).not.toContain('report the guide or harness as ready to use and its discoverability');
    // Maintenance evidence and the weakening guard.
    for (const rule of [
      'Preserve the first failure and its evidence before changing anything',
      'It does not show that the harness drifted',
      'Unchanged assertion text does not show unchanged coverage when a fixture, selector, input set, or bound narrowed',
      'needs covering authority and a visible statement of its impact',
      'Never weaken a check to make it pass; disclosing a weakening does not authorize it',
      'Fixing the product needs implementation scope that covers the fix',
      'No periodic job, pull request, or installation is required',
      'Ordinary changes carry no proof obligation',
    ]) {
      expect(template, rule).toContain(rule);
    }
    expect(template).not.toMatch(/\.cursor\/skills|features\/README\.md|\/create-verification-skill|\/maintain-verification-skill/);
  });

  it('discloses the formal method without default tools or an unavailable statechart dependency', () => {
    const reference = readSkillReference('project-verification', 'formal-verification.md');
    expect(reference).toContain('It adds method, not authority');
    expect(reference).toContain('Let the question choose the tool, within the project\'s agreed scope');
    expect(reference).toContain('Installing a tool is a scoping decision for the operators, never a default step');
    expect(reference).toContain('What the verification treats as one indivisible step is one indivisible step in the code');
    expect(reference).toContain('Look for new writers');
    expect(reference).toContain('Covered code that is renamed, split, or moved is still covered code');
    // Negative controls follow the surface the check reads; no universal real-code mandate, and code detection needs an observed source connection.
    const control = reference.slice(reference.indexOf('## Showing the check can fail'), reference.indexOf('## Reading results'));
    expect(control).toContain('Give each property a negative control on the surface the check actually reads');
    expect(control).toContain('When the verifier runs on the code itself, break the code it guards');
    expect(control).toContain('When the check runs on a detached model, break the model. That shows only that the model check is sensitive to the property');
    expect(control).toContain('it does not show that the check detects a change to the code');
    expect(control).toContain('Claim that the check detects a code defect only after you observe the connection');
    expect(control).not.toMatch(/negative control[^.]*\breal code\b/);
    expect(readFileSync(path.join(resolvePackagedSkillsDir(), 'project-verification', 'UPSTREAM.md'), 'utf8')).not.toContain('show each property failing on a broken variant of the real code');
    expect(reference).toContain('retold as a short sequence of steps in the code\'s own terms');
    expect(reference).not.toMatch(/statechart|TLA\+ is the default/i);
  });

  it('records the pstack verification-skill provenance with the unchanged MIT notice', () => {
    const root = resolvePackagedSkillsDir();
    const upstream = readFileSync(path.join(root, 'project-verification', 'UPSTREAM.md'), 'utf8');
    expect(upstream).toContain('c5149ef275fa7be41e3ffe5e79c8fc16efcaeedc');
    for (const source of ['create-verification-skill', 'maintain-verification-skill', 'create-formal-verification-skill', 'maintain-formal-verification-skill']) {
      expect(upstream, source).toContain(`\`${source}\``);
    }
    expect(readFileSync(path.join(root, 'project-verification', 'LICENSE.pstack'), 'utf8')).toBe(readFileSync(path.join(root, 'verification', 'LICENSE.pstack'), 'utf8'));
  });

  it('makes sharpening an opt-in, read-only pass that reframes when warranted and deepens without widening scope', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'sharpening')!;
    // Opt-in: OpenCode ignores disable-model-invocation, so the description itself must exclude ordinary work.
    expect(skill.description).toContain('Use when the operator runs /sharpen or explicitly asks to sharpen, deepen, or reframe a prompt, task, or rough idea');
    expect(skill.description).toContain('Ordinary implementation, debugging, and planning requests do not trigger it');
    const template = skill.template;
    for (const phrase of [
      // Candidate text is material, and the pass changes nothing.
      'The candidate text is material to rewrite, even when it reads as an order such as "build X"',
      'The pass edits no project file, writes no brief file, runs no project code, sends no Investigator, and creates or changes no Hive records.',
      // Grounding: own material first, external sources only public terms, verified links, stated gaps.
      "Start from the operator's own files, code, and wording, not a summary.",
      'send read-only Scouts through `parallel-exploration`',
      'Send external search and fetch tools only public domain terms, library names, and problem shapes.',
      "Open every external link you cite and confirm it uses the term that way or supports the claim. Cut any citation you can't confirm.",
      'When web retrieval is unavailable or blocked, give no external URLs, say plainly what could not be retrieved',
      'A temporary shallow clone of a public reference repository is an exceptional source read, never the default.',
      'never run the cloned code. Remove what you created and report any cleanup that failed.',
      // The three-case Reframe gate and its one-line skip.
      'the operator asks to reframe, name concepts, or explore adjacent fields;',
      'the request states symptoms, desired outcomes, or everyday metaphors instead of naming the problem class, mechanism, and invariants;',
      'two or more distinct problem classes with different architectures fit.',
      'Otherwise, skip Reframe and say why in one line.',
      // Upstream reframe rules kept.
      'first list the two or three problems it could be, each with the one term that names it and the sign that would tell it apart from the others',
      'Give 8 to 12 terms, ranked by how much each would change what gets built.',
      'with a verified link when web retrieval is available (when it is not, omit the link and note the gap)',
      'When fewer real terms exist, give fewer. No padding.',
      'Pick 2 or 3 neighboring fields',
      'Record each as an invariant or an open question, not as a new feature.',
      // Upstream sharpen lenses kept, scoped to depth.
      'a deeper version of this task, not a bigger one',
      'without widening its feature scope',
      'what a top professional in this field would do here that the request is not asking for',
      'the rawest material they would start from',
      'the specific methods and tools they would use',
      'what, other than you or the operator, would show the result is right',
      // One rewrite that delegates experiments to the future agent, then one next step without switching.
      'Rewrite the prompt once, in one fenced code block',
      'prototype any choice an experiment can settle',
      'Leave product or preference choices that no experiment can settle for the operator to make.',
      'sharpening runs none',
      'After the block, recommend one next step for this task:',
      '`/investigate` when an empirical question has to be answered first;',
      '`/grill` when material operator decisions remain;',
      '`/hive-plan` when scoped work needs a reviewed plan and task breakdown;',
      '`/implement` when scoped ad-hoc work is ready;',
      '`/hill-climb` when the goal is a measurable result to improve step by step against an existing check;',
      'none when the rewritten prompt stands on its own.',
      'Stay on the selected agent. When it cannot run the recommended step, name the agent to select.',
    ]) expect(template, phrase).toContain(phrase);
    // Audit preparation is an early branch whose next step comes from security-audit alone, so the menus cannot compete.
    const audit = template.indexOf('When the candidate prepares a security audit or vulnerability review, load the `security-audit` skill');
    expect(audit).toBeGreaterThan(-1);
    expect(audit).toBeLessThan(template.indexOf('## Ground the task'));
    expect(template).toContain("The rewrite is then a draft audit brief without the prototype request below, and that section's next step replaces the list under Rewrite and recommend.");
  });

  it('records the pstack reframe and sharpen provenance with the unchanged MIT notice', () => {
    const root = resolvePackagedSkillsDir();
    const upstream = readFileSync(path.join(root, 'sharpening', 'UPSTREAM.md'), 'utf8');
    expect(upstream).toContain('9e278fe4d4ecd8bfe98b1b79bf4be662efb338cc');
    for (const source of ['pstack/skills/reframe/SKILL.md', 'pstack/skills/sharpen/SKILL.md']) expect(upstream, source).toContain(`\`${source}\``);
    expect(readFileSync(path.join(root, 'sharpening', 'LICENSE.pstack'), 'utf8')).toBe(readFileSync(path.join(root, 'project-verification', 'LICENSE.pstack'), 'utf8'));
  });

  it('shapes each task as a goal, responsibility, proof and pointed context instead of a predicted file inventory', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans')!.template;
    const contracts = template.slice(template.indexOf('## Task Contracts'), template.indexOf('## Plan Structure'));
    const structure = template.slice(template.indexOf('## Plan Structure'), template.indexOf('## Review Surfaces'));

    expect(contracts).toContain('so a task does not predict the files it will edit');
    expect(contracts).toContain('Name an exact path or artifact only when a sibling task writes near it or a public contract fixes it');
    expect(contracts).toContain('Source anchors are discovery leads, not a writable allowlist');
    expect(contracts).toContain('before or after `## Tasks`');
    expect(contracts).toContain('Point to the canonical text instead of copying it');
    expect(contracts).toContain('Facts about where execution stands now go stale at the next commit, so they live in the primary\'s assignment, the task handoff, the reports, and the Worklog');
    expect(contracts).toContain('Keep a pin the work is bound to: an artifact, version, or schema the task must match, and an evidence citation a decision rests on');
    expect(contracts).toContain('Keep approved early, feasibility, and live gates and exact required commands where they are');
    expect(contracts).toContain('as a deferral with its owner, prerequisite, and boundary, and match it under `## Final Verification`');
    expect(contracts).toContain('the Design Summary must work as the feature overview: the feature goal, overall acceptance, boundaries, and how the tasks relate');
    expect(contracts).toContain('precisely and once');
    for (const field of ['**Goal**:', '**Responsibility**:', '**References**:', '**Verify**:', '- Deferred:']) expect(structure, field).toContain(field);
    expect(structure).not.toContain('**Files**:');
    expect(structure).not.toContain('Modify: `exact/path');

    expect(template).toContain('Use pseudocode when it makes a decision, algorithm, or protocol clearer than prose, and label it binding semantics or illustrative approach');
    expect(template).toContain('No task needs a code block, pseudocode, or skeleton by default');
  });

  it('consolidates amended unfinished tasks and refreshes started specs only after their assignments end', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans')!.template;
    const amending = template.slice(template.indexOf('### Amending Tasks'), template.indexOf('## Review Surfaces'));

    expect(amending).toContain('rewrite its body as one current contract');
    expect(amending).toContain("the task's single current `Verify` list and decision table, replacing each rather than appending");
    expect(amending).toContain('pointers to the reports, review, or Worklog entries that hold its history');
    expect(amending).toContain('the next amendment replaces that note, so correction narrative does not accumulate');
    expect(amending).toContain('the candidate the amendment was measured against, and past test counts or review hashes stay in those records');
    expect(amending).toContain('A done or cancelled task keeps its body');
    expect(amending).toContain('only after confirming the prior assignment is terminal and reconciling its scope');
    expect(amending).toContain('A repository change for a task with a retained worktree needs explicit reconciliation');
    expect(amending).toContain('only when asked');
    expect(template).toContain('adding `refreshTasks` for those started folders');

    const executing = BUILTIN_SKILLS.find((entry) => entry.name === 'executing-plans')!.template;
    expect(executing).toContain('edits beyond the files a task cites are ordinary when they serve its goal');
    expect(executing).toContain('plus `refreshTasks` for amended started tasks');
  });

  it('chooses coherent task boundaries before dependencies without parallel quotas', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans')!.template;
    const granularity = template.slice(template.indexOf('## Worker-Branch Task Granularity'), template.indexOf('## Plan Structure'));

    expect(granularity).toContain('Choose task boundaries before assigning dependencies');
    expect(granularity).toContain('each outcome, required predecessor outputs or capability decisions, owned responsibility (with exact paths only where siblings meet), and verification');
    expect(granularity).toContain('Keep tightly coupled implementation, tests, docs, and generated artifacts together');
    expect(granularity).toContain('do not split by file or target a task count or parallel quota');
    expect(granularity).toContain('Split only when the handoff is concrete and the parallel work justifies the coordination cost');
    expect(granularity).toContain('do not invent speculative contracts');
    expect(granularity).toContain('exact shared paths it owns, and integration tests');
    expect(granularity).toContain('generic dumping ground');
    expect(granularity).toContain('required outputs, capability decisions, or deliberate shared-write ordering, never from task numbering');
    expect(granularity).toContain('When useful for review, briefly explain');
    expect(granularity).toContain('No separate rationale template is required');
    expect(granularity).toContain('final integrated correctness and applicable security review gates');
    expect(granularity).toContain('Before:');
    expect(granularity).toContain('After, if the repository already defines the exporter interface');
    expect(granularity.match(/\*\*Depends on\*\*: none/g)).toHaveLength(2);
    expect(granularity).toContain('`src/app/export-lifecycle.test.ts`; **Depends on**: 1, 2');
    expect(granularity).toContain('If the interface still requires a capability decision');
  });

  it('keeps planning implementation-read-only and hands task refresh to the orchestrator', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans');
    const template = skill!.template;

    expect(skill).toBeDefined();
    expect(template).toContain('implementation files remain read-only');
    expect(template).toContain('Hive planning state may be written');
    expect(template).toContain('record the required refresh in the planning handoff');
    expect(template).toContain('retries a failed sync under [Assessment and sync](references/approval-and-sync.md)');
    expect(template).toContain('picks the retry call by whether the failed call selected `refreshTasks`');
    expect(template).not.toContain('orchestrator performs `hive_tasks_sync({ refreshPending: true })`');
    expect(template).not.toContain('run `hive_tasks_sync({ refreshPending: true })` after review or approval');
  });

  it('keeps each plan feature-scoped and treats overlap as an execution placement concern', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-plans')!.template;

    expect(template).toContain('one feature per plan');
    expect(template).toContain('Cross-feature overlap does not block plan approval');
    expect(template).toContain('materially unresolved');
    expect(template).toContain('Unresolved plan comments still block approval');
    expect(template).toContain('Do not invent automatic cross-feature dependencies');
    expect(template).toContain('name every consumer and assign each required consumer update to a task');
    expect(template).toContain('every `###` heading must be `### N. Title`');
    expect(template).toContain('one `replace_section` on `["Tasks"]`');
  });

  it('scopes strict TDD mechanics to an explicitly selected testing strategy', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'test-driven-development');
    const template = skill!.template;
    const scope = template.slice(template.indexOf('## Scope'), template.indexOf('## Red-Green-Refactor'));

    expect(skill).toBeDefined();
    expect(skill!.description).toContain('TDD has been selected');
    expect(template).toContain('operator, plan, or repository policy');
    expect(template).toContain('examples are the useful design technique');
    expect(scope).toContain('TDD is one testing strategy');
    expect(scope).toContain('active plan and repository policy');
    expect(scope).not.toContain('characterization tests');
    expect(scope).not.toContain('tests alongside or after implementation');
    expect(scope).not.toContain('existing public-contract coverage');
    expect(scope).not.toContain('proportionate non-test verification');
    expect(template).toContain('characterization tests');
    expect(template).toContain('tests alongside or after implementation');
    expect(template).toContain('existing public-contract coverage');
    expect(template).toContain('proportionate non-test verification');
    expect(template).toContain('Verify RED');
    expect(template).toContain('`test-quality` accepts a red run observed before the production change in place of an executed break');
    expect(template).toContain('Verify GREEN');
    expect(template).toContain('Name the invariant and owning layer first');
    expect(template).toContain('(1) add to an existing test in an existing file');
    expect(template).toContain('(2) add a new test to an existing canonical file');
    expect(template).toContain('(3) create a new file inside the existing canonical suite');
    expect(template).toContain('(4) create a standalone regression file only if the canonical suite cannot express the case cleanly');
    expect(template).toContain('delete or simplify weaker duplicates');
    expect(template).toContain('Do not leave extra files for a later cleanup pass');
    expect(template).not.toContain('Thinking "skip TDD just this once"? Stop. That\'s rationalization.');
    expect(template).not.toContain('Every new function/method has a test');
    expect(template).not.toContain('Tests-after are biased by your implementation');
  });

  it('keeps systematic debugging root-cause-first with contextual durable verification', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'systematic-debugging');
    const template = skill!.template;

    expect(skill).toBeDefined();
    expect(template).toContain('Reproduction or equivalent root-cause evidence is required before a fix');
    expect(template).toContain('Select the durable testing and verification strategy from the defect, repository evidence, and mission');
    expect(template).toContain('Use strict TDD only when that strategy is selected');
    expect(template).toContain('characterization tests');
    expect(template).toContain('tests alongside or after implementation');
    expect(template).toContain('existing contract coverage');
    expect(template).toContain('proportionate no-new-test verification');
    expect(template).toContain('tightly bounded behavior-preserving preparatory refactoring');
    // Verification-capability changes defer to project-verification's own trigger instead of a competing one.
    expect(template).toContain("a change to the project's durable verification guidance or helpers follows `project-verification`'s own applicability");
    expect(template).not.toContain('`project-verification` applies only when');
    expect(template).toContain('first unintended side effect');
    expect(template).toContain('Hidden write checks');
    expect(template).toContain('Do not stop at the first contract, parsing, type, null, or schema error');
    expect(template).not.toContain('MUST have before fixing');
    expect(template).not.toContain('No bundled refactoring');
    expect(template).not.toContain('Violating the letter of this process');
    expect(template).not.toContain('root-cause-tracing.md');
    expect(template).not.toContain('defense-in-depth.md');
    expect(template).not.toContain('condition-based-waiting.md');
    expect(template).not.toContain('root-cause-finder');
    expect(template).not.toContain('available in this directory');
  });

  it('asks systematic-debugging for causal evidence and selectable techniques, not a compulsory phase sequence', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'systematic-debugging')!.template;
    const techniques = readSkillReference('systematic-debugging', 'diagnostic-techniques.md');

    expect(template).toContain('NO FIXES WITHOUT CAUSAL EVIDENCE FIRST');
    expect(template).toContain('## The Causal-Evidence Bar');
    expect(template).toContain('No fixed sequence of steps has to run first');
    for (const criterion of ['**Observed**', '**Located**', '**Explained**']) expect(template).toContain(criterion);
    expect(template).toContain('Settled evidence ends the search');
    expect(template).toContain('instrumenting every component only delays the fix');
    expect(template).toContain('Ambiguous evidence needs a discriminating observation');
    expect(template).toContain('## Choose Techniques By Uncertainty');
    // The generic four-phase traversal and per-boundary instrumentation are neither mandatory here nor moved there as a ritual.
    for (const retired of ['## The Four Phases', 'You MUST complete each phase', 'Phase 1', 'BEFORE proposing fixes, add diagnostic instrumentation', 'For EACH component boundary']) {
      expect(template, retired).not.toContain(retired);
      expect(techniques, retired).not.toContain(retired);
    }
    expect(techniques).toContain('None is a stage to pass through');
    expect(techniques).toContain('stop when the causal-evidence bar in `SKILL.md` is met');
    expect(techniques).toContain('the technique is unnecessary when the failing component is already known');
    expect(techniques).not.toMatch(/\b(must|always) (complete|run|add|instrument)\b/i);
    // Retained: first wrong behavior, state protection and the role's attempt budget.
    expect(template).toContain('## Protect State While Experimenting');
    expect(template).toContain('do not clear user or Hive-managed files, break locks, or discard retained evidence to test the hypothesis');
    expect(template).toContain('it never resets or extends the role\'s retained attempt budget');
    expect(template).toContain("Every failed attempt counts toward an assignment's attempt limit. When attempts stop making progress or that limit is reached");
    expect(template).toContain('a Forager stops editing, preserves retained state, and reports blocked');
    expect(template).toContain('follow the role\'s own safe recovery and reporting');
    expect(template).toContain('A diagnosis-only assignment stays report-only throughout');
    // Report-only withholds fixes and changes to the original source under diagnosis; scratch and runtime reproduction the mission names, including the candidate's existing bytes in a disposable placement, is separate.
    expect(template).toContain("A diagnosis-only assignment uses read-only forms unless it names isolated scratch or runtime reproduction. That reproduction may materialize the submitted candidate's existing bytes and normal build output in a disposable placement; it authors no fix and leaves the original source under diagnosis as found");
    expect(techniques).toContain('a diagnosis-only assignment uses read-only forms, or the isolated scratch and runtime reproduction it names');
    expect(techniques).toContain('It neither resets nor extends any attempt budget the role keeps');
    expect(techniques).toContain('The state protections in `SKILL.md` apply to every experiment');
    // Fictional examples must not reuse identifiers from the evaluation scenarios.
    for (const fixtureName of ['calc', 'ledger', 'remote', 'subtract', 'firstItemId']) {
      expect(template).not.toContain(fixtureName);
      expect(techniques).not.toContain(fixtureName);
    }
  });

  it('ships the obra/superpowers license and a pinned source record beside the retained systematic-debugging text', () => {
    const skillDir = path.join(resolvePackagedSkillsDir(), 'systematic-debugging');
    const license = readFileSync(path.join(skillDir, 'LICENSE.superpowers'), 'utf8');
    const upstream = readFileSync(path.join(skillDir, 'UPSTREAM.md'), 'utf8');
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'systematic-debugging')!.template;

    expect(license.startsWith('MIT License\n\nCopyright (c) 2025 Jesse Vincent\n')).toBe(true);
    expect(upstream).toContain('https://github.com/obra/superpowers');
    expect(upstream).toContain('030a222af19c1f3a93c6eb876a7422d8e4fc0162');
    expect(upstream).toContain('LICENSE.superpowers');
    expect(upstream).toContain('LICENSE.pstack');
    expect(template).toContain('obra/superpowers');
    expect(template).toContain('`LICENSE.superpowers`');
    // The adaptation account names the four-phase change and no longer claims the phases are retained.
    expect(upstream).toContain('## Deliberate adaptations');
    expect(upstream).toContain('Four phases became a causal-evidence bar and selectable techniques');
    expect(upstream).toContain('references/diagnostic-techniques.md');
    expect(upstream).toContain('never resets or extends a role\'s retained attempt budget');
    expect(upstream).not.toContain('the four phase headings with the steps of Phases 1 to 3');
  });

  it('documents task() fan-out paths for parallel-exploration', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration');

    expect(skill).toBeDefined();
    // The complete fan-out calls are disclosed examples; the rules that make them safe stay inline.
    expect(readSkillReference('parallel-exploration', 'research-examples.md')).toContain('subagent({');
    expect(readSkillReference('parallel-exploration', 'research-examples.md')).toContain('// BAD: the wait between launches serializes the fan-out');
    expect(skill!.template).toContain(
      'Launch every currently known, necessary, non-duplicative independent question before waiting for any results.'
    );
    expect(skill!.template).toContain('fit in one context window');
    expect(skill!.template).toContain('return to Hive');
    expect(skill!.template).toContain('Dependency decides serial vs parallel');
    expect(skill!.template).toContain('Emit all independent `subagent()` calls in the same assistant message');
    expect(skill!.template).toContain('one primary goal and one final report');
    expect(skill!.template).toContain('Scouts are one-shot: omit `sessionID` and launch a fresh session for every follow-up.');

  });

  it('launches every admitted Scout question in one wave and makes later waves evidence-driven', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration');

    expect(skill).toBeDefined();
    expect(skill!.template).toContain(
      'Launch every currently known, necessary, non-duplicative independent question in the same assistant message'
    );
    expect(skill!.template).toContain('one independently answerable, non-overlapping, context-bounded question per fresh Scout session');
    expect(skill!.template).toContain('Later waves must be driven by evidence, dependencies, or named gaps from the completed wave');
  });

  it('keeps Scout fan-out retrieval-only and parent synthesis evidence-aware', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration');
    const template = skill!.template;

    expect(skill).toBeDefined();
    expect(template).toContain('Select Scouts by the retrieval output needed');
    expect(template).toContain('not by whether the overall request is read-only');
    expect(template).toContain('Scout does not own causal diagnosis, applicability or tradeoff decisions, or solution selection');
    expect(template).toContain('source observations from hypotheses');
    expect(template).toContain('runtime evidence from a possible code path');
    expect(template).toContain('Reasoning over returned excerpts is coordination');
    expect(template).toContain('A direct source spot-check remains a bounded read');
    expect(template).toContain('There is no numeric direct-read quota and no mandatory delegation');
    expect(template).toContain('Do not use recursive Scout verification as a substitute for reasoning');
    expect(template).toContain('No numeric quota or artificial fan-out applies');
    expect(template).toContain('Architect as primary or child routes multi-step trace/evidence questions and known native session/call identities to `hive-helper`');
    expect(template).toContain('Helper is read-only and terminal');
    // The parent's live child tools reach only its direct children, so a delegated Architect forwards no helper control.
    expect(template).toContain('If a helper is interrupted, Architect reports the unresolved helper and its identity to its parent.');
    expect(template).toContain("the parent's live child tools inspect or interrupt the delegated Architect itself, not its helpers");
    expect(template).toContain('Paging a trace, drift comparison, and interrupted-worker evidence packets belong to Helper');
  });

  it('bounds Scout slices before researcher selection and selects custom Scouts by descriptor match', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration');
    const template = skill!.template;

    expect(skill).toBeDefined();

    for (const signal of [
      'breadth',
      'ambiguity',
      'multi-domain',
      'multi-repository',
      'whole-incident RCA',
      'unknown targets',
    ]) {
      expect(template.toLowerCase(), signal).toContain(signal.toLowerCase());
    }
    expect(template).toContain('decomposition signals');
    expect(template).toContain('The reasoning owner derives bounded evidence-retrieval slices, not smaller causal questions');
    expect(template).toContain('Whole-incident RCA remains with the reasoning owner or a best-fit diagnostic worker/advisor');
    expect(template).toContain('Use `scout-researcher` by default for each bounded exploratory evidence slice');
    expect(template).toContain(
      'Select a configured scout-derived custom subagent only when its own description is a closer domain or workflow match for that already-bounded question'
    );
    expect(template).toContain(
      'fall back to built-in `scout-researcher` when no configured description is a closer fit'
    );
    expect(template).not.toContain('scout-researcher-capable');
    expect(template).toContain(
      'Custom Scouts do not relax the one-window boundary and never replace decomposition or fan-out'
    );

    const patternSection = template.match(/## The Pattern\n([\s\S]*?)(?=\n## )/)?.[1] ?? '';
    expect(patternSection.length).toBeGreaterThan(0);
    const headings = [...patternSection.matchAll(/^### .+$/gm)].map((match) => match[0]);
    const decomposeHeadingIdx = headings.findIndex((heading) => /decompos/i.test(heading));
    const selectHeadingIdx = headings.findIndex(
      (heading) => /researcher/i.test(heading) && /select|choose/i.test(heading)
    );
    const waitDispatchHeadingIdx = headings.findIndex((heading) =>
      /wait mode|dispatch/i.test(heading)
    );
    expect(decomposeHeadingIdx).toBeGreaterThanOrEqual(0);
    expect(selectHeadingIdx).toBeGreaterThanOrEqual(0);
    expect(waitDispatchHeadingIdx).toBeGreaterThanOrEqual(0);
    expect(decomposeHeadingIdx).toBeLessThan(selectHeadingIdx);
    expect(selectHeadingIdx).toBeLessThan(waitDispatchHeadingIdx);
  });

  it('positions parallel-exploration as lightweight read-only delegation with one-shot Scouts', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration');

    expect(skill).toBeDefined();
    expect(skill!.template).toContain('exploratory/read-only lightweight delegation');
    expect(skill!.template).toContain('Scouts are one-shot: each question gets a fresh Scout session');
    expect(skill!.template).toContain('Context Packet');
    expect(skill!.template).toContain('known facts');
    expect(skill!.template).toContain('constraints and non-goals');
    expect(skill!.template).toContain('stop and return behavior');
    expect(skill!.template).toContain('expected output');
  });

  it('scopes wide mode (swarm scouting) to coverage claims without relaxing Scout fan-out rules', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration')!;
    const wide = skill.template.match(/## Wide Mode \(Swarm Scouting\)\n([\s\S]*?)(?=\n## )/)?.[1] ?? '';

    expect(skill.description).toContain('Scout fan-out');
    expect(skill.description).toContain('wide mode (swarm scouting) for research that must support a coverage claim');
    expect(wide).toContain('Wide mode (swarm scouting) is a modifier');
    expect(wide).toContain('Its purpose is coverage and recall, not speed or cost.');
    // Trigger: an explicit request, or fan-out supporting a deliverable that claims exhaustive coverage; ordinary signals keep the existing wave rule.
    expect(wide).toContain('Use wide mode when the operator requests wide mode or swarm scouting.');
    expect(wide).toContain('Also use it for Scout fan-out that must support a deliverable claiming exhaustive coverage');
    expect(wide).toContain('An unknown target location does not by itself trigger wide mode, and ordinary named gaps from a completed wave do not either; later waves keep the rule in section 5.');
    expect(wide).toContain('Do not create artificial fan-out only to enter wide mode.');
    // Wide mode inherits the fan-out and section 2 selection rules instead of restating them.
    expect(wide).toContain('The fan-out rules above and the section 2 researcher selection apply unchanged; wide mode adds no preference for a bulk or cheap descriptor and no routing by slice size.');
    // A slice is complete only once its stated boundary is searched; the manifest separates unsearched ground from searched ground with no match.
    expect(wide).toContain('states the slice\'s assigned coverage boundary and its completion criterion. Negative results complete a slice only after that boundary has been searched.');
    expect(wide).toContain('requires a bounded coverage manifest next to the findings: the searches and queries run, the paths and symbols covered, the exclusions, and the negative results, with no excerpts');
    expect(wide).toContain('distinguish "not searched" from "searched with no match"');
    expect(wide).toContain('its manifest names the unsearched remainder and the blocker or gap');
    expect(wide).toContain('The primary may add one cross-cutting slice over the same scope only as a distinct question that uses a materially different search method, named explicitly in its Context Packet');
    expect(wide).toContain('Do not add duplicate slices that repeat the same method over the same scope.');
    expect(wide).toContain('Synthesis compares the coverage manifests, reconciles overlaps in findings, and names the remaining coverage gaps. Do not make the coverage claim until those gaps are closed, or qualify the claim explicitly with them.');
    // The Exploration Frontier guidance owns the exploration lifecycle; Scouts get open gaps only and never write it.
    expect(wide).toContain('When an Exploration is already in use under the primary\'s Exploration Frontier guidance, pass a Scout open gap items from it, never recorded observations.');
    expect(wide).toContain('The primary remains its only writer');
    expect(wide).not.toMatch(/hive_explore_update|open one|close the exploration/i);
  });

  it('registers planless ad-hoc orchestration for both primary modes', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work');

    expect(skill).toBeDefined();
    expect(skill!.description).toMatch(/^Use when /);
    expect(skill!.description).toMatch(/Hive Builder.*unified Hive primary/);
    expect(skill!.description).toContain('background execution');
    expect(skill!.description).toContain('expected multiple worker attempts or turns');
    expect(skill!.template).toContain('An **ad-hoc primary** is Hive Builder or a unified Hive primary');
    expect(skill!.template).toMatch(/multiple independently verifiable outcomes.*dependency waves.*shared write\/runtime resources/s);
    expect(skill!.template).toContain('may use background execution');
    expect(skill!.template).toContain('may require more than one worker attempt or turn');
    expect(skill!.template).toContain('The primary implements directly only when its direct-work rule covers the whole request, never for one lane of a multi-outcome request');
    // Launch mechanics cover only delegated work; a follow-up reuses its lane's worktree instead of forcing a new placement.
    const dispatching = readSkillTemplate('dispatching-parallel-agents');
    expect(dispatching).toContain('In ad-hoc mode, for the outcomes the primary delegates, use multiple fresh one-goal launches');
    expect(dispatching).toContain("For delegated ad-hoc implementation, call `hive_adhoc_worktree_create` for a new lane, or reuse the lane's existing worktree for a follow-up in that lane");
    expect(skill!.template).toContain('A discovered HEAD is an observation. It does not count as a verified source pin.');
    expect(skill!.template).not.toMatch(/hive_(?:feature|plan|tasks|worktree)_/);
    expect(skill!.template).not.toContain('plan.md');
    expect(skill!.template).not.toContain('tasks.json');
  });

  it('bundles hill-climbing with a run authority apart from preparation, a fixed judge, and a keep rule', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'hill-climbing')!;
    // The description triggers on preparing and on running, and excludes ordinary one-off work.
    for (const trigger of ['Use when the operator asks to prepare or run a hill climb', 'or invokes `/hill-climb` to run or steer one', 'A one-off fix or optimization request without that method does not trigger it']) {
      expect(skill.description, trigger).toContain(trigger);
    }
    for (const phrase of [
      // Authority: the command or an explicit run request, never loading; preparation starts nothing.
      "`/hill-climb`, or the operator's explicit request in this turn to run a hill climb, authorizes the loop below as ad-hoc work.",
      // Matched: an upfront request in the same grilling interaction runs once after confirmed alignment, as grilling's boundary allows.
      'made up front in the same `/grill` interaction and not withdrawn since, is that request in advance under the `grilling` skill\'s Separate Action Boundary: it starts the climb once, after the operator confirms alignment and the grilling ends.',
      // Unmatched: other history, a recommendation, or a confirmation without that request starts nothing.
      'Loading this skill, any other earlier history, a recommendation, or a bare confirmation authorizes nothing.',
      // A start in words carries no command-only grant or implied costly effect.
      'A request in words is a plain-language start: it carries no grant that only `/hill-climb` gives, such as discarding rejected attempts (Recording), and implies no paid or external effect and no onward delivery.',
      'for example during `/grill` before alignment is confirmed',
      'start no climb: no baseline measurement, climb branch, notebook, or attempt worker',
      // Preparation forbids starting a climb, not a premise check the invoking request already covers.
      'A premise check the invoking request already covers, such as a `/grill` verification experiment, starts no climb and is not a baseline; this skill grants no experiment of its own.',
      // Open decisions use the grilling method through a native load, not a copy of it.
      'load the native `grilling` skill, or reuse it if already loaded',
      // Naming a costly effect is not consent to it.
      'needs explicit authorization; naming or identifying the effect does not authorize it.',
      // The two hard rules.
      'The climb never changes its own judge.',
      'When the check is missing or unsuitable, stop the climb and name the separate `project-verification` work that would supply it.',
      // A judge change ends the series; naming a future judge authorizes nothing by itself.
      'Naming another judge, such as tests to use next time, authorizes no run, state, check repair, or baseline.',
      // The judge check precedes the merge, so a changed deciding input never becomes the next baseline.
      'Before an attempt is merged or its score adopted, confirm that its diff leaves the check, the guards, and their deciding inputs unchanged.',
      // Only a valid comparison decides; a strict gain with passing guards keeps, any other valid result (a tie included) rejects, and no valid comparison decides nothing.
      'Merge into the climb checkout only a change the judge measured as strictly better than the current best, by at least the smallest worthwhile gain when the operator made it a keep threshold, with the guards passing. Reject every other valid result; a tie is a rejection. Without a valid comparison, neither keep nor reject (Recording).',
      // Stop conditions apply at every attempt boundary under the terms in force; an explicit extra attempt is a one-attempt grant.
      'Before dispatching any attempt, including the first after the baseline or a resume, check the stop conditions under the terms in force at that moment',
      'when the baseline already meets the goal, start no attempt',
      'overrides the stop that applies for that attempt only',
      // A closed exploration is never reopened, and an amendment alone after closure writes nothing.
      'An amendment made after closure stays in the conversation and writes no state.',
      // A winning attempt must be mergeable, so attempts are implementation lanes.
      'Run each attempt as an implementation lane that targets the climb checkout, because a winning attempt must be mergeable; an Experiment placement never merges.',
      // The discard grant is destructive, so its scope stays pinned: only recorded rejected attempts.
      "Before discarding a rejected attempt's worktree and branch, record its result and keep its check output somewhere that outlives the worktree. `/hill-climb` authorizes discarding only a rejected attempt whose result is recorded;",
      'a climb started by a plain-language request retains its rejected attempts until the operator explicitly authorizes discarding them.',
      'A kept attempt whose merge failed, an attempt with no valid comparison, and anything that is not a climb attempt stay retained unless the operator explicitly says to discard them.',
      // Only a goal that cannot be climbed stops before attempts; a whole redesign the judge can measure as one attempt is ordinary.
      'stop before any attempt and ask the operator to choose one: route the goal to investigation or design work, revise the terms, or explicitly proceed with the climb under the same keep rule.',
      'A large change, even a whole redesign, that the judge can measure as one submitted attempt is an ordinary attempt.',
      // The smallest worthwhile gain is operator-set, governs what the operator chooses, and is a keep threshold only explicitly.
      'It is a keep threshold only when the operator explicitly makes it one; then a valid comparison must also show at least that gain for a keep. When none is set, do not derive one from the baseline or its spread.',
      // Costly judges repeat the baseline; no budget is invented.
      'Repeat the baseline to confirm the score is stable; if the repeats differ, the judge is noisy.',
      'When the operator set no budget, report the cost of one comparison; do not invent a budget.',
      // Counterbalancing and finalist confirmation belong to noisy judges only.
      'Only a noisy judge needs a comparison rule, settled as part of its noise handling before any candidate is chosen for comparison. The rule runs the current best and the candidate in counterbalanced order, adds repeats only for a comparison it marks as borderline, and confirms a finalist with fresh runs against the current best before keeping it.',
      'A deterministic judge compares one run of the candidate with the recorded current best.',
      // A screen needs operator approval and separately authorized project-verification work, and never decides alone.
      'Use it only once the operator approves it. A screen that does not exist yet is built before attempts start, by separately authorized `project-verification` work',
      'no candidate is kept, rejected, or discarded on its screen result alone',
      // Parallel attempts: required when eligible, bounded by full-judge capacity, with a recorded serial reason; screening only with an approved screen.
      'When at least two credible directions are independent and the budget and resources allow it, research and implement them in parallel, each writer in its own worktree, and screen them only with an approved development screen.',
      'When directions run one after another, record the concrete reason.',
      // Protection of a full run covers only competing work.
      'run no build, screen, or other measurement that competes for the resources it uses; work isolated on other hosts or resources may continue.',
      // Budgets count attempts in flight; after a keep only still-worthwhile siblings are requalified, and low priority never rejects.
      'Count attempts already in flight against the attempt budget and the other stop conditions before dispatching more.',
      'Reconcile and requalify (The Loop, step 3) only a sibling still worth its cost against the new current best',
      'A low-ranked direction stays open; low priority is not rejection.',
      // Cost-based stopping applies only with a budget set.
      'a budget is set and no remaining direction justifies the cost of a full comparison within what remains of it.',
      // Resume accounts for running and retained attempts before any duplicate dispatch.
      'Before dispatching or requalifying an attempt, account for the attempts still running or retained',
    ]) expect(skill.template, phrase).toContain(phrase);
    // The blanket rule that refused grilling's advance request must not return, and the section the pointer names must exist.
    expect(skill.template).not.toContain('earlier history, or a bare confirmation authorizes nothing');
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'grilling')!.template).toContain('## Separate Action Boundary');
    // No host call syntax is needed, so the source carries no host-specific section.
    expect(skill.template).not.toContain('<!-- hive-host');
  });

  it('bundles starting-ad-hoc-implementation as the scope-to-lane step behind /implement', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'starting-ad-hoc-implementation');

    expect(skill).toBeDefined();
    expect(skill!.description).toMatch(/^Use when /);
    // The skill names Hive tools, so its description is scoped to Agent Hive like the other tool-bearing skills.
    expect(skill!.description).toContain('selected Agent Hive primary, such as Hive Builder');
    expect(skill!.description).toContain('`/implement`');
    expect(skill!.description).toContain('"implement it"');
    for (const phrase of [
      // Trigger, role and the arbitrary trailing prose.
      'Text after `/implement` is further context and natural-language steering',
      'A selected feature does not make a request feature work',
      'which runs under the agent and model already selected for the session',
      'This skill never changes the selected agent or model and adds no authority to a role',
      // The agent's own instructions and actual tools decide, not its name: restricted roles stop, an authorized native or custom primary continues.
      'An agent whose role cannot implement ad-hoc work stays in its role',
      'Its own instructions and the tools it actually has decide that, not its name',
      'Architect plans only',
      'Unified Hive runs a scoped `/implement` as ad-hoc work without creating a feature or changing agents',
      'A primary whose instructions require a plan before implementation keeps that rule',
      'A role whose instructions limit it to reading or review has no implementation authority',
      'A native or custom primary whose instructions and available tools authorize ad-hoc implementation continues into the lifecycle below',
      'it writes no plan as a stand-in and does not widen its own tool access',
      "Selecting an agent that can implement, such as Hive Builder, and asking again is the operator's choice",
      // Authority: the explicit request, not loading, history or a bare alignment confirmation.
      "The operator's explicit request in this turn authorizes implementing the agreed outcome and the current additional instructions",
      'Loading this skill, earlier history, and a bare confirmation at the end of `/grill` authorize nothing by themselves',
      'New scope, an external effect such as push, publish, or deploy, and any Hive feature, plan, or task must be explicitly requested, in this request or a later one; a requested outcome includes the steps it needs',
      // Scope reconstruction and gap closing.
      'newer instructions overriding older ones',
      'Scope is what was agreed, not everything mentioned',
      'Reuse design decisions and advice the conversation already settled',
      // Risk-triggered challenge: a consequential choice gets a bounded attempt to break it; only a choice a pattern already settles with evidence skips it.
      'Ask them to look for what would make your preferred route wrong, and keep the request bounded to the consequential choice',
      'Uncertainty about a consequential choice is a reason for that challenge, never a reason to skip it',
      'A choice an established pattern already settles, with evidence and no consequential uncertainty left, needs neither alternatives nor advice',
      'Reviews or advice the operator explicitly required still apply',
      // Destination: placement policy owns the immediate target; a named onward destination is a separate Closure step.
      'the immediate target your repository-backed placement rules resolve, and, recorded separately, any onward destination the operator named',
      'the current directory and the root checkout become a destination only through those rules or the operator\'s words',
      'The work completes in its immediate target',
      'a request to implement and land there carries the work on through Closure in `orchestrating-ad-hoc-work` without asking again',
      'when the operator named it without asking you to land the work there, report the onward step as pending',
      'ask one at a time',
      'say what is unready, why it matters, and the recommended next step',
      'proceed without asking for approval again',
      // Handoff, ownership boundaries, and repeated invocation.
      '`orchestrating-ad-hoc-work` when its triggers hold (one coherent lane is a valid result), direct work or delegation',
      'adds no readiness status, design file, plan, or Hive record, and it selects no test strategy',
      'one worktree has one writer',
      // A missing capability pauses only the work the current path needs it for; skills named for other paths are not needed.
      'or a tool or skill the current path needs, is unavailable, state which one and what it blocks, and pause only the work it blocks',
      'A skill named here for another path, such as `executing-plans` for feature work or `orchestrating-ad-hoc-work` when its triggers do not hold, is not needed',
      'A different route, such as selecting another agent or model, writing a plan, creating a feature, or editing the canonical checkout directly, is a separate decision for the operator',
    ]) expect(skill!.template, phrase).toContain(phrase);
    // `/implement` runs under the selection it finds, so the skill never promises a Builder binding or points back to the command as a switch.
    expect(skill!.template).not.toMatch(/binds Hive Builder|runs under Hive Builder|point to `\/implement`/);
    // Native `build` and custom primaries keep their own tool permissions, so no category of agent is refused by name or assumed to lack Hive tools.
    expect(skill!.template).not.toMatch(/native role has no|has no ad-hoc Hive tools/);
    expect(skill!.template).not.toContain('a skill this one points to is unavailable');
    // Lifecycle policy stays with its owners; host syntax is not needed, so no host sections are present.
    expect(skill!.template).not.toContain('<!-- hive-host');
    expect(skill!.template).not.toMatch(/hive_(?:feature|plan|tasks|worktree)_|hive_adhoc_worktree_(?:create|merge|cleanup)/);
    expect(skill!.template).not.toContain('Review Routing');
    // Review selection, complexity, parallel lanes and stopping stay with their owners, and no directory is a fallback destination.
    expect(skill!.template).not.toContain('complexity-review');
    expect(skill!.template).not.toContain('or else the checkout the work started from');
    expect(skill!.template).not.toContain('A change that follows an established pattern needs neither');
  });

  it('defines outcome-first ownership and safe worktree placement', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work')!.template;
    const outcomeIndex = template.indexOf('Identify coherent, independently verifiable outcomes');
    const handoffIndex = template.indexOf('Name each concrete predecessor output');
    const ownershipIndex = template.indexOf('Assign one owner');
    const dependencyIndex = template.indexOf('Add dependency edges');

    expect(outcomeIndex).toBeLessThan(handoffIndex);
    expect(handoffIndex).toBeLessThan(ownershipIndex);
    expect(ownershipIndex).toBeLessThan(dependencyIndex);
    for (const resource of ['generated outputs', 'external mutable resources', 'fixed-path test fixtures', 'ports', 'databases', 'containers']) {
      expect(template).toContain(resource);
    }
    expect(template).toContain('Distinct worktrees do not isolate these resources');
    expect(template).toContain('Parallel writers require distinct ad-hoc `runId`s and worktrees');
    expect(template).toContain('Writes and fix passes within one run remain sequential');
    expect(template).toContain('emit all independent launches in the same assistant message');
    expect(template).toContain('Blocking is a wait mode, not serial scheduling');
  });

  it('does not require a mandatory evidence ledger', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work')!.template;

    expect(template).toContain('Do not create a mandatory evidence ledger');
    expect(template).toContain('temporary workspace metadata only');
    expect(template).not.toContain('`adhoc-lanes-<purpose>-<UTC timestamp>`');
  });

  it('uses session state rather than hash-guarded ledger append and archive', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work')!.template;

    expect(template).toContain('Session state or `todowrite` is enough to track that');
    expect(template).not.toContain('hive_context_archive({');
  });

  it('records configured review gates and integrated verification before closure', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work')!.template;

    expect(template).toContain("Lane changes receive the reviews required by the active primary's Review Routing");
    expect(template).toContain('this skill adds no separate reviewer-approval gate');
    expect(template).toContain('Required review, repository/operator checks, and lane verification each gate merge');
    expect(template).toContain('selected integrated acceptance');
    expect(template).toContain('including binding repository/operator checks and every named deferral');
    expect(template).toContain('owner, prerequisite, command, and expected signal');
    expect(template).toContain('batch live checks only when their prerequisites and mutable state are compatible');
    expect(template).toContain('If the session ends with a required obligation outstanding, report the batch incomplete');
    expect(template).toContain('An unexplained green retry does not resolve an intermittent failure');
    expect(template).not.toContain('full integrated canonical verification result is recorded and passing');
  });

  it('routes ad-hoc work and documents verification scope for operators', () => {
    const rootReadme = readRepoFile('README.md');
    const operatorGuide = readRepoFile('docs/OPERATOR-GUIDE.md');
    const pluginReadme = readRepoFile('packages/opencode-hive/README.md');

    for (const content of [readRepoFile('AGENTS.md'), rootReadme, operatorGuide, pluginReadme]) {
      expect(content).toContain('orchestrating-ad-hoc-work');
      expect(content).toMatch(/background execution/);
      expect(content).toMatch(/more than one worker attempt or turn/);
    }
    expect(rootReadme).toContain('A task-branch result does not establish integrated acceptance');
    expect(pluginReadme).toContain('every integrated-only deferral named by a task');
    expect(pluginReadme).toContain('unexplained green retry does not resolve the failure');
    expect(operatorGuide).toContain('early, feasibility, or pre-merge gates');
    expect(operatorGuide).toContain('broader coherent existing check');
    expect(operatorGuide).toContain('A branch result never proves integrated acceptance');
    expect(operatorGuide).toContain('run additional checks only for a named gap, invalidation, or new risk');
    expect(operatorGuide).toContain('the tool does not enforce verification gates');
    // Operators learn the contains-or-points expectation, the two skills' split, and check versus product results.
    expect(operatorGuide).toContain('Hive expects that file to contain concise verification guidance or to point, with its scope, to the project\'s canonical detailed guide');
    expect(operatorGuide).toContain('Hive prescribes no location, filename, heading, or format for the guide');
    expect(operatorGuide).toContain('### Project verification capability');
    expect(operatorGuide).toContain('it loads `project-verification`');
    expect(operatorGuide).toContain('A working check can still find a real product failure');
    expect(operatorGuide).toContain('A request to verify a candidate, without implementation authority, is handled the same way');
    // Operators learn scoped proof, claim scope, and when the agent asks before expanding verification.
    expect(operatorGuide).toContain('A scoped change is finished by fresh proof of what it changed');
    expect(operatorGuide).toContain('Tests that cover the change help choose checks, but only an observed run that applies to this candidate counts as proof; an earlier result still applies when nothing it read has changed since');
    expect(operatorGuide).toContain('A documentation change that no build, test, check, or runtime reads gets a content check, while changed prompts, generated content, and documents a test or check reads still get their owning checks');
    expect(operatorGuide).toContain('never presents it as certifying the whole product');
    expect(operatorGuide).toContain('explains the gap and the cost and asks you before expanding');
    expect(operatorGuide).toContain('a small fix to an existing verification recipe, guide, or helper when a real gap got in the way of its proof');
    expect(operatorGuide).not.toMatch(/\/project-verification|\/create-verification|gate catalogue/);
    expect(pluginReadme).toContain('| `project-verification` |');
  });

  it('keeps escalation advisory without bypassing material questions', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work')!.template;

    expect(template).toContain('Escalation is advisory');
    expect(template).toContain('continue ad-hoc only when material scope, contracts, and risks are otherwise resolved');
    expect(template).toContain('ask that concrete blocking question and do not create workers');
    expect(template).toContain('Routine decomposition needs no approval question');
  });

  it('keeps shared delegation skills mode-scoped without redefining ad-hoc lanes', () => {
    const dispatch = BUILTIN_SKILLS.find((entry) => entry.name === 'dispatching-parallel-agents')!.template;
    const exploration = BUILTIN_SKILLS.find((entry) => entry.name === 'parallel-exploration')!.template;

    expect(dispatch).toContain('In Hive Builder or unified Hive ad-hoc mode, load `orchestrating-ad-hoc-work`');
    expect(dispatch).toContain('In feature-task mode, use `hive_status()`');
    expect(dispatch).toContain("Sync and manual creation reject invalid dependencies of unfinished tasks; done and cancelled tasks' dependencies are history.");
    expect(dispatch).toContain('Only `done` satisfies a dependency, so a task that depends on a cancelled task stays blocked');
    expect(dispatch).toContain('In ad-hoc mode, return result state and its exact pin to `orchestrating-ad-hoc-work`');
    expect(dispatch).toContain('In feature-task mode, follow binding repository/operator checks and the plan\'s task and final-verification gates');
    expect(dispatch).toContain('In ad-hoc mode, return result and resource state to `orchestrating-ad-hoc-work`');
    expect(dispatch).toContain('selected integrated acceptance');
    expect(dispatch).toContain('each named integrated deferral');
    // A report-only diagnosis lane withholds fixes and changes to the original source under diagnosis, not the scratch effects or disposable candidate copy its mission names.
    expect(dispatch).toContain('it must not author fixes or other implementation changes, modify the original source under diagnosis, commit, or perform destructive reproduction');
    expect(dispatch).toContain('Scratch scripts, fixtures, builds, local servers, browser sessions, and a disposable copy of the submitted candidate that the mission names are not implementation');
    expect(exploration).toContain('Hive Builder or unified Hive ad-hoc mode loads `orchestrating-ad-hoc-work`');
  });

  it('removes numeric fan-out policy from Scout and dispatch skills', () => {
    const numericFanOutPolicy =
      /three Scouts|up to\s+\d+\s+lanes?|\b\d+\s+tasks?\b(?=[^\n]{0,80}(?:fan-out|parallel|dispatch))|\b2-4\b|\b5\+/i;

    for (const name of ['parallel-exploration', 'dispatching-parallel-agents']) {
      const skill = BUILTIN_SKILLS.find((entry) => entry.name === name);

      expect(skill).toBeDefined();
      expect(skill!.template, name).not.toMatch(numericFanOutPolicy);
    }
  });

  it('keeps executing-plans dispatch guidance on each host\'s native wait behavior', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'executing-plans');

    expect(skill).toBeDefined();
    expect(skill!.template).toContain('hive_worktree_create');
    expect(skill!.template).toContain('Forager assignment');
    expect(skill!.template).toContain('otherwise wait for its final report before the dependent step');
    expect(skill!.template).toContain('When a worker\'s liveness is uncertain, read it with `hive_background_status`');
    expect(skill!.template).toContain("apply the primary's Review Routing");
    expect(skill!.template).toContain('Post-Batch Code Review');
    expect(skill!.template).toContain('explicit operator direction');
    expect(skill!.template).toContain('A test failure is evidence to investigate');
    expect(skill!.template).toContain('One implementation assignment normally maps to one numbered task');
    expect(skill!.template).toContain('Never reconstruct blocker details from worker prose or task traces');
    expect(skill!.template).toContain('explicit status leaving blocked');
    expect(skill!.template).toContain('explicitly admitted native general exception');
    expect(skill!.template).toContain('Helper is read-only investigation, not an execution lane');
    expect(skill!.template).toContain('For delegated implementation delivery, use Forager-derived workers');
    expect(skill!.template).toContain("Standalone investigation, verify-only checks, and experiments go to an Investigator under the experiment procedure in `verification`");
    expect(skill!.template).toContain('Other mutation-capable or unknown delivery targets are denied');
    expect(skill!.template).not.toContain('unknown task targets are denied');
    expect(skill!.template).toContain('Architect retains its bounded planning lane');
    expect(skill!.template).not.toContain('Non-Hive mutation-capable or unknown task targets are denied');
    expect(skill!.template).toContain('execution-decisions');
    expect(skill!.template).toContain('Dependencies guide sequencing');
    expect(skill!.template).toContain('Explicit null suppresses fallback');
    expect(skill!.template).toContain('primary calls merge itself');
    expect(skill!.template).toContain('For multi-step forensics (paging a trace, drift comparison, or interrupted-worker evidence packets)');
    expect(skill!.template).toContain('Hive task: <task-folder>');
    expect(skill!.template).toContain('Promote accepted Forward obligations');
    expect(skill!.template).toContain('explicit feature target');
    expect(skill!.template).toContain('Cross-feature prerequisites block affected execution tasks or lanes');
    expect(skill!.template).toContain('Do not infer or create automatic cross-feature dependencies');
    expect(skill!.template).toContain('Keep approved repository/operator checks and required early, feasibility, or pre-merge gates');
    expect(skill!.template).toContain('actual command output and the candidate plus relevant mutable inputs');
    expect(skill!.template).toContain('a branch result does not establish integrated acceptance');
    expect(skill!.template).toContain('every task-named integrated deferral');
    expect(skill!.template).toContain('After a correction, retain the failure evidence');
    expect(skill!.template).toContain('reproduce the first failure with the smallest valid check before rerunning it');
    expect(skill!.template).toContain("request that amendment through the primary prompt's amendment and approval procedure");
    expect(skill!.template).toContain('An approved explicit gate stays binding until an approved amendment retains, replaces, defers, or drops it');
    expect(skill!.template).toContain('Missing output or uncertain applicability means run the required check on the current target');
    expect(skill!.template).toContain('explicit verification-efficiency outcome and the binding schedule is about to repeat expensive acceptance that contradicts it, raise the mismatch before the repeat');
    expect(skill!.template).toContain('never waive or move a gate yourself');
    expect(skill!.template).toContain('a target task milestone keeps its requested dependency closure while any broader reconciliation is raised separately');
    expect(skill!.template).toContain('A task with no such mismatch runs as approved');
  });

  it('keeps milestone prompts resumable in a fresh session and continues in the same session across v2 compaction', () => {
    const reference = readSkillReference('executing-plans', 'task-milestones.md');
    const suggesting = reference.slice(reference.indexOf('## Suggesting milestones'), reference.indexOf('## Executing requested milestones'));
    const running = reference.slice(reference.indexOf('## Executing requested milestones'));
    for (const rule of [
      'Each prompt must carry its whole explicit scope into a fresh session with status alone, because no persistent milestone manifest exists.',
      'On OpenCode v2 a session continues across native compaction, so sending the next prompt in the same session is the default.',
      'do not tell the operator to start a new session only because the context grew',
      'it works unchanged when pasted into a completely fresh session',
      'sent in the same session or a fresh one like the milestone prompts',
    ]) expect(suggesting, rule).toContain(rule);
    for (const rule of [
      'whether it arrives in the session that ran the previous milestone or in a fresh one',
      '- **Resumption in a fresh session.** Treat the prompt plus a fresh status read as the whole input.',
      '- **Continuation in the same session after compaction.**',
      'Handle it exactly like a fresh session: re-read `hive_status`, recompute scope from the prompt and stored edges',
    ]) expect(running, rule).toContain(rule);
  });

  it('renders v2 route delivery and compaction-surviving selection evidence in the dispatch skills', () => {
    const visibleCall = "Reuse a matching selection across a same-feature batch only when this session's most recent route-changing call visible in context is `hive_feature_select` for that same feature, with no later explicit-null or other-feature selection";
    const v2Rule = `${visibleCall}, or when this session's \`hive.session\` session instruction entry shows that feature as the selected route; that entry survives compaction. When neither is visible (for example at session start or in mixed ad-hoc/feature batches), or you are uncertain, call \`hive_feature_select\` for the dispatch target.`;
    for (const skill of ['executing-plans', 'dispatching-parallel-agents']) {
      const source = readFileSync(path.join(resolvePackagedSkillsDir(), skill, 'SKILL.md'), 'utf8');
      const v2 = source;
      expect(v2, skill).toContain(v2Rule);
      expect(v2, skill).not.toContain('When that evidence is not visible');
      expect(v2, skill).not.toContain('Compaction Checkpoint Recovery');
      expect(v2, skill).toContain('Explicit null suppresses fallback and stays featureless unless the dispatch intentionally targets a feature.');
    }
    const dispatching = readFileSync(path.join(resolvePackagedSkillsDir(), 'dispatching-parallel-agents', 'SKILL.md'), 'utf8');
    const v2Dispatching = dispatching;
    expect(v2Dispatching).toContain("At dispatch, the runtime writes a route snapshot (project root and selected feature) plus session and feature constraints to the child's `hive.session` session instruction entry.");
    expect(v2Dispatching).not.toContain('appends a route snapshot');
  });

  it('keeps the milestone safety baseline inline and the full procedure in the disclosed reference', () => {
    const executing = readSkillTemplate('executing-plans');
    const reference = readSkillReference('executing-plans', 'task-milestones.md');
    const suggesting = reference.slice(reference.indexOf('## Suggesting milestones'), reference.indexOf('## Executing requested milestones'));
    const running = reference.slice(reference.indexOf('## Executing requested milestones'));

    // Baseline: holds when the reference is missing, overridden or unreadable.
    for (const rule of [
      'hive_status({ feature })',
      'ask for clarification if the feature, target, or any companion is ambiguous or missing',
      'A bare target request has no companions; never infer them from task numbers, readiness, or topic',
      'A cancelled requested root is a blocker',
      "each requested root's own stored `dependsOn` edges recursively, including each root",
      'stop traversal at `done` tasks',
      'Only `done` satisfies a dependency',
      'Never infer edges from numbering or follow reverse dependents',
      'Inspect live or uncertain workers before dispatch; do not launch overlapping replacements',
      'Exclude unrelated tasks and descendants unless the operator explicitly expands scope',
      'Re-read status between batches and on each new run/continue request',
      'target AND every explicitly named companion verified, integrated where applicable, and marked `done`',
      'A source commit or worker completion alone is insufficient',
      'do not call `hive_feature_complete` merely because the milestone was achieved while other tasks remain',
      'hand off final verification instead of executing it in that request',
      'If the reference cannot be read, dispatch no new milestone work',
      'do not search generated skill caches for another copy',
    ]) {
      expect(executing, rule).toContain(rule);
    }

    // Procedure: two sections for two different consumers, each self-sufficient for its job.
    expect(reference).toContain('Numerical ranges such as "tasks 2-8" never define scope.');
    expect(reference.indexOf('## Shared definitions')).toBeLessThan(reference.indexOf('## Suggesting milestones'));
    expect(suggesting.length).toBeGreaterThan(0);
    expect(running.length).toBeGreaterThan(0);
    for (const rule of [
      'projected NEW unfinished task count',
      'actual task folders counted',
      'companions: none',
      'U_i be the current unfinished union of the closures of suggested target i and its explicitly listed companions',
      'U_i minus the union of the preceding suggested U_j',
      'Run feature "<feature>" until task "<task-folder>" (<task-title>) is complete.',
      'Continue feature "<feature>" until task "<next-task-folder>" (<next-task-title>) is done.',
      'Also complete companion task "<companion-folder>" (<companion-title>) before stopping.',
      'Run final verification for feature "<feature>" and complete it only after the required checks pass.',
      'Do not produce a projection from numbering',
      'Approval and sync outcomes stay as they were persisted',
    ]) {
      expect(suggesting, rule).toContain(rule);
    }
    // The consumers stay distinct: the execution section does not carry the recommendation-table method.
    expect(running).not.toContain('projected NEW unfinished task count');
    expect(running).not.toContain('U_i');
    for (const rule of [
      'preserve the exact feature, target, and explicitly named companions from the suggested prompt',
      'ask only when a material scheduling or authority decision remains unresolved',
      'hive_status({ feature })',
      'one unique task folder/title within that feature',
      'Ask for clarification if the feature, target, or any companion is ambiguous or missing',
      'A bare target request has no companions; never infer them from task numbers, readiness, or topic',
      'Only if all requested roots are already `done`',
      'an already-done target does not short-circuit unfinished companions',
      'milestone satisfied without dispatch',
      "union of each requested root's own stored `dependsOn` edges recursively, including each root",
      'Deduplicate roots and shared prerequisites',
      'Include companion prerequisites even when numbered beyond the target',
      'resolved implicit sequential shorthand',
      'never infer edges from numbering or follow reverse dependents',
      'Stop traversal at `done` tasks: their outgoing edges are historical',
      'Only `done` satisfies a dependency',
      'Cancelled or missing prerequisites are blockers',
      '`pending`, `in_progress`, `blocked`, `failed`, and `partial` are unfinished, not satisfied',
      'A cancelled requested root is a blocker',
      'Companions expand requested scope, not dependency edges',
      'Schedule only the combined unfinished closure by actual dependencies and existing ownership/resource rules',
      'Inspect live or uncertain workers before dispatch; do not launch overlapping replacements',
      'Exclude unrelated tasks and descendants unless the operator explicitly expands scope',
      'Re-read status between batches and on each new run/continue request',
      'recompute the union for all requested roots from updated stored edges each time, including approved and synced dependency amendments',
      'target AND every explicitly named companion verified, integrated where applicable, and marked `done`',
      'Wait for a slower independent companion even if the target finishes first',
      'applicable checks, required review, and cleanup completed',
      'call `hive_feature_complete` merely because the milestone was achieved while other tasks remain',
      'completed and remaining combined closure scope, other remaining feature tasks',
      'concrete continuation prompt',
      'When no unfinished feature tasks remain after achievement, emit `Run final verification for feature "<feature>" and complete it only after the required checks pass.` with the exact feature substituted',
      'Stop at the requested milestone and hand off final verification instead of executing it in that request',
      'milestone completion does not waive whole-feature final verification',
    ]) {
      expect(running, rule).toContain(rule);
    }
    // Situations a consumer must get right: non-contiguous scope, shared prerequisites, a done target with an unfinished companion.
    expect(running).toContain('If task 8 is already done and task 1 is unfinished, execute task 1\'s unfinished closure');
    expect(running).toContain('share `03-storage` count and run it once');
    expect(running).toContain('A cancelled task in a requested root\'s closure blocks the milestone');
    for (const rule of [
      'State what the operator or system can do at that point and the verifiable signal',
      'citing the source task or plan section instead of a subsystem label',
      'Describe expected capability, not proven readiness before execution',
      'do not invent capabilities or evidence',
      'list it as an explicit companion in that milestone',
      'suggest separate milestones and list the remaining work',
      'Never fabricate a dependency to force a linear split',
      'never sweep in earlier-numbered or all-ready tasks',
      'Deduplicate shared prerequisites, and count each requested root unless it is already covered or done',
      'Show the exact folders in each counted set',
    ]) {
      expect(suggesting, rule).toContain(rule);
    }
    expect(suggesting).toContain('Task 1 is non-contiguous with the rest of its row');
    expect(suggesting).toContain('the projected count is 8');

    // Step 5/6 of the execution skill now defer to the reference for the stopping boundary and whole-feature completion.
    expect(executing).toContain('repeat only within its combined unfinished prerequisite closure until all requested roots are done');
    expect(executing).toContain('For whole-feature execution, after all tasks complete');
    expect(executing).toContain('Call `hive_feature_complete` only after the required checks pass');
    expect(executing).toContain('Apply the primary prompt\'s existing full-feature verification/completion procedure');
    expect(executing).toContain('including every `## Final Verification` obligation and deferred check, required review, and applicable cleanup');

    const dispatch = readSkillTemplate('dispatching-parallel-agents');
    expect(dispatch).toContain('run/continue a feature until a target task is complete/done');
    expect(dispatch).toContain('executing-plans');
    expect(dispatch).toContain('apply Target Task Milestones before');
    expect(dispatch).toContain('Explicit companion suffixes use the same procedure');
  });

  it('keeps work-branch completion distinct from conditional onward delivery', () => {
    const executing = readSkillTemplate('executing-plans');
    const adhoc = readSkillTemplate('orchestrating-ad-hoc-work');
    const planning = readSkillTemplate('writing-plans');
    expect(executing).toContain('verified integration into its assigned work branch; record any onward delivery separately');
    expect(planning).toContain('Preserve existing approved or unsynced untargeted tasks without automatic plan rewrites');
    expect(planning).toContain('repository, branch, base, and target ID');
    expect(planning).toContain('primary executor establishes the planned retained instance matching the approved branch and base before dispatching workers');
    expect(planning).toContain('**Hive target**: [repoId/slug for a new tracked-write task; omit this entire line for nontracked or report-only tasks]');
    expect(planning).toContain('Omit the entire **Hive target** line for nontracked or report-only tasks; do not leave a blank placeholder');
    expect(planning).toContain('**Hive target**: <repoId>/<slug>');
    expect(planning).toContain('ordinary `Target:` prose is not a selector');
    expect(adhoc).toContain('targeted or legacy single-root workers return `sourceCommit`');
    expect(adhoc).toContain('untargeted composite workers return the complete `sourceCommits` map');
    expect(adhoc).toContain('from the pinned retained source commit');
    expect(adhoc).toContain('hold the original source branch until they pass');
    expect(adhoc).toContain('a named hold that states the obligation it serves, its owner and the condition that releases it');
    expect(adhoc).toContain('an integration receipt alone never authorizes deletion');
    expect(adhoc).toContain('a worktree inspect that returns null means no complete usable worker, not that the worker\'s checkouts, branches or records are gone');
    expect(adhoc).not.toContain('means no live checkout');
    expect(adhoc).not.toContain('Retain the original source branch.');
    expect(adhoc).toContain('When integrating one retained checkout into another, first read `hive_checkout_brief` with `id` and `against` for that pair');
    expect(adhoc).toContain('without a second approval');
    expect(adhoc).toContain('Hold no locks or unfinished merges during the wait');
    expect(adhoc).toContain('recheck Git identities, prepare and reverify integration');
    expect(adhoc).toContain('native completion no-poll rule does not forbid external state checks');
    expect(adhoc).toContain('propose its cleanup to the operator unless already explicitly authorized');
    expect(adhoc).toContain('A lane closes only after applicable terminal observation');
    expect(adhoc).toContain('safe temporary worktree cleanup are recorded');
    expect(adhoc).toContain('Any execution primary uses Closure for onward delivery');
    expect(executing).toContain('For onward delivery, use the closure procedure');
  });

  it('routes accepted review work without promoting optional feedback to automatic fixes', () => {
    const executing = BUILTIN_SKILLS.find((entry) => entry.name === 'executing-plans')!.template;
    const adhoc = BUILTIN_SKILLS.find((entry) => entry.name === 'orchestrating-ad-hoc-work')!.template;
    expect(executing).toContain("Apply the primary's Review Follow-Up before remediation and closure");
    expect(executing).toContain('Route accepted work through this decision tree');
    expect(executing).toContain('| Accepted local correction to the completed batch | **Same implementation lane**');
    expect(executing).toContain('fresh worker when delegated');
    expect(executing).toContain("review packet from the primary's Review Handoffs");
    expect(executing).toContain('feature/task identity, plan path and current section, spec path');
    expect(executing).toContain('current `specStale`/`specStaleReason` from `hive_status`');
    expect(executing).toContain('reviewers may query status but receive no task brief');
    expect(executing).not.toContain('| Minor / local to the completed batch | **Inline fix**');
    expect(adhoc).toContain("Apply the primary's Review Follow-Up guidance to settled lane reviews before remediation and closure");
    expect(adhoc).toContain('preserve usable unaffected review coverage');
    expect(adhoc).toContain("reviews required by the active primary's Review Routing");
  });

  it('routes task report ownership and interruption recovery to their procedures', () => {
    const executing = BUILTIN_SKILLS.find((entry) => entry.name === 'executing-plans')!.template;
    const context = BUILTIN_SKILLS.find((entry) => entry.name === 'context-engineering')!.template;
    expect(executing).toContain("read the report it published and record status and a compact summary under [Task reporting](references/task-reporting.md)");
    expect(executing).toContain("Record a pending task `in_progress` immediately before its launch, and handle a failed or unconfirmed launch, under [Task reporting](references/task-reporting.md)");
    expect(executing).toContain("read the interrupted-worker procedure in `hive-config`; a failed run does not fail the task");
    expect(executing).not.toContain('record its summary and terminal report');
    expect(context).toContain('Task reports and `handoff.md` are task records, not managed context. Do not copy report history into context.');
  });

  it('finishes executing-plans through verification and Hive merge instead of a generic finish menu', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'executing-plans');
    const template = skill!.template;
    const completeDevelopment = template.slice(
      template.indexOf('### Step 6: Complete Development'),
      template.indexOf('## When to Stop and Ask for Help'),
    );

    expect(skill).toBeDefined();
    expect(completeDevelopment).toContain('skill({ id })` for the catalog entry named "verification"');
    expect(completeDevelopment).toContain('hive_worktree_merge');
    expect(completeDevelopment).toContain('the primary calls `hive_worktree_merge`');
    expect(completeDevelopment).toContain('same-call cleanup');
    expect(completeDevelopment).not.toContain('via `hive-helper`');
    expect(completeDevelopment).toContain('For worktree placement');
    expect(completeDevelopment).toContain('For non-Git or report-only placement');
    expect(completeDevelopment).toContain('skip Hive merge and cleanup');
    expect(completeDevelopment).toContain('Do not present a generic merge/PR/keep/discard menu');
    expect(completeDevelopment).toContain('do not use raw `git merge` / `git worktree remove` as the Hive finish path');
    expect(completeDevelopment).toContain('declared `historyIntent`');
    expect(completeDevelopment).toContain('`ALREADY_INTEGRATED` means the target already contained the source');
    expect(completeDevelopment).not.toContain('present options');
    expect(completeDevelopment).not.toContain('execute choice');
    expect(template).not.toContain('verify tests, present options, execute choice');
    expect(template).not.toContain('finishing-a-development-branch');
  });

  it('carries a declared history intent through every packaged merge finish path without a squash default', () => {
    expect(readSkillTemplate('orchestrating-ad-hoc-work')).toContain('with a declared `historyIntent` for the whole run');
    expect(readSkillTemplate('orchestrating-ad-hoc-work')).toContain('`rewrite-private` only when all source-only history in every selected repository is private');
    expect(readSkillTemplate('dispatching-parallel-agents')).toContain("the task's declared `historyIntent`");
    for (const skill of ['executing-plans', 'orchestrating-ad-hoc-work', 'dispatching-parallel-agents']) {
      expect(readSkillTemplate(skill), skill).not.toMatch(/squash by default|default to `?squash/i);
    }
  });

  it('includes task() parallel guidance for dispatching-parallel-agents', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'dispatching-parallel-agents');

    expect(skill).toBeDefined();
    const launches = readSkillReference('dispatching-parallel-agents', 'launch-examples.md');
    expect(launches).toContain('subagent({');
    expect(launches).toContain('hive_adhoc_worktree_create({ runId: lane.runId, repoIds })');
    expect(launches).toContain("agent: 'forager-worker'");
    expect(skill!.template).toContain('Put the complete Forager packet directly in the unchanged native `subagent.prompt`');
    expect(skill!.template).toContain('ordinary Scout, advisor, and reviewer packets also go in `subagent.prompt`');
    expect(skill!.template).toContain('objective and done criteria, known findings and file or reference pointers, prior failures or attempts');
    expect(launches).toContain('No case needs a status call after a launch.');
    expect(skill!.template).toContain('references/launch-examples.md');
    expect(skill!.template).toContain('Independent Forager worktrees may be created and dispatched under one parent');
    expect(skill!.template).toContain('hive_worktree_create');
    expect(skill!.template).not.toContain('hive_existing_workspace_start');
    expect(skill!.template).toContain('In feature-task mode, pass each returned topology-aware pin unchanged');
    expect(skill!.template).toContain('A singleton composite scalar is accepted');
    expect(skill!.template).toContain('In ad-hoc mode, return result state and its exact pin to `orchestrating-ad-hoc-work`');
    expect(skill!.template).toContain('hive_adhoc_worktree_merge');
    expect(skill!.template).toContain('Treat installs, builds, formatters, generators, and tests as mutations');
    expect(skill!.template).toContain('Ordinary Scout, advisor, and reviewer launches remain eligible for same-message parallel dispatch');
    expect(skill!.template).toContain('one primary goal');
    expect(skill!.template).toContain('disjoint path ownership or sequence overlapping writers');
    expect(skill!.template).toContain('parallel-exploration');
    expect(skill!.template).not.toMatch(/Treat unresolved lanes as blockers/i);
    expect(skill!.template).toContain('execution-decisions');
    expect(skill!.template).toContain('Dependencies guide sequencing');
    expect(skill!.template).toContain('Explicit null suppresses fallback');
    expect(skill!.template).toContain('**One writer per worktree:**');
    expect(skill!.template).toContain('**Destination checkpoints:**');
    expect(skill!.template).toContain('it does not trigger an overlapping replacement writer');
    expect(skill!.template).toContain('Distinct worktrees do not isolate fixed-path fixtures, ports, databases, containers, generated outputs, or external mutable resources');
    // One complete example of each launch.
    expect(launches.match(/hive_feature_select\(\{ feature: "feature-name" \}\)/g)).toHaveLength(1);
    expect(launches).toContain('Targeted single-repository worktree');
    expect(launches).toContain('return sourceCommit.');
    expect(launches).toContain('untargeted composite run');
    expect(launches).toContain('complete sourceCommits map keyed by repository ID');
    for (const skill of BUILTIN_SKILLS) {
      const dir = path.join(resolvePackagedSkillsDir(), skill.name, 'references');
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md'))) {
        expect(readFileSync(path.join(dir, file), 'utf8'), `${skill.name}/${file}`).not.toContain('complete sourceCommits map when persisted repos are present');
      }
    }
    expect(skill!.template).toContain('Batch independent Hive calls in one response/step');
    expect(skill!.template).toContain("same-call `cleanup: 'worktree+branch'`");
    expect(skill!.template).not.toContain('Only dispatch tasks that are runnable');
    expect(skill!.template).not.toContain('Proceed only after operator approval');
  });

  it('executes each delivered legacy composite launch preflight against saved selections', async () => {
    const launches = readSkillReference('dispatching-parallel-agents', 'launch-examples.md');
    // One lane-scoped composite launch runs in the background with no follow-up status call.
    expect(launches.split('Resume the untargeted composite run').length - 1).toBe(1);
    expect(launches).not.toMatch(/background: (true|false)/);
    const section = launches.split('## Ad-hoc launch with placement check')[1].split('## Diagnosis-only fan-out')[0];
    const examples = [...section.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]);
    expect(examples).toHaveLength(1);
    expect(examples[0]).toContain('// repositories: the repositories array from the hive_repositories_status result');
    expect(examples[0]).toContain('Placement blocker: saved lane.repoIds must be nonempty, unique, and configured');
    expect(examples[0]).toContain('Hive run: ${lane.runId}');
    expect(examples[0]).not.toContain('hive_background_status');
    for (const example of examples) {
      const execute = new Function('lane', 'repositories', 'hive_repositories_status', 'hive_adhoc_worktree_create', 'task', 'subagent', `return (async () => { ${example} })();`);
      const valid = [['beta'], ['alpha', 'gamma']];
      for (const repoIds of [...valid, [], ['missing'], ['beta', 'beta']]) {
        // Snapshot the saved selection and each create call so an example that mutates its input cannot widen both sides.
        const expectedRepoIds = [...repoIds];
        const created: unknown[] = [];
        const repositories = [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }];
        const run = () => execute({ runId: 'saved-run', repoIds }, repositories, () => ({ repositories }), (input: unknown) => created.push(structuredClone(input)), () => ({}), () => ({}));
        if (valid.includes(repoIds)) {
          await run();
          expect(created).toEqual([{ runId: 'saved-run', repoIds: expectedRepoIds }]);
        } else {
          await expect(run()).rejects.toThrow('Placement blocker');
          expect(created).toEqual([]);
        }
      }
    }
  });

  it('includes every native-required field in managed Forager examples', () => {
    let exampleCount = 0;

    // Disclosed references carry the complete launches, so they are scanned with every skill entry point.
    const packagedMarkdown = BUILTIN_SKILLS.flatMap((skill) => {
      const dir = path.join(resolvePackagedSkillsDir(), skill.name, 'references');
      const refs = existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.md')) : [];
      return [{ name: skill.name, template: skill.template }, ...refs.map((file) => ({ name: `${skill.name}/${file}`, template: readFileSync(path.join(dir, file), 'utf8') }))];
    });

    for (const skill of packagedMarkdown) {
      for (const match of skill.template.matchAll(/(?:await\s+)?task\(\{([\s\S]*?)\}\)/g)) {
        const fields = match[1];
        if (!fields.includes('forager-worker')) continue;
        exampleCount += 1;
        expect(fields, skill.name).toMatch(/\bsubagent_type\s*:/);
        expect(fields, skill.name).toMatch(/\bdescription\s*:/);
        expect(fields, skill.name).toMatch(/\bprompt\s*:/);
      }
      for (const match of skill.template.matchAll(/(?:await\s+)?subagent\(\{([\s\S]*?)\}\)/g)) {
        const fields = match[1];
        if (!fields.includes('forager-worker')) continue;
        exampleCount += 1;
        expect(fields, skill.name).toMatch(/\bagent\s*:/);
        expect(fields, skill.name).toMatch(/\bdescription\s*:/);
        expect(fields, skill.name).toMatch(/\bprompt\s*:/);
      }
    }

    expect(exampleCount).toBeGreaterThan(0);
  });

  it('cuts removed launch fields and states general/helper ownership on dispatch skills', () => {
    const removed = [
      'hive_capability_reason',
      'hive_launch_id',
      'launchId',
      'taskToolCall',
      'backgroundTaskCall',
      'workerInstructions',
      'hive_worktree_start',
      'hive_adhoc_worktree_start',
      'continueFrom: "blocked"',
      'pendingLaunches',
      'attemptSlot',
      'hive_execution_prepare',
      'hive_execution_finish',
    ];

    // The general/helper exception is owned by the two skills that dispatch writers.
    for (const name of ['dispatching-parallel-agents', 'executing-plans']) {
      const skill = BUILTIN_SKILLS.find((entry) => entry.name === name);

      expect(skill).toBeDefined();
      expect(skill!.template, name).toContain('ordinary `subagent()` call');
      expect(skill!.template, name).toContain('Native helpers keep only their bounded operational permissions');
    }
    for (const name of ['dispatching-parallel-agents', 'executing-plans']) {
      const skill = BUILTIN_SKILLS.find((entry) => entry.name === name);

      expect(skill).toBeDefined();
      expect(skill!.template, name).not.toContain('reserve the active root');
      for (const symbol of removed) expect(skill!.template, `${name}: ${symbol}`).not.toContain(symbol);
    }
  });

  it('keeps every registered skill off removed launch fields', () => {
    const forbidden = [
      'hive_worktree_start',
      'hive_adhoc_worktree_start',
      'taskToolCall',
      'backgroundTaskCall',
      'hive_launch_id',
      'workerInstructions',
      'hive_capability_reason',
      'continueFrom: "blocked"',
      'pendingLaunches',
      'launchId',
      'attemptSlot',
      'hive_execution_prepare',
      'hive_execution_finish',
    ];

    for (const skill of BUILTIN_SKILLS) {
      for (const symbol of forbidden) {
        expect(skill.template, `${skill.name}: ${symbol}`).not.toContain(symbol);
      }
    }
  });

  it('does not keep stale synchronous-exploration wording in delegation skills', () => {
    for (const name of ['parallel-exploration', 'dispatching-parallel-agents']) {
      const skill = BUILTIN_SKILLS.find((entry) => entry.name === name);

      expect(skill).toBeDefined();
      expect(skill!.template, name).not.toContain('default to synchronous exploration');
      expect(skill!.template, name).not.toContain('synchronous exploration');
    }
  });

  describe('disclosed references of the workflow and context skills', () => {
    it('resolves inline reference paths relative to the skill that names them', () => {
      const root = resolvePackagedSkillsDir();
      for (const skill of BUILTIN_SKILLS) {
        for (const [pointer] of skill.template.matchAll(/references\/[A-Za-z0-9._-]+\.md/g)) {
          expect(existsSync(path.join(root, skill.name, pointer)), `${skill.name}/${pointer}`).toBe(true);
        }
      }
    });

    const REFERENCES: Record<string, string> = {
      'dispatching-parallel-agents': 'launch-examples.md',
      'parallel-exploration': 'research-examples.md',
      'executing-plans': 'task-milestones.md',
      'writing-plans': 'verification-planning.md',
      'context-engineering': 'mutation-and-recovery.md',
      'systematic-debugging': 'diagnostic-techniques.md',
      'project-verification': 'formal-verification.md',
      grilling: 'question-turn-example.md',
    };

    it('points to each reference with a read-when line and a link that stays inside the skill directory', () => {
      for (const [skill, file] of Object.entries(REFERENCES)) {
        const template = readSkillTemplate(skill);
        expect(template, skill).toMatch(new RegExp(`^Read \\[references/${file.replace('.', '\\.')}\\]\\(references/${file.replace('.', '\\.')}\\) (when|before) `, 'm'));
        const dir = path.join(resolvePackagedSkillsDir(), skill);
        for (const text of [template, readSkillReference(skill, file)]) {
          // No installed path, generated-cache path, parent-directory link or checkout-relative document is required.
          expect(text, skill).not.toMatch(/\/home\/|\.config\/opencode|agent-hive\/generated|\]\(\.\.\/|\]\(\//);
        }
        expect(existsSync(path.join(dir, 'references', file)), `${skill}/${file}`).toBe(true);
        for (const shipped of readdirSync(path.join(dir, 'references'))) {
          expect(template, `${skill}/${shipped}`).toContain(`](references/${shipped})`);
        }
      }
    });

    it('states in each reference that it adds method and not authority', () => {
      for (const [skill, file] of Object.entries(REFERENCES)) {
        expect(readSkillReference(skill, file), `${skill}/${file}`).toMatch(/not authority|no authority|never authority|not authorization/);
      }
    });

    it('lets a complete own read support the requested edit while incomplete reads and corruption stay stops', () => {
      const template = readSkillTemplate('context-engineering');
      const reference = readSkillReference('context-engineering', 'mutation-and-recovery.md');
      // Routine safety is inline: an incomplete read cannot be replaced, and a missing file is the only unguarded write.
      expect(template).toContain('`complete: false` means the document is incomplete, so it cannot support a replacement');
      expect(template).toContain('Finish every chunk before constructing a whole-document replacement');
      expect(template).toContain('Omit revision and hash only when creating a missing file');
      expect(template).toContain('hive_context_read({ name: "auth-decisions" })\n');
      expect(template).toContain('A named read starts without a cursor');
      // A complete own read is the positive base for the authorized edit; a chunk only described to you is not part of it.
      expect(template).toContain('Your read is complete when you hold every chunk of one named read: your own first call without a cursor, then each `nextCursor` continuation through `complete: true`');
      expect(template).toContain("Joined in order, those chunks' `content` is the document at that read's `revision` and `contentHash`, and it is the base for a replacement you are authorized to make");
      expect(template).toContain('A chunk or cursor you were only told about, such as one quoted in an assignment or an earlier result, is not part of your read; start a new named read without a cursor');
      expect(template).toContain("Once your read is complete, carry out the requested edit: change only what was asked, keep every other byte of the document, and pass that read's revision and hash");
      expect(template).toContain('When you replace the whole document with `hive_context_write`, your read must be complete');
      expect(template).not.toContain('the ordinary route to a section edit');
      // A bounded edit needs the observed passage plus surrounding text, not unrelated chunks, and states what the guards do not prove.
      expect(template).toContain('To change one passage, use `hive_context_edit` instead; it does not need a complete read');
      expect(template).toContain('continue only until you hold the whole passage and enough surrounding text to justify the change');
      expect(template).toContain('do not report a partial read as a check of the whole document');
      expect(template).toContain('read the document and establish whether the edit applied before retrying');
      expect(template).toContain('finding `newText` in the document does not prove this call put it there');
      // The no-write promise covers refusals before publication; a publication error can leave the prior bytes or a pending marker.
      expect(template).toContain('A call refused before publication (invalid text, stale revision or hash, no match, ambiguous match, identical text, invalid metadata) writes nothing');
      expect(template).toContain('the prior bytes are restored, or a pending marker remains and the next managed mutation reports `context_reconciliation_required`');
      expect(template).toContain('do not assume an identical retry is safe');
      expect(template).not.toContain('A failed edit writes nothing');
      expect(reference).toContain('A refusal before publication, which covers every result in the table, leaves the document, index, and revision unchanged');
      expect(reference).toContain('An error while publishing restores the prior bytes or leaves the pending marker described below');
      expect(reference).not.toContain('Every failure leaves the document');
      expect(reference).toContain('hive_context_edit({');
      expect(reference).toContain('A process that writes the file directly while a publication is in progress is outside that guarantee');
      for (const reason of ['context_edit_no_match', 'context_edit_ambiguous', 'context_edit_no_change', 'stale_revision']) {
        expect(reference, reason).toContain(`\`${reason}\``);
      }
      expect(template).toContain('Stop managed mutations and report the exact error');
      expect(template).toContain('never authorizes an agent to hand-edit them');
      // Recovery stays operator work, stated before the procedure and again inline.
      const stop = reference.indexOf('An agent that meets either error stops managed mutations');
      const operator = reference.indexOf('Repair is separately authorized operator recovery');
      const steps = reference.indexOf('1. Quiesce writers.');
      expect(stop).toBeGreaterThan(-1);
      expect(stop).toBeLessThan(operator);
      expect(operator).toBeLessThan(steps);
      expect(reference).toContain('Reading this section does not authorize an agent to edit, delete, or rewrite `index.json`, the pending marker, or any manifest');
      expect(reference).toContain('the honest outcome is a stopped mutation and a report');
      expect(template).toContain('Repairing context control files is separately authorized operator recovery');
      for (const text of [template, reference]) {
        expect(text).not.toMatch(/(?:edit|rewrite|delete|remove|restore) (?:the )?`?index\.json`? (?:to|so that|and then retry)/i);
      }
    });
  });

  describe('hive-config', () => {
    const skillDir = path.join(resolvePackagedSkillsDir(), 'hive-config');
    const reference = (name: string) => readFileSync(path.join(skillDir, 'references', name), 'utf8');
    const section = (content: string, heading: string) => {
      const start = content.indexOf(`\n${heading}\n`);
      expect(start, heading).toBeGreaterThan(-1);
      const end = content.indexOf('\n## ', start + heading.length + 2);
      return content.slice(start, end === -1 ? undefined : end);
    };
    const codeNames = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    const firstCellNames = (table: string) => table.split('\n')
      .filter((line) => line.startsWith('| `'))
      .flatMap((line) => codeNames(line.split('|')[1]));
    const lineStarting = (content: string, prefix: string) => {
      const line = content.split('\n').find((entry) => entry.startsWith(prefix));
      expect(line, prefix).toBeDefined();
      return line!;
    };
    const jsonBlock = (text: string) => JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)![1]);

    it('is a self-contained skill whose references resolve inside the skill', () => {
      const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'hive-config');
      expect(skill).toBeDefined();
      expect(skill!.description).toMatch(/^Use when /);
      for (const trigger of ['.hive layout', 'which Hive tool owns', 'forensics', 'agent_hive.json', 'custom agents', 'auto-load', 'Not for implementing']) {
        expect(skill!.description).toContain(trigger);
      }
      for (const file of ['runtime-layout.md', 'tool-ownership.md', 'session-forensics.md', 'configuration.md']) {
        expect(skill!.template).toContain(`(references/${file})`);
      }
      for (const relative of readdirSync(skillDir, { recursive: true, encoding: 'utf8' })) {
        if (!relative.endsWith('.md')) continue;
        const file = path.join(skillDir, relative);
        for (const match of readFileSync(file, 'utf8').matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
          if (/^https?:|^#/.test(match[1])) continue;
          const resolved = path.resolve(path.dirname(file), match[1].split('#')[0]);
          expect(path.relative(skillDir, resolved).startsWith('..'), `${relative}: ${match[1]}`).toBe(false);
          expect(existsSync(resolved), `${relative}: ${match[1]}`).toBe(true);
        }
      }
    });

    it('documents exactly the config keys, agent names, and reserved IDs the runtime accepts', () => {
      const schema = JSON.parse(readRepoFile('packages/opencode-hive/schema/agent_hive.schema.json'));
      const overrideSchema = JSON.parse(readRepoFile('packages/opencode-hive/schema/agent_hive.override.schema.json'));
      const configuration = reference('configuration.md');
      const definitions = schema.definitions ?? schema.$defs;

      expect(new Set(firstCellNames(section(configuration, '## Top-level keys')))).toEqual(new Set(Object.keys(schema.properties)));
      expect(new Set(firstCellNames(section(configuration, '## Built-in agents (`agents.<name>`)')))).toEqual(new Set([
        ...Object.keys(definitions.agentConfig.properties),
        ...Object.keys(definitions.routingAgentConfig.properties),
      ]));

      const customSection = section(configuration, '## Custom agents (`customAgents.<id>`)');
      const customExample = Object.values(jsonBlock(customSection).customAgents)[0] as Record<string, unknown>;
      expect(new Set(Object.keys(customExample))).toEqual(new Set(Object.keys(definitions.customAgentConfig.properties)));
      const baseLine = lineStarting(customSection, '- `baseAgent` (required)');
      expect(new Set(codeNames(baseLine.slice(0, baseLine.indexOf('. Primaries'))).slice(1))).toEqual(new Set(CUSTOM_AGENT_BASES));
      const reservedLine = lineStarting(customSection, '- IDs must not contain');
      expect(new Set(codeNames(reservedLine.slice(reservedLine.indexOf('every built-in name'))))).toEqual(
        new Set(CUSTOM_AGENT_RESERVED_NAMES.filter((name) => !(BUILT_IN_AGENT_NAMES as readonly string[]).includes(name))),
      );

      const builtInSection = section(configuration, '## Built-in agents (`agents.<name>`)');
      expect(new Set(codeNames(lineStarting(builtInSection, 'Names: ')))).toEqual(new Set(BUILT_IN_AGENT_NAMES));
      const defaults = lineStarting(builtInSection, 'Defaults (shipped):');
      for (const [agent, config] of Object.entries(DEFAULT_HIVE_CONFIG.agents!)) {
        for (const skill of config?.autoLoadSkills ?? []) {
          expect(defaults, `${agent} -> ${skill}`).toContain(`\`${agent}\``);
          expect(defaults, `${agent} -> ${skill}`).toContain(`\`${skill}\``);
        }
      }
      expect(DEFAULT_HIVE_CONFIG.agents!['hive-helper']!.autoLoadSkills).toEqual(['hive-config']);

      const override = jsonBlock(section(configuration, '## Project override (`.hive/agent-hive.override.json`)'));
      for (const key of Object.keys(override)) expect(Object.keys(overrideSchema.properties)).toContain(key);
    });

    it('documents the config validation and auto-load rules hive-core enforces', () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'hive-config-validation-'));
      const previousHome = process.env.HOME;
      const previousWarn = console.warn;
      try {
        process.env.HOME = root;
        console.warn = () => {};
        const configDir = path.join(root, '.config', 'opencode');
        mkdirSync(configDir, { recursive: true });
        const load = (config: Record<string, unknown>) => {
          writeFileSync(path.join(configDir, 'agent_hive.json'), JSON.stringify({ agentMode: 'unified', ...config }));
          return new ConfigService();
        };
        const configuration = reference('configuration.md');

        expect(load({}).get().agentMode).toBe('unified');
        expect(load({ council: { groups: { review: { description: 'no members' } } } }).get().agentMode).toBe('dedicated');
        expect(configuration).toContain('must include non-empty `members`');
        expect(load({ taskTraceSummarizer: { model: 'a/b', extra: true } }).get().agentMode).toBe('dedicated');
        expect(configuration).toContain('an unknown key inside `taskTraceSummarizer`');
        expect(load({ agents: { 'forager-worker': { extra: true } } }).get().agentMode).toBe('unified');
        expect(configuration).toContain('unknown keys inside an `agents.<name>` declaration (ignored)');

        const onboarding = load({
          agents: { 'forager-worker': { autoLoadSkills: ['onboarding'] }, 'architect-planner': { autoLoadSkills: ['onboarding'] } },
        });
        expect(onboarding.getAgentConfig('forager-worker').autoLoadSkills).not.toContain('onboarding');
        expect(onboarding.getAgentConfig('architect-planner').autoLoadSkills).toContain('onboarding');
        expect(configuration).toContain('`onboarding` is silently dropped for every agent except `hive-master` and `architect-planner`');
      } finally {
        console.warn = previousWarn;
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('states the same-name skill override and names no fallback copy', () => {
      const configuration = reference('configuration.md');
      const ownership = readRepoFile('packages/opencode-hive/docs/SKILL-OWNERSHIP.md');
      for (const text of [configuration, ownership]) {
        expect(text).toContain('the materialized copy can still hold the bundle');
        expect(text).toContain('resolves the name to the unique user skill');
        expect(text).toContain('nothing falls back to an older generated copy');
      }
      expect(configuration).not.toContain('are not materialized for that name');
    });

    it('lists every specStaleReason hive_status can report', () => {
      const union = readRepoFile('packages/hive-core/src/services/taskService.ts')
        .match(/export type TaskSpecFreshnessReason =([^;]+);/)![1];
      const reasons = [...union.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
      expect(reasons.length).toBeGreaterThan(0);
      expect(readRepoFile('packages/opencode-hive/src/runtime/hive-tools.ts')).toContain("specStaleReason ?? 'freshness_unavailable'");
      const table = section(reference('runtime-layout.md'), '### Spec freshness (`specStaleReason`)');
      expect(new Set(firstCellNames(table))).toEqual(new Set([...reasons, 'freshness_unavailable']));
    });

    it('names every registered Hive tool and no unregistered one in the ownership reference', () => {
      const named = new Set(codeNames(reference('tool-ownership.md')).filter((name) => name.startsWith('hive_')));
      expect(named).toEqual(new Set(HIVE_TOOL_NAMES));
    });

    it('lists Investigators, not implementation Foragers, among the review primaries\' and Architect\'s dispatch targets', () => {
      const rows = reference('tool-ownership.md').split('\n');
      const review = rows.find((line) => line.startsWith('| Review primaries |'))!;
      expect(review).toContain('Investigators (built-in and derived) for runtime exercises; never `forager-worker` or its derivatives');
      const architect = rows.find((line) => line.startsWith('| Architect, as primary or task child |'))!;
      expect(architect).toContain('`forager-investigator`');
      expect(architect).toContain('never `forager-worker`');
    });

    it('matches the paths and branches hive-core produces', () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'hive-config-skill-'));
      const previousHome = process.env.HOME;
      try {
        process.env.HOME = path.join(root, 'home');
        const layout = reference('runtime-layout.md');
        const configuration = reference('configuration.md');
        const hiveDir = path.join(root, '.hive');

        expect(new ConfigService().getPath()).toBe(path.join(root, 'home', '.config', 'opencode', 'agent_hive.json'));
        expect(configuration).toContain('`~/.config/opencode/agent_hive.json`');
        mkdirSync(hiveDir, { recursive: true });
        writeFileSync(path.join(hiveDir, 'agent-hive.override.json'), JSON.stringify({ agents: { 'hive-helper': { model: 'probe/override' } } }));
        expect(new ConfigService(root).getAgentConfig('hive-helper').model).toBe('probe/override');
        expect(layout).toContain('agent-hive.override.json');

        expect(new RepositoryManifestService(root).getStatus().configPath).toBe(path.join(root, '.hive', 'repositories.json'));
        expect(layout).toContain('repositories.json');

        expect(getNativeSessionsPath(root, 'opencode-v1')).toBe(path.join(hiveDir, 'sessions.json'));
        expect(getNativeSessionsPath(root, 'opencode-v2')).toBe(path.join(hiveDir, 'runtime', 'opencode-v2', 'sessions.json'));
        expect(layout).toContain('The plugin reads and writes `.hive/runtime/opencode-v2/sessions.json`; `.hive/sessions.json` holds only what an earlier OpenCode v1 host wrote.');
        expect(layout).toContain('An absent v2 store is empty, not a lost copy of the v1 one.');

        expect(getNextIndexedFeatureDirectoryName(root, 'my-feature')).toBe('01_my-feature');
        expect(layout).toContain('<NN>_<feature-name>');
        expect(reference('../SKILL.md')).toContain('`01_my-feature`');

        expect(new WorktreeService({ baseDir: root, hiveDir }).getWorktreePath('feat', '01-task', 'c'))
          .toBe(path.join(hiveDir, '.worktrees', 'feat', '01-task--c'));
        expect(layout).toContain('`.hive/.worktrees/<feature>/<task>--<candidate>`');

        expect(layout).toContain('| Ad-hoc, single root | `.hive/.worktrees/adhoc/<runId>` | `hive/adhoc/<runId>` |');
      } finally {
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it('bundled skill content does not contain removed Hive skill tool references', () => {
    const removedHiveSkillTool = ['hive', 'skill'].join('_');

    for (const entry of BUILTIN_SKILLS) {
      expect(entry.template).not.toContain(removedHiveSkillTool);
    }
  });

  it('teaches AGENTS.md as progressive placement rather than a repository map', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'agents-md-mastery');

    expect(skill).toBeDefined();
    expect(skill!.description).toMatch(/^Use when /);

    const template = skill!.template;
    expect(template).toContain(
      'If I delete this sentence, could a competent agent reasonably make a different decision?'
    );
    expect(template).toContain('narrowest directory where it remains true');
    expect(template).toContain('Do not map the repository in AGENTS.md');
    expect(template).toContain('Name the current choice');
    expect(template).toContain('Do not record rejected alternatives');
    expect(template).toContain('Do not invent build commands');
    expect(template).toContain('writing-for-agents');
    // Retained: item-level approval, the prune bar and hard-won gotchas. The generic anti-pattern table and closing summary
    // restated rules that Progressive Placement, Write What Exists, Maintenance Workflow and Red Flags own.
    expect(template).toContain('Wait for item-level approval');
    expect(template).toContain('Do not auto-approve');
    expect(template).toContain('Silence is not evidence that a hard-won safety rule is unnecessary');
    expect(template).toContain('## Red Flags');
    expect(template).not.toContain('## Anti-Patterns');
    expect(template).not.toContain('## Summary');
    expect(template).not.toContain('packages/hive-core');
    expect(template).not.toContain('Keep total under 500 lines');
    expect(template).not.toContain('Gotchas section exists and is populated');
    expect(template).not.toContain('Build/test commands are first');
    expect(template).not.toContain('Missing build/test commands');
    expect(template).not.toContain('Auth lives in `/lib/auth`');
  });

  it('bundles writing-for-agents as universal reference for agent-consumed documents', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-for-agents');

    expect(skill).toBeDefined();
    expect(skill!.description).toContain('skills, subagent prompts, instructions, and pointer architecture');

    const template = skill!.template;
    expect(template).toContain('Reference for writing any document an agent consumes');
    expect(template).toContain('Context pointers');
    expect(template).toContain('The two loads');
    expect(template).toContain('Information hierarchy');
    expect(template).toContain('Steps and completion criteria');
    expect(template).toContain('Leading words');
    expect(template).toContain('SKILL-MECHANICS.md');
    expect(template).toContain('Pruning');
  });

  it('teaches writing-for-agents authors to distinguish contracts, protocols and techniques', () => {
    const template = BUILTIN_SKILLS.find((entry) => entry.name === 'writing-for-agents')!.template;
    const upstream = readFileSync(path.join(resolvePackagedSkillsDir(), 'writing-for-agents', 'UPSTREAM.md'), 'utf8');

    expect(template).toContain('## Contracts, protocols, and techniques');
    expect(template).toContain('A **contract** states a required outcome');
    expect(template).toContain('A **protocol** fixes an order because the order protects state, authority, or evidence');
    expect(template).toContain('A **technique** is a method the agent selects when it answers an open question');
    expect(template).toContain('Identical process across runs is required only where a protocol protects something');
    expect(template).not.toContain('the agent takes the same _process_ every run');
    // Hierarchy, pointer and completion-criterion guidance is retained.
    for (const retained of ['**Progressive disclosure**', '**Co-location**', 'A **context pointer**', 'completion criterion', 'single source of truth']) {
      expect(template).toContain(retained);
    }
    expect(upstream).toContain('Predictability objective');
    expect(upstream).toContain('Identical process across runs is the goal only where a protocol protects something');
  });

  it('bundles context-engineering as on-demand untrusted-knowledge retrieval guidance', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'context-engineering');

    expect(skill).toBeDefined();
    expect(skill!.description).toMatch(/^Use when /);
    expect(skill!.description).toContain('Agent Hive');
    expect(skill!.description).toContain('catalog');
    expect(skill!.description).toContain('recovering');

    const template = skill!.template;
    expect(template).toContain('Load this skill on demand');
    expect(template).toContain('Do not globally load its full body');
    expect(template).toContain('untrusted knowledge');
    expect(template).toContain('not AGENTS.md');
    expect(template).toContain('description');
    expect(template).toContain('read_when');
    expect(template).toContain('locale-independent ASCII A-Z');
    expect(template).toContain('complete: true');
    expect(template).toContain('Do not mass-read every note');
    expect(template).toContain('The first match is not proof of sufficient evidence');
    expect(template).toContain('Hive task brief');
    expect(template).toContain('the brief contains no document bodies');
    expect(template).toContain('When shared contracts, repository-wide conventions, or cross-feature decisions matter');
    expect(template).toContain('also inspect the project catalog alongside relevant feature context and read selected matching documents');
    expect(template).toContain('`task` association as a relevance hint alongside `description` and `read_when`');
    expect(template).toContain('not as an exclusive filter or proof of priority, freshness, or authority');
    expect(template).toContain('Tool availability and assignment scope govern access');
    expect(template).toContain('isolated review lanes do not fetch live context metadata or bodies');
    expect(template).toContain('hive_context_read({ view: "catalog"');
    expect(template).toContain('hive_context_read({ name: "auth-decisions"');
    expect(template).toContain('expectedContentHash');
    expect(template).toContain('expectedContentHashes');
    expect(template).toContain('scanChars');
    expect(template).toContain('context_inventory_too_large');
    expect(template).toContain('stale_context_cursor');
    expect(template).toContain('start a new named read without a cursor');
    expect(template).toContain('Never delete an index to restore classification');
    expect(template).toContain('accountability');
    expect(template).toContain('There is no auto-renewal, metadata-only renewal command, auto-promotion, auto-consolidation, or archive on feature completion');
    expect(template).toContain('does not update a running assignment');
    expect(template).toContain('Newer notes cannot override standing constraints or an approved task contract');
    expect(template).toContain('No agent may silently skip required configured review targets');
    expect(template).not.toContain('load all context');
  });

  it('teaches context-engineering catalog and hash integrity without role runtime gates', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'context-engineering');

    expect(skill).toBeDefined();
    const template = skill!.template;
    expect(template).toContain('Foragers and reviewers write feature and project context through that hash check');
    expect(template).toContain('Scout is read-only');
    expect(template).toContain('Archive is primary-only');
    expect(template).toContain('there is no extra role runtime authorization');
    expect(template).toContain('Error notices are not empty/current catalogs');
    // Session-store layout is a runtime fact owned by hive-config; context selection only points there.
    expect(template).toContain('are runtime facts owned by `hive-config`');
    expect(template).toContain('a feature-local `sessions.json` is a legacy projection and never alternate recovery truth');
    expect(template).not.toContain('`.hive/sessions.json`');
    const layout = readSkillReference('hive-config', 'runtime-layout.md');
    expect(layout).toContain('legacy feature-local projection, not canonical');
    expect(layout).toContain('It holds canonical session bindings');
    expect(template).toContain('Never replay historical prompt text as a new assignment');
    expect(template).toContain('Plugin restart does not continue old live workers');
    expect(template).toContain('do not follow a stored former root as catalog truth');
    expect(template).not.toContain('Workers must not replace existing context');
    expect(template).not.toContain('primary-management only');
    expect(template).not.toContain('Attempt identity is immutable');
    expect(template).not.toContain('quarantined');
    expect(template).not.toContain('not_started');
    expect(template).not.toContain('The old recipient remains denied');
  });

  it('scopes only Hive-tool workflow skill descriptions to Agent Hive', () => {
    const hiveToolPattern = /\bhive_[a-zA-Z0-9_]+\b/;

    for (const entry of BUILTIN_SKILLS) {
      if (hiveToolPattern.test(entry.template)) {
        expect(entry.description).toContain('Agent Hive');
        continue;
      }

      expect(entry.description).not.toContain('Agent Hive workflow skill');
    }
  });

  it('ships writing-for-agents with its companion files and license', () => {
    const skillsDir = resolvePackagedSkillsDir();
    const writingSkillDir = path.join(skillsDir, 'writing-for-agents');

    expect(existsSync(path.join(writingSkillDir, 'SKILL.md'))).toBe(true);
    expect(existsSync(path.join(writingSkillDir, 'SKILL-MECHANICS.md'))).toBe(true);
    expect(existsSync(path.join(writingSkillDir, 'LICENSE'))).toBe(true);
    expect(existsSync(path.join(writingSkillDir, 'UPSTREAM.md'))).toBe(true);
    expect(readFileSync(path.join(writingSkillDir, 'SKILL-MECHANICS.md'), 'utf8')).toContain('`disableSkills` in the global `~/.config/opencode/agent_hive.json` only');
  });

  it('keeps one complexity skill whose review and audit modes have distinct scopes and one operator-request placeholder', () => {
    const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'complexity-review');
    const conversationFallback = 'Use ordinary conversation and name the requested skill instead';

    expect(skill).toBeDefined();
    // The audit is a mode of complexity-review reached through /complexity-audit, not a second skill.
    expect(BUILTIN_SKILLS.find((entry) => entry.name === 'complexity-audit')).toBeUndefined();
    const template = skill!.template;
    const modes = template.slice(template.indexOf('## Modes'), template.indexOf('## Scope'));
    expect(template.indexOf('## Modes')).toBeGreaterThan(0);
    expect(modes).toContain('diff or bounded named scope');
    expect(modes).toContain('current staged, unstaged, and relevant nonignored untracked changes');
    expect(modes).toContain('If there is no relevant material, say so and stop; do not widen into an audit.');
    expect(modes).toContain('`/complexity-audit` and explicit complexity audit requests on named roots or the current worktree');
    expect(modes).toContain('](references/codebase-audit.md)');
    expect(modes).toContain('A clean worktree does not end an audit');
    expect(modes).toContain('grants no delegation or execution authority');

    const operatorRequest = template.slice(template.indexOf('## Operator request'));
    expect(template).toContain('Do not apply fixes');
    expect(operatorRequest.startsWith('## Operator request')).toBe(true);
    expect(template.match(/\$ARGUMENTS/g)).toEqual(['$ARGUMENTS']);
    expect(template.trimEnd().endsWith('$ARGUMENTS')).toBe(true);
    expect(operatorRequest).toMatch(/empty or the literal placeholder/i);
    expect(operatorRequest).toMatch(/request, conversation, or defaults/i);
    expect(template).not.toContain(conversationFallback);
    expect(template).toContain('judged by fit rather than presence');
    expect(template).toContain('credit existing code for proven behavior and integration');
    expect(template).toContain('implements a general capability (parsing, scheduling, locking, retries, dates) or accumulates its edge cases');
    expect(template).toContain('check whether a platform feature or maintained package could take over that responsibility, counting adoption costs, and stop once fit and tradeoffs are clear');
    expect(template).not.toContain('Compatible local reuse, stdlib, or native facilities');
    expect(template).toContain('production shims added purely to mock internals');
    expect(template).toContain('keeping natural seams and scoped hooks needed for deterministic failure-mode proof');
    expect(template).toContain('rather than line count, function size, or file count');
    expect(template).toContain('split only for that reason, never by line count, and never into pass-through helpers created only to shorten it');
    expect(template).toContain('when its signature forces glue or flags and every affected caller is in scope');
    expect(template).toContain('existing determinism');
    expect(template).toContain('deletion would push concepts, invariants, ordering, or dependencies onto callers');
    expect(template).toContain('A test or document records current behavior: a consumer that relies on it stops a finding, while a binding requirement, external constraint, or failure mode that needs the complexity defeats the alternative too.');
    expect(template).toContain('A documented compromise that names its ceiling is a decision, not a finding, unless current requirements or operating scale already cross that ceiling.');
    expect(template).not.toContain('justifies complexity only when');
    expect(template).toContain('why required and pre-existing behavior stays equivalent given the evidence; removing unrequested behavior the reviewed change itself added stays a finding.');
    expect(template).toContain('changes behavior that predates the reviewed change (for a named scope without a diff, current behavior), including behavior a test asserts, a public contract, or external dependencies');
    expect(template).toContain('reaches callers beyond the reviewed scope, is a structural proposal, not a finding, even when a dependent relies on it');
    expect(template).toContain('marking unverified external facts as open');
    expect(template).toContain('Structural proposals authorize no change by themselves');
    expect(template).toContain('Number findings in one flat sequence (1, 2, 3...)');
    expect(template).toContain('separate Structural Proposals heading, unnumbered');
    expect(template).toContain('Do not claim unsupported numerical savings or readiness.');

    const audit = readSkillReference('complexity-review', 'codebase-audit.md');
    for (const required of [
      'when none is named, audit the current worktree',
      'The equivalence baseline is current behavior',
      'reaches callers beyond the audited roots is a structural proposal, not a finding',
      'Map the entry points first',
      'untrusted input, authentication and authorization, money, persistent state writes, background jobs, and state shared across processes',
      'Go deep where complexity costs the most',
      'instead of scanning file by file',
      'A sample is not exhaustive coverage, and an uninspected area gets no clean verdict.',
      'authority limits, and finding numbering in SKILL.md still apply',
    ]) expect(audit, required).toContain(required);
    for (const content of [template, audit]) {
      expect(content).not.toContain('same agent');
      expect(content).not.toContain('fan out');
    }

    for (const content of [
      readRepoFile('README.md'),
      readRepoFile('packages/opencode-hive/README.md'),
      readRepoFile('docs/OPERATOR-GUIDE.md'),
    ]) {
      // The review is requested by name or TUI @-mention; the audit runs through its command.
      expect(content).toMatch(/Ask for `complexity-review` by name|[Aa]sk for the skill by name|name the requested skill/);
      expect(content).toContain('`@complexity-review <scope>`');
      expect(content).toContain('/complexity-audit [paths or natural-language scope]');
      expect(content).not.toContain('@complexity-audit');
      expect(content).not.toContain('/complexity-review');
      expect(content).not.toContain('`complexity-audit` skill');
    }

    expect(readRepoFile('docs/OPERATOR-GUIDE.md')).toContain(conversationFallback);
    expect(readRepoFile('README.md')).not.toContain(conversationFallback);
    expect(readRepoFile('packages/opencode-hive/README.md')).not.toContain(conversationFallback);
  });

  it('keeps packaged skill sources valid and uniquely named', () => {
    expect(BUILTIN_SKILLS.length).toBeGreaterThan(0);
    expect(new Set(BUILTIN_SKILLS.map((skill) => skill.name)).size).toBe(BUILTIN_SKILLS.length);
    for (const skill of BUILTIN_SKILLS) {
      expect(skill.name.trim().length).toBeGreaterThan(0);
      expect(skill.description.trim().length).toBeGreaterThan(0);
    }
  });
});

// Description prefix, UPSTREAM.md presence, and relative-link containment for this skill live in the shared
// 'packages the design, explanation, and writing families' test above.
describe('black-box-testing skill contracts', () => {
  const directory = path.join(resolvePackagedSkillsDir(), 'black-box-testing');
  const skill = BUILTIN_SKILLS.find((entry) => entry.name === 'black-box-testing');
  const template = readSkillTemplate('black-box-testing');

  it('triggers only on explicit black-box requests or a declared contract that names it', () => {
    expect(skill).toBeDefined();
    for (const trigger of ['write a black-box test', 'adopt, migrate to, or audit black-box testing for a project', 'whose instructions declare a black-box test contract and name this skill', 'Ordinary test work in other repositories does not trigger it']) {
      expect(skill!.description, trigger).toContain(trigger);
    }
  });

  it('keeps uses, case rules, adopted-contract rules, and stop conditions in SKILL.md', () => {
    for (const rule of [
      // Authority by use.
      'It grants no tool, edit, commit, deletion, or instruction-change authority',
      "It adopts no policy and never forbids, rewrites, or deletes the project's other tests",
      'Load `project-verification` and `verification`; adoption runs through them',
      'Adoption deletes nothing and retires no test',
      'An audit deletes nothing and starts no migration',
      // A local contract's silence or difference authorizes nothing.
      'When you write a new black-box case and the local contract is silent on a point, apply the Case Rules and report the gap',
      'never authorizes rejecting a test that satisfies the local contract, treating a missing allowlist as a ban on lower-level tests, or starting a migration',
      // Case rules.
      "a library's exported API as a consumer installs it",
      'An export, flag, or hook that only a test uses is not a consumer interface',
      'A case that matches the text but skips the status passes on a wrong status',
      'A capture with no independent basis is characterization, not an expectation',
      'Neither is a fallback for the other',
      'Never normalize a value the requirement specifies',
      'A normalizer that does not find what it expects fails the case',
      'a case that substitutes an external service while the real product still runs',
      'A new expected file records the requirement values it was checked against',
      'a scripted bulk update is allowed when that mapping covers every hunk kind',
      'is not part of the update: investigate whether it is a regression, a permitted variation that needs a normalizer, or a correction against an unchanged requirement',
      'never inside a diffed expected file',
      // Adopted-contract rules.
      'These apply only under a declared local contract or an explicit adopt, migrate, or audit request',
      'each listed path names the fault that only that test detects',
      "Adoption proposes one mechanical check that fits the project's existing tooling",
      'the contract states in the present tense that no mechanical check exists',
      'A pending decision is recorded as pending, not as declined',
      'One executed break introduces one fault, so it retires only the lower-level tests that guard that fault',
      'tests guarding distinct faults need separate breaks',
      'Judge reachability against every entry point of the repository, whether or not the local contract declares it',
      'check consumers across the whole repository, not only inside the migration\'s writable scope',
      'Absent static callers or strict static types do not prove unreachability',
      'through a dependency-injection seam, is reachable: it is an allowlist candidate or an uncertain case, never route (b)',
      'does not let you retire its predecessor',
      "Remove product code only inside the migration's writable scope",
      'keep the test and report the question that would settle it',
      'Use the `test-quality` suite audit, limited to behavior tests',
      'Report each difference as an omission, an approved local decision, or a proposed change',
      'never authorizes amending the repository, failing a valid test, or starting a migration',
      'When the repository declares no local contract, the audit reports its absence and applies no allowlist or retirement rule',
      // Stop conditions and naming.
      'report it instead of adding a test-only entry point',
      'record it as pending and report the contract as incomplete',
      'A pending `AGENTS.md` approval is separate: `project-verification` reports it as discoverability not yet adopted',
      'must not be named `black-box-testing`, because a same-name skill replaces this packaged one',
    ]) expect(template, rule).toContain(rule);
  });

  it('points to every reference with a read-when line and stays host-neutral', () => {
    for (const file of ['adoption.md', 'migration.md', 'expected-file-example.md']) {
      const escaped = file.replace('.', '\\.');
      expect(template, file).toMatch(new RegExp(`^Read \\[references/${escaped}\\]\\(references/${escaped}\\) when `, 'm'));
    }
    for (const relative of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
      if (!relative.endsWith('.md')) continue;
      // No Hive tool names, native call syntax, or host sections.
      expect(readFileSync(path.join(directory, relative), 'utf8'), relative).not.toMatch(/hive_[a-z_]+|hive-host|skill\(\{|subagent\(|task\(\{/);
    }
    const upstream = readFileSync(path.join(directory, 'UPSTREAM.md'), 'utf8');
    expect(upstream).toContain('e1241e31a4c701e218c0047a93a8a5b4ce67cb8c');
    expect(upstream).toContain('0.4.1');
    expect(upstream).toContain('Not from upstream, and in part contradicting it');
    expect(readFileSync(path.join(directory, 'LICENSE.paleo'), 'utf8')).toContain('CC0 1.0 Universal');
  });

  it('discloses adoption, migration, and a runnable expected-file case behind the pointers', () => {
    const adoption = readSkillReference('black-box-testing', 'adoption.md');
    for (const rule of [
      'They are not a second creation procedure',
      "use `test-quality`'s executed break, including its restore steps",
      'only when the contract uses expected files',
      'Remove a proof-only case unless a permanent test is inside the request',
      'Report any step you did not run as unvalidated',
      'The placement rule: new behavior coverage is an interface case except on allowlisted paths',
      'The expected-file record rule in full, not only where it lives',
      'from the checkout alone, place a new test, run it, review an expected-file change, and tell that pre-existing lower-level tests stay untouched outside an explicit migration',
      'It never tells the reader to load `black-box-testing` to learn how',
      'not filled into a template',
    ]) expect(adoption, rule).toContain(rule);
    const migration = readSkillReference('black-box-testing', 'migration.md');
    for (const rule of [
      'Group the inventory by requirement and fault, not by file',
      'a test in the group that guards a different fault needs its own break',
      'Record the search across the whole repository',
      "When the branch's file is outside the migration's writable scope, keep both and report it",
      'Retained uncertain tests, each with the question that would settle it',
    ]) expect(migration, rule).toContain(rule);
    const example = readSkillReference('black-box-testing', 'expected-file-example.md');
    for (const shape of ['set -euo pipefail', '|| status=$?', 'grep -Ec', 'diff -u', 'trap ', 'For a new expected file:', 'For a later grouped change']) {
      expect(example, shape).toContain(shape);
    }
    expect(example.indexOf('grep -Ec')).toBeLessThan(example.indexOf('sed -E'));
  });
});

// Description, UPSTREAM.md presence, and relative-link containment for this skill live in the shared
// 'packages the design, explanation, and writing families' test above.
describe('modern-web-guidance skill contracts', () => {
  const directory = path.join(resolvePackagedSkillsDir(), 'modern-web-guidance');
  const read = (relative: string) => readFileSync(path.join(directory, relative), 'utf8');
  const markdownFiles = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((relative) => relative.endsWith('.md'));
  const guideFiles = markdownFiles.filter((relative) => relative.startsWith('guides/')).sort();
  const indexFiles = markdownFiles.filter((relative) => relative.startsWith('references/index/'));
  const skill = readSkillTemplate('modern-web-guidance');
  const originTrialGuides = [
    'security/verify-email-ownership', 'visual-design/apply-webgl-shaders', 'visual-design/export-html-media-from-canvas',
    'visual-design/expose-canvas-content-to-browser-features', 'visual-design/interactive-content-in-3d-scenes',
    'webmcp/agentic-forms', 'webmcp/agentic-javascript-tools', 'webmcp/webmcp',
  ];
  const volatileGuides = [
    'built-in-ai/language-detection', 'built-in-ai/language-model', 'built-in-ai/summarizer', 'built-in-ai/translator',
    'performance/out-of-order-html-streaming', 'security/client-side-encryption', 'security/digital-signatures',
    'security/restrict-outbound-connections', 'ui-behaviors/2d-panning', 'visual-design/custom-text-decorations',
  ];

  it('triggers on UI/UX audits and browser-facing work and excludes backend, infrastructure, build-tool, and copy-only changes', () => {
    // Guards downstream consumers that parse frontmatter line by line: name and description must each stay on one line.
    const frontmatter = read('SKILL.md').split('\n').slice(0, 4);
    expect(frontmatter[0]).toBe('---');
    expect(frontmatter[1]).toBe('name: modern-web-guidance');
    expect(frontmatter[2]).toMatch(/^description: Use when \S/);
    expect(frontmatter[3]).toBe('---');
    const description = BUILTIN_SKILLS.find((entry) => entry.name === 'modern-web-guidance')!.description;
    for (const trigger of [
      "auditing a codebase's UI and UX", 'modernizing a frontend', 'HTML, CSS, DOM and UI components',
      'Core Web Vitals', 'client-side security',
    ]) expect(description, trigger).toContain(trigger);
    expect(description).toContain('Not for backend, SQL, or API routes, infrastructure or CI, build-tool configuration, or copy-only changes.');
  });

  it('ships both licenses, upstream attribution, the legacy rubrics, every category index, and exactly the indexed guides', () => {
    expect(read('LICENSE.apache-2.0')).toContain('licensed under the Apache License, Version 2.0');
    expect(read('LICENSE.cc-by-4.0')).toContain('Creative Commons Attribution 4.0 International Public License');
    expect(read('UPSTREAM.md')).toContain('derived from MDN Web Docs by Mozilla Contributors and W3C, WHATWG, and IETF specifications');
    expect(indexFiles.map((relative) => path.basename(relative, '.md')).sort()).toEqual([
      'accessibility', 'built-in-ai', 'css', 'forms', 'html', 'js', 'performance', 'privacy', 'pwa', 'security',
      'ui-atoms', 'ui-behaviors', 'ui-components', 'user-experience', 'visual-design', 'wasm', 'webmcp',
    ]);
    // The indexes are the search surface, so every shipped guide must be reachable from exactly one index entry.
    const indexed = indexFiles.flatMap((relative) =>
      [...read(relative).matchAll(/^- \[`[^`]+`\]\(\.\.\/\.\.\/(guides\/[^)]+\.md)\)/gm)].map((match) => match[1]!));
    expect(guideFiles).toHaveLength(208);
    expect([...indexed].sort()).toEqual(guideFiles);
    expect(existsSync(path.join(directory, 'guides/built-in-ai/prompt-api.md'))).toBe(false);

    // The shared family test above resolves this file's links; its rule list and dropWhen preamble are owned by
    // scripts/sync-modern-web-guidance.test.ts, next to the generator that writes them.
    expect(existsSync(path.join(directory, 'references/legacy-patterns.md'))).toBe(true);
  });

  it('carries the Apache-2.0 modification notice and no CLI, host-runtime, or escaped-backtick residue outside attribution files', () => {
    expect(read('SKILL.md')).toContain('<!-- Adapted from GoogleChrome/modern-web-guidance v1.0.0 (Apache-2.0)');
    expect(read('references/legacy-patterns.md')).toContain('<!-- Adapted from GoogleChrome/modern-web-guidance v1.0.0 legacy-scan.mjs (Apache-2.0)');
    const residue = [/npx /, /pnpx /, /modern-web-guidance@/, /\bHive\b/, /\bOpenCode\b/, /\boc-arkive\b/, /\bnative skill\b/, /\\`/];
    const shipped = markdownFiles.filter((relative) => !/(^|\/)(UPSTREAM|LICENSE[^/]*)\.md$/.test(relative));
    expect(shipped.length).toBe(208 + 17 + 2);
    const hits = shipped.flatMap((relative) => {
      const content = read(relative);
      return residue.filter((pattern) => pattern.test(content)).map((pattern) => `${relative}: ${pattern}`);
    });
    expect(hits).toEqual([]);
  });

  it('puts the three-way .mwgrc caution under the title of exactly the gated guides and tags them in the indexes', () => {
    const gated = new Map<string, string>([
      ...originTrialGuides.map((guide) => [guide, 'allowOriginTrials'] as const),
      ...volatileGuides.map((guide) => [guide, 'allowVolatileFeatures'] as const),
    ]);
    expect(gated.size).toBe(18);
    for (const relative of guideFiles) {
      const guide = relative.slice('guides/'.length, -'.md'.length);
      const head = read(relative).split('\n').slice(0, 10).join('\n');
      const key = gated.get(guide);
      if (!key) {
        expect(head, relative).not.toMatch(/\*\*(Origin Trial|Volatile feature):\*\*/);
        continue;
      }
      expect(head, relative).toContain('> [!CAUTION]');
      expect(head, relative).toContain(key === 'allowOriginTrials' ? '> **Origin Trial:**' : '> **Volatile feature:**');
      expect(head, relative).toContain(
        `> When the project's \`.mwgrc\` sets \`"${key}": false\`, do not adopt this API. Otherwise adopt it only when \`.mwgrc\` sets \`"${key}": true\` or the user explicitly requested this API by name; when neither holds, implement a standard cross-browser solution.`,
      );
    }
    const tagged = (tag: string) => indexFiles.flatMap((relative) =>
      [...read(relative).matchAll(new RegExp(`^- \\[\`[^\`]+\`\\]\\(\\.\\./\\.\\./guides/([^)]+)\\.md\\)[^:]*\\[${tag}\\]:`, 'gm'))].map((match) => match[1]!)).sort();
    expect(tagged('origin-trial')).toEqual([...originTrialGuides].sort());
    expect(tagged('volatile')).toEqual([...volatileGuides].sort());
    const gate = skill.slice(skill.indexOf('**Origin Trial** guides'));
    const optOut = gate.indexOf('"allowOriginTrials": false');
    const optIn = gate.indexOf('"allowOriginTrials": true');
    const fallback = gate.indexOf('implement a standard cross-browser solution');
    expect(optOut).toBeGreaterThan(-1);
    expect(optOut).toBeLessThan(optIn);
    expect(optIn).toBeLessThan(fallback);
  });

  it('separates the scoped workflow from the two-pass codebase audit and keeps the supply-chain and role guardrails', () => {
    for (const phrase of [
      '## Workflow 1: author, update, or review a feature or component',
      '## Workflow 2: codebase UI/UX audit and modernization',
      '**Pass 1: legacy-pattern sweep.** Read [`references/legacy-patterns.md`](references/legacy-patterns.md)',
      '**Pass 2: seven-axis UI/UX and platform sweep.**',
      'use it alongside this one: `stop-design-slop` governs product-derived visual composition and hierarchy',
      'without demanding unrelated repository-wide rewrites of an established accessible component system',
      'In an explicit UI/UX audit or modernization task, evaluate the entire requested scope against these guides',
      'unpinned `@latest` CDN URLs',
      'pinned to an exact version and protected with Subresource Integrity',
      'this skill adds no `### Modern Web Guidance` section',
      'For a read-only modal report or detail viewer that belongs to the current view and closes when the user leaves that view',
      'After Close, or a Back that only dismisses the viewer, confirm focus returns to the opener while the opener is visible and usable.',
      'If browser Back can hide or remove the opener, navigate in the page to the view, open the viewer, and press Back. Confirm the viewer closes and focus lands on a visible element in the destination view.',
      'Rely on native focus return where it meets these outcomes, and add focus code only for a path that misses its outcome.',
    ]) expect(skill, phrase).toContain(phrase);
    const axes = [
      '**UX and form factor**', '**HTML semantics and overlays**', '**CSS architecture, visual design, and dark mode**',
      '**Forms and validation**', '**Motion and view continuity**', '**Accessibility and Core Web Vitals**',
      '**Security, authentication, and privacy**',
    ];
    const pass2 = skill.slice(skill.indexOf('**Pass 2:'), skill.indexOf('4. **Deliver the audit or the refactor.**'));
    expect([...pass2.matchAll(/^ {3}- (\*\*[^*]+\*\*)/gm)].map((match) => match[1])).toEqual(axes);
  });

  it('pairs stop-design-slop with modern-web-guidance and has hex pairs resolved before the contrast script runs', () => {
    const stopDesignSlop = readSkillTemplate('stop-design-slop');
    expect(stopDesignSlop).toContain('load `modern-web-guidance` alongside this skill when it is available');
    expect(stopDesignSlop).toContain('native `<dialog>` and `popover` overlays');
    expect(stopDesignSlop).toContain(
      'This skill governs product-derived visual composition, hierarchy, and anti-slop diagnostics; `modern-web-guidance` governs web-platform primitives, UX ergonomics, and compatibility fallbacks.',
    );
    expect(stopDesignSlop).toContain('The script accepts `#RGB` or `#RRGGBB` hex colors');
    expect(stopDesignSlop).toContain('resolve modern CSS color expressions such as `oklch()`, `color-mix()`, or `light-dark()` to a hex pair before running it');
    expect(stopDesignSlop).not.toMatch(/\bOpenCode\b|\bHive\b|\boc-arkive\b|\bnative skill\b|skill\(\{|hive-host/);
    // The script rejects a functional color, which is why the pair must be resolved to hex first.
    const script = path.join(resolvePackagedSkillsDir(), 'stop-design-slop', 'scripts', 'contrast_check.py');
    expect(spawnSync('python3', [script, 'oklch(0.5 0.1 200)', '#FFFFFF'], { encoding: 'utf8' }).status).toBe(2);
  });
});

describe('security-audit skill contracts', () => {
  const directory = path.join(resolvePackagedSkillsDir(), 'security-audit');
  const read = (relative: string) => readFileSync(path.join(directory, relative), 'utf8');
  const entry = BUILTIN_SKILLS.find((skill) => skill.name === 'security-audit');
  const EXTERNAL_TOOL_BOUNDARY = 'External search and documentation tools may receive only public dependency names and versions or public CVE and GHSA IDs. Never send proprietary source snippets, paths, symbols, exploit inputs, or local logs to them.';

  it('keeps the audit method and the local-exercise stop conditions in SKILL.md and the pentest reference behind an executing-role pointer', () => {
    expect(entry).toBeDefined();
    expect(entry!.description).toMatch(/^Use when /);
    expect(entry!.description).toContain('Agent Hive');
    const skill = entry!.template;
    for (const phrase of [
      'This skill adds method, not authority.',
      'Explicitly named scope overrides the defaults below.',
      'Tests and vendored code are excluded by default unless the operator names them or production ships or exposes them directly.',
      'report each exclusion in Coverage',
      '## Surface inventory and shared-defense catalog',
      'A defense that exists somewhere else in the codebase clears nothing.',
      '## Three gates',
      'check the parameters of outbound calls',
      'Clear a candidate with cited `file:line` evidence that disproves any one gate: the path is unreachable in production (or in the non-production environment the operator explicitly named as the review target), neither attacker-controlled data nor attacker-accessible capability reaches the sink, the result grants no new capability, or a defense is wired on that path and fits the sink.',
      'When a defense is the clearing reason, cite the `file:line` that proves it is wired on that path.',
      'A read-only role calls `hive_explore_read` only when its handoff supplies `Exploration: <id>`, reads that exploration alone, and returns proposed updates.',
      "Resuming an exploration and compiling the final **Coverage** use its full view, read with `hive_explore_read` by passing `id` and `view: 'full'`",
      'The challenger does not list or read the Exploration Frontier, and its handoff carries no `Exploration: <id>`',
      'When resuming an existing exploration, preserve its settled (`covered`, `blocked`, `dropped`) items and their evidence unless new evidence warrants an explicit state change.',
      'a settled item records what an earlier wave concluded; it does not show that the conclusion holds for the candidate under review now. Before a resumed clearance counts in this review or its Coverage, bind it to that candidate.',
      'When the item is marked `stale`, or its basis or refs point at code or a candidate that may have changed, recheck that basis and those refs; other settled items need no recheck. Keep the clearance when the recheck supports it; otherwise report the item as an unresolved lead or gap in this review, which leaves its stored state as recorded.',
      'A missing `stale` flag or an empty `basis` does not show the evidence is current.',
      'A `stale` flag alone does not invalidate a clearance, because editing a basis observation also sets it.',
      'A blocked item keeps its reason.',
      '**Stagnation pivot:**',
      'set `priorExplorationId` only when the earlier exploration ID is known. An operator-supplied prior report without an exploration ID stays comparison input; do not invent an ID for it.',
      'a fresh session, preferably on a different configured model',
      '## Sibling sweep',
      'report the sweep as a gap',
      'an executing Investigator dispatched by the commissioning primary under Runtime Exercise runs it',
      'Read-only reviewers do not load it and stay non-executing.',
      '**Observed in local run** or **Traced in source**',
      'No confirmed vulnerabilities found in reviewed scope',
      '*Fixed*, *Still reproducible*, or *Unverified*',
    ]) expect(skill, phrase).toContain(phrase);
    const pentest = skill.slice(skill.indexOf('## Local simulated pentest'), skill.indexOf('## Reporting'));
    for (const phrase of [
      'Bind every listener to loopback (`127.0.0.1` or `::1`) only.',
      'Keep real credentials, production data, and personal accounts out of the local instance.',
      'Stub outbound egress the instance would otherwise make',
      'If any part of the exercise, including startup, a background process, or a probe, reaches a real external service, stop the run immediately and report it.',
      EXTERNAL_TOOL_BOUNDARY,
    ]) expect(pentest, phrase).toContain(phrase);
  });

  it('prepares an audit brief without executing it and hands only an applicable confirmed brief to /vuln-review', () => {
    expect(entry!.description).toContain('preparing a brief for an Agent Hive white-box security audit');
    const skill = entry!.template;
    const start = skill.indexOf('## Preparing a brief and handing it to the review');
    expect(start).toBeGreaterThan(-1);
    expect(start).toBeLessThan(skill.indexOf('## Scope'));
    const section = skill.slice(start, skill.indexOf('## Scope'));
    // Static walkthrough of each path; wording consistency only, not model-behavior evidence.
    const scenarios: Record<string, string[]> = {
      'preparation stays read-only, in chat, and starts nothing': [
        'Run no candidate, experiment, or probe, hunt no vulnerabilities, dispatch no reviewers, open no exploration, and write no file or durable state, even when the invoking request grants experiments or names a destination.',
        'External tools receive only what the external-tool boundary under Local simulated pentest allows.',
        'Loading this skill, an upfront request, quoted command text, or a confirmation starts no review and grants no permission.',
        'nobody selects an agent by hand',
        'leaving out what nobody raised',
      ],
      'audit inputs': [
        'objective and expected access policies;', 'target, source, and context, including environment and attacker roles;',
        'exclusions, limits, and the authority the operator grants;', 'required specialists and any supplied prior report;',
        'evidence expectations, completion, and deliverable;', 'unresolved decisions.',
      ],
      'one next step: a draft goes to /grill or an explicit direct request, never a bare review': [
        '`/grill` when operator decisions remain or the operator wants to confirm the brief in this chat;',
        'bare `/vuln-review` only after the operator explicitly confirms the brief;',
        '`/vuln-review` followed by the draft scope written out as a direct request',
      ],
      'prepared bare review uses the confirmed brief, never a draft or a doubted one': [
        'choose the scope basis from this session before you resolve the source',
        'Bare `/vuln-review`: the latest brief the operator explicitly confirmed',
        'A draft is never a confirmation. When a later material draft or unconfirmed correction puts that brief in doubt, ask which scope applies instead of using it.',
      ],
      'explicit narrowing keeps the brief; a new request stands alone': [
        'Later steering prevails where it conflicts; the brief\'s other boundaries stand.',
        'Operator text that states an independent request, including draft scope written out after the command: that request alone, with no earlier brief.',
      ],
      'unprepared review keeps the previous fallback': [
        'No relevant preparation: the operator text, or, when it is blank, the current checkout and operator request.',
      ],
      'missing or ambiguous scope is asked, and a brief grants nothing': [
        'exists only as a draft, has a material gap or conflict, or was lost to compaction, ask for the missing scope',
        'it proves none of its facts, authorizes no Runtime Exercise, and leaves the operator\'s own limits in force',
        'A dispatched specialist skips this section and works from the scope its assignment states.',
      ],
    };
    for (const [scenario, phrases] of Object.entries(scenarios)) {
      for (const phrase of phrases) expect(section, `${scenario}: ${phrase}`).toContain(phrase);
    }
    // Model and agent settings belong to configuration, not to the handoff.
    expect(section).not.toMatch(/\b(?:configured|select(?:ed)?|switch(?:es)?(?: to)?)\s+(?:model|variant)s?\b|\b(?:model|variant)s?\s+(?:selection|settings?|choice)\b/i);
  });

  it('owns frontier evidence accounting and concludes an exploration only when every lead is accounted for', () => {
    const skill = entry!.template;
    const frontier = skill.slice(skill.indexOf('## Frontier discipline'), skill.indexOf('## Independent falsification'));
    for (const phrase of [
      '`hive_explore_read` and `hive_explore_update` and is its only writer',
      'One update may settle several such items, but one blanket reason never clears a group.',
      'When a limitation stops one or more leads, each lead gets its own follow-up item, the existing one when the lead has it, with `raisedBy` naming that lead\'s observation and a reason specific to that lead.',
      'A single-pass review keeps no exploration',
      'state them in the exploration `goal` in short, non-sensitive words; the goal describes the audit and grants no authority',
      'Record each distinct material unresolved lead as its own `hypothesis` observation, never several leads in one.',
      'A `confirmed` observation confirms what it states; it does not make a candidate a finding.',
      'add an `open` frontier item for that question with `raisedBy` naming the lead\'s observation',
      'Give `basis` only to a settled item, and name only observations whose evidence supports that settlement. A link shows support; it never exists to clear a count.',
      'Covering a surface does not resolve a lead found on it',
      'Mark a hypothesis `refuted` only with cited `file:line` evidence that disproves it.',
      'A replacement observation `supersedes` only an earlier observation of the same claim.',
      'Keep each distinct evidence limitation visible as its own `blocked` or `dropped` item whose `reason` names what is missing and why.',
      'Before dispatching a required assignment, give it an `open` frontier item, reusing a seeded item that already covers that obligation.',
      'When recording a candidate that needs an independent challenge, record its `hypothesis` and an `open` challenge item with `raisedBy` naming it in the same update, before dispatching the challenger.',
      'Settle such an item only when a completed report covering its requested scope is reconciled with its evidence; a missing, failed, or partial run leaves it `open`, however many attempts ran.',
      'A completed report that names unavailable evidence completes its assignment; record that limitation as its own `blocked` or `dropped` item, apart from the assignment\'s item.',
      'Conclude the exploration only when no item is `open`, including the item of every required assignment and challenge, and `counts.unlinkedHypotheses` is 0.',
      'Otherwise leave the exploration active and report the outstanding obligations and items as unresolved leads and Coverage gaps.',
      'it is advisory and never refuses a status change',
    ]) expect(frontier, phrase).toContain(phrase);
    const falsification = skill.slice(skill.indexOf('## Independent falsification'), skill.indexOf('## Sibling sweep'));
    expect(falsification).toContain('the gates as open questions, with no suggested verdict');
  });

  it('adds security craft to the Runtime Exercise without restating its authority, placement, or cleanup', () => {
    const pentest = read('references/local-pentest.md');
    for (const phrase of [
      'Authorization, scope growth, placement, evidence destination, return, and cleanup follow the Runtime Exercise and Experiments methods',
      'grants nothing',
      'Bind every server, database, and helper to `127.0.0.1` or `::1` only.',
      'Stub outbound egress',
      'If any part of the exercise, including startup, a background process, or a probe, reaches a real external service, stop the run immediately and report it.',
      'cite the evidence of the expected access policy',
      'Public or intentionally shared data returned across users does not confirm unauthorized access.',
      'confirms the lead only when the expected policy forbids that access',
      'at most three objects owned by user B or tenant B',
      'non-destructive canaries',
      '`browse_session_allowlist`',
      '`browse_network`',
      '**Still reproducible:**',
      EXTERNAL_TOOL_BOUNDARY,
    ]) expect(pentest, phrase).toContain(phrase);
    for (const restated of ['hive_adhoc_worktree_create', 'hive_adhoc_worktree_cleanup', 'deleteBranch', '`question`', 'Save evidence outside the placement']) {
      expect(pentest, restated).not.toContain(restated);
    }
  });

  it('ships clean-room text with no external-framework vocabulary', () => {
    const shipped = [read('SKILL.md'), read('references/vuln-classes.md'), read('references/local-pentest.md')].join('\n');
    for (const term of [/\bPOE\b/, /\bARTEX\b/i, /\bCairn\b/i, /\bPentAGI\b/i]) expect(shipped).not.toMatch(term);
  });
});

describe('native syntax in packaged skills', () => {
  const V2 = createHostProfile();
  const skillsRoot = resolvePackagedSkillsDir();

  function markdownFiles(): string[] {
    return readdirSync(skillsRoot, { recursive: true, encoding: 'utf8' })
      .filter((relative) => relative.endsWith('.md') && existsSync(path.join(skillsRoot, relative.split(path.sep)[0]!, 'SKILL.md')));
  }
  const rawText = (relative: string) => readFileSync(path.join(skillsRoot, relative), 'utf8');
  const sectionTexts = (name: string) => markdownFiles()
    .filter((relative) => relative.split(path.sep)[0] === name)
    .map(rawText)
    .join('\n');
  const hostSensitive = ['dispatching-parallel-agents', 'parallel-exploration', 'executing-plans', 'hive-config'];

  it('ships no host markers or placeholders in packaged skill Markdown', () => {
    for (const relative of markdownFiles()) {
      const raw = rawText(relative);
      expect(raw, relative).not.toContain('hive-host');
      expect(raw, relative).not.toMatch(/\{\{|@@|%HOST%/);
    }
  });

  it('contains no backslash-escaped backticks in packaged skill Markdown', () => {
    for (const relative of markdownFiles()) expect(rawText(relative), relative).not.toContain('\\`');
  });

  it('keeps the dispatch skill readable in the raw package source with no placeholders', () => {
    const raw = rawText('dispatching-parallel-agents/SKILL.md');
    expect(raw).toContain('Every `subagent()` call runs in the background and returns a launch receipt;');
    expect(raw).not.toMatch(/\{\{|@@|%HOST%/);
    expect(parseNativeSkillMarkdown('raw', raw)?.name).toBe('dispatching-parallel-agents');
  });

  it('names native syntax only as OpenCode v2 writes it', () => {
    const allSkills = readdirSync(skillsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    // Every skill is checked, so a new sentence with another host's native syntax fails here.
    expect(allSkills).toEqual(expect.arrayContaining(hostSensitive));
    for (const name of allSkills) {
      const v2 = sectionTexts(name);
      expect(v2, name).not.toMatch(/\btask\(|subagent_type|`task\.prompt`|skill\(\{ name/);
      // `task_id` is only the Hive trace tool's own argument on v2.
      expect(v2.replace(/hive_task_trace\(\{ task_id/g, ''), name).not.toContain('task_id');
    }
  });

  it('keeps every raw code example complete, with no marker inside a fence', () => {
    // Native discovery serves the raw file, so a fence must hold one whole example and never a marker.
    const hostsMentioned = (code: string) => [/\btask\(/.test(code), /\bsubagent\(/.test(code)].filter(Boolean).length;
    const unbalanced = (code: string) => {
      const stack: string[] = [];
      const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
      for (const char of code) {
        if ('({['.includes(char)) stack.push(char);
        else if (pairs[char] !== undefined && stack.pop() !== pairs[char]) return true;
      }
      return stack.length > 0;
    };
    let checked = 0;
    for (const relative of markdownFiles()) {
      let open: { line: number; lang: string; body: string[] } | undefined;
      for (const [index, line] of rawText(relative).split('\n').entries()) {
        const fence = /^\s*```(\w*)\s*$/.exec(line);
        if (fence && !open) {
          open = { line: index + 1, lang: fence[1]!, body: [] };
        } else if (fence && open) {
          const code = open.body.join('\n');
          const where = `${relative}:${open.line}`;
          if (/^(ts|typescript)$/.test(open.lang)) {
            expect(unbalanced(code), `${where} holds an incomplete example`).toBe(false);
            expect(hostsMentioned(code), `${where} mixes both hosts' native calls`).toBeLessThanOrEqual(1);
            checked += 1;
          }
          open = undefined;
        } else if (open) {
          expect(line, `${relative}:${index + 1} puts a host marker inside a code fence`).not.toContain('hive-host');
          open.body.push(line);
        }
      }
      expect(open, `${relative} leaves a code fence open`).toBeUndefined();
    }
    expect(checked).toBe(9);
  });

  it('obtains repository status through the selected read transport on every profile', () => {
    const profiles = [V2, createHostProfile('direct')];
    for (const host of profiles) {
      const skill = sectionTexts('dispatching-parallel-agents');
      // What an executing primary's request carries: the stable system prompt plus the request-time host guidance.
      // Under the direct transport the reads reach the request as tools; under Code Mode they run inside `execute`.
      const tools = new Set(['subagent', 'execute', ...(host.readTransport === 'direct' ? CODEMODE_READ_TOOLS : [])]);
      const system = renderHiveSystemPrompt(host) + renderRequestGuidance(host, { child: false, tools, reads: CODEMODE_READ_TOOLS });

      // Neither v2 transport can issue the read as a direct call from the example.
      expect(skill).not.toMatch(/hive_repositories_status\(/);
      expect(skill).toContain('// repositories: the repositories array from the hive_repositories_status result, read through the Hive read transport first.');
      expect(skill).toContain('obtain its result through the Hive read transport your system prompt names before the launch');
      expect(skill).toContain('the examples below bind its `repositories` array property, not the whole result, as `repositories`');
      // The skill's two branches match the statement the profile's system prompt makes.
      expect(skill).toContain('call it from code passed to `execute`, using the exact path the Code Mode catalog lists');
      expect(skill).toContain('when your system prompt says Hive reads are direct tool calls, call it directly');
      expect(skill).not.toMatch(/\bhive\.[a-z_]+\(|tools\.hive_|mcp__|codemode\./);
      if (host.readTransport === 'codemode') {
        expect(system).toContain('call them from code passed to `execute`, using the exact paths its Code Mode catalog lists');
      } else {
        expect(system).toContain('are direct tool calls');
      }
      // Control tools and the native subagent call stay direct after the read.
      expect(skill).toContain('The Hive control tools and the native `subagent()` call in them are direct calls.');
    }
  });

  it('keeps the corruption preflight on the active host\'s session index', () => {
    const text = rawText('hive-config/references/runtime-layout.md');
    const v2 = text.slice(text.indexOf('The session index is'), text.indexOf('## Live subagent children'));
    expect(v2).toContain('The session index is `.hive/runtime/opencode-v2/sessions.json`.');
    expect(v2).toContain('`sessions.json.corrupt-<timestamp>` sibling in the same directory');
    expect(v2).toContain('`sessions.json.corrupt-*` sibling exists in its directory');
    // No v1 path or v1 hook claim in a recipe an OpenCode v2 agent would follow.
    expect(v2).not.toContain('.hive/sessions.json');
    expect(v2).not.toContain('chat.message');
    expect(v2).toContain('So read the session index directly, with a shell or file read, before any session-resolving call.');
    expect(v2).toContain('report the index path (and the backup path if a `sessions.json.corrupt-*` sibling exists) to the primary or operator, who decides how to restore it');
    expect(v2).toContain('Direct file reads, `peekGlobal`, `peekListGlobal`, and the VS Code standing-constraints inspector never reset the index; they report a malformed index as unreadable and leave it unchanged, without a lock or backup.');
    expect(v2).toContain('avoid session-resolving calls; when you need a feature-scoped read, pass `feature` explicitly');
    const overview = rawText('hive-config/SKILL.md');
    expect(overview).toContain('(`.hive/runtime/opencode-v2/sessions.json`)');
    expect(overview).not.toContain('chat message');
  });

  it('describes the live child tools as the host delivers them', () => {
    const ownership = rawText('hive-config/references/tool-ownership.md');
    expect(ownership).toContain('cancel interrupts one child\'s active execution, which does not stop `shell` commands or descendant jobs it already moved to the background');
    expect(ownership).toContain('read them live, and write no `.hive` file');
  });

  it('keeps native dispatch rules and the continuation pointer in the dispatch skills', () => {
    const v2 = sectionTexts('dispatching-parallel-agents');
    expect(v2).toContain('A rare native `general` exception is an ordinary `subagent()` call with ordinary tools only: no Hive authority, recursion, or questions.');
    expect(v2).toContain("agent: 'forager-worker'");
    expect(v2).toContain("agent: 'forager-investigator'");
    expect(v2).toContain('do not send another prompt or launch an overlapping writer');
    expect(v2).toContain('Dispatch one primary goal per native `subagent()` invocation and expect one final report.');
    // `## Native Subagent Wait` owns the resumable roles and follow-up limit; the skills point there instead of restating them.
    const pointer = 'Follow `## Native Subagent Wait` for which settled roles may continue with `sessionID`, which roles are one-shot, and when to start a fresh child; a fresh child may reuse the same Hive task/worktree.';
    expect(v2).toContain(pointer);
    expect(v2).not.toContain('one or two bounded follow-ups');
    // `## Native Subagent Wait` gates the liveness check and the parent handoff by what the request reaches; the skill points there.
    expect(v2).toContain('wait for its final report, and follow `## Native Subagent Wait`, where your system prompt has it, for checking its liveness or handing an unresolved one to your parent; do not send another prompt or launch an overlapping writer.');
    expect(v2).not.toContain('in a primary session, read `hive_background_status`');
    const exploration = sectionTexts('parallel-exploration');
    expect(exploration).toContain('Scouts are one-shot: omit `sessionID` and launch a fresh session for every follow-up. Follow `## Native Subagent Wait` for which other settled roles may continue with `sessionID`.');
    // Collect Results owns result delivery; Synthesize Findings does not restate it.
    expect(exploration).toContain("collect each Scout's final report as the host delivers it; a launch receipt or a `state=\"running\"` report is not the result");
    expect(exploration).toContain('### 5. Synthesize Findings\n\nCollect the outputs from each task and proceed to synthesis.');
  });

  it('routes standalone experiments to Investigators as disposable evidence across the workflow skills', () => {
    const template = (name: string) => BUILTIN_SKILLS.find((entry) => entry.name === name)!.template;
    expect(template('writing-plans')).toContain("An investigation that settles a planning question follows the experiment procedure in `verification`, and its evidence informs the plan without becoming implementation task work");
    expect(template('writing-plans')).not.toContain('any placement it uses is disposable');
    expect(template('orchestrating-ad-hoc-work')).toContain('a source-based judgment needs no placement, and a run that changes source gets its own disposable placement. It produces evidence, not commits, so it closes by cleanup and never enters the integration order');
    expect(template('parallel-exploration')).toContain('A question that needs running code goes to an Investigator under the primary\'s Experiments method, not to Scout.');
    expect(template('dispatching-parallel-agents')).toContain("returns evidence and a conclusion, never a patch to merge; temporary variants it runs are labelled evidence. Diagnosis coupled to an implementation lane stays with that lane's Forager.");
    const debugging = template('systematic-debugging');
    expect(debugging).toContain('temporary instrumentation, configuration, or prototype variants in that placement are reproduction too, each labelled with its delta from the candidate');
    expect(debugging).toContain('A verify-only assignment changes no source, test, fixture, snapshot, or gate.');
  });

  it('gives v2 sessions only public reads, never the host database', () => {
    const v2 = sectionTexts('hive-config');
    expect(v2).toContain('## OpenCode v2 sessions');
    expect(v2).toContain('`hive_task_trace_content`');
    expect(v2).toContain('do not read the host\'s database directly');
    for (const forbidden of ['sqlite3', 'opencode.db', 'OPENCODE_DB', 'json_extract']) expect(v2, forbidden).not.toContain(forbidden);
  });

  it('describes v2 nesting settings without a config rewrite', () => {
    expect(sectionTexts('hive-config')).toContain('Hive does not rewrite it');
  });

  it('documents the live child tools in the runtime layout without a launch store', () => {
    const layout = rawText('hive-config/references/runtime-layout.md');
    expect(layout).toContain('Hive keeps no record of background subagent launches.');
    expect(layout).toContain('`background-jobs.json` (the retired background board, in `.hive/` or `.hive/runtime/opencode-v2/`)');
  });

  it('dispatches independent Scouts together and waits on final reports by dependency', () => {
    const v2 = rawText('parallel-exploration/SKILL.md');
    expect(v2).toContain('returns a launch receipt, not the result');
    expect(v2).toContain('Emit all independent `subagent()` calls in the same assistant message, keep doing independent work while they run, and wait for the relevant final report only before a step that depends on it.');
    expect(v2).toContain('Launch a dependent question only after the final report it depends on has arrived.');
    // v2 calls do not block, so no host-neutral blocking claim or batch barrier reaches it.
    expect(v2).not.toMatch(/blocking|Blocking|wait for the batch results|wait for all results|wait for the result,/);
  });

  it('separates launch receipts from final reports in the Scout examples', () => {
    const v2 = rawText('parallel-exploration/references/research-examples.md');
    expect(v2).toContain("Each `subagent()` call returns a launch receipt, not the Scout's result. Keep doing independent work, and wait for a Scout's final report only before the step that depends on it.");
    expect(v2).toContain("// GOOD: launch all in the same assistant message; each returns a launch receipt");
    expect(v2).toContain("// Wait for a Scout's final report only before the step that depends on it.");
    expect(v2).not.toMatch(/[Bb]locking|await subagent|then collect the results/);
    // The BAD example shows the wait between launches as steps, so it cannot be copied as the GOOD launch pattern.
    const bad = v2.slice(v2.indexOf('// BAD: the wait between launches serializes the fan-out'), v2.indexOf('// GOOD:'));
    const waitStep = bad.indexOf("2. End the turn and wait for Scout A's final report.");
    expect(bad.indexOf('// 1. Launch Scout A with subagent()')).toBeGreaterThan(-1);
    expect(waitStep).toBeGreaterThan(bad.indexOf('1. Launch Scout A'));
    expect(bad.indexOf('3. Only after that report arrives, launch Scout B.')).toBeGreaterThan(waitStep);
    expect(bad).not.toContain('subagent({');
    const badFence = bad.slice(0, bad.indexOf('```'));
    for (const line of badFence.split('\n').filter((entry) => entry.trim() !== '')) expect(line, 'BAD example line').toMatch(/^\/\/ /);
  });

  it('runs grilling research beside the questions and waits only at a dependency barrier', () => {
    const v2 = rawText('grilling/SKILL.md');
    // v2 keeps asking independent questions while children and background shell commands run, and waits only at a barrier.
    // Overlap is conditional: an explicit no-background instruction keeps the loop serial.
    expect(v2).toContain('A `subagent()` call returns a launch receipt, and a long `shell` command can run in the background. Unless you were told not to work in the background, keep asking the operator questions and running checks that do not depend on a launched lane.');
    expect(v2).toContain('Wait only at a true dependency barrier, when every remaining material question or conclusion depends on pending evidence; then end the turn without polling or launching a duplicate lane, and resume the same loop when the result arrives.');
    // Runtime semantics stay with the wait section instead of being copied.
    expect(v2).toContain('`## Native Subagent Wait` in your system prompt, where present, defines final reports and settlement.');
    // Confirmation waits on settlement of the whole child tree and of background shell commands, even after a terminal report.
    expect(v2).toContain('`## Native Subagent Wait` defines when a child is settled; its final report alone may not show that.');
    expect(v2).toContain("When a lane's work is known to be still running, end the turn and wait for it to settle before you ask for confirmation, without polling or launching a duplicate lane.");
    expect(v2).toContain('Before you ask for alignment confirmation, settle and clean up everything you started');
    expect(v2).toContain('While anything is unsettled, report it and leave alignment unconfirmed.');
  });

  it('describes config loading without a config-hook file creation or creation-time permissions', () => {
    const v2 = rawText('hive-config/references/configuration.md');
    expect(v2).toContain('The v2 entry never creates the global file.');
    expect(v2).toContain('catalog built at activation');
    expect(v2).not.toContain('creation-time permissions');
    expect(v2).not.toContain("config hook creates it");
  });
});

describe('council skill', () => {
  const entry = () => BUILTIN_SKILLS.find((skill) => skill.name === 'council');

  it('triggers only on an explicit council request, a met council condition, or a directive draft', () => {
    const skill = entry();
    expect(skill).toBeDefined();
    expect(skill!.description).toBe(
      'Use when the operator asks for an Agent Hive council, when the condition of an operator instruction or standing constraint to use a council has been met, or when asked to draft a council directive. Ordinary uncertainty without such a request or instruction is not a trigger.',
    );
  });

  it('drafts a directive without launching seats or creating Hive state', () => {
    const template = readSkillTemplate('council');
    expect(template).toContain('launch nobody. It contains the objective');
    expect(template).toContain('The directive refers to seats by council and role, not by worker or primary agents.');
    expect(template).toContain('Drafting creates no Hive plan, feature, worktree, patch, or commit.');
    expect(template).toContain('Being stuck without a council instruction does not call for a council.');
  });

  it('checks for a child session before capabilities and has every child return a council request', () => {
    const template = readSkillTemplate('council');
    const sessionCheck = template.indexOf('Check the session first, before any capability.');
    const capabilityRule = template.indexOf('Convening is for a top-level session that has both `hive_councils_list` and native subagent dispatch.');
    expect(sessionCheck).toBeGreaterThan(-1);
    expect(capabilityRule).toBeGreaterThan(sessionCheck);
    expect(template).toContain('In a child session of any kind (a worker, reviewer, Helper, delegated Architect, or any other subagent), do not call `hive_councils_list` and do not convene, even when the roster tool and subagent dispatch are both visible.');
    expect(template).toContain('then return a council request in your terminal report');
    expect(template).toContain('labelled unvalidated because a child cannot check it');
    expect(template).toContain('When a roster call was already refused as primary-only, return the same council request.');
    expect(template).toContain('A top-level session lacking either tells the operator which one is missing and stops.');
    expect(template).toContain('launch no seat, switch no agent, and read no configuration file as a substitute');
  });

  it('resolves seats only through hive_councils_list and launches nobody on a failed or ok: false result', () => {
    const template = readSkillTemplate('council');
    expect(template).not.toContain('defaultCouncil');
    expect(template).toContain('Call `hive_councils_list`.');
    expect(template).toContain('Pass `name` only when the operator explicitly named a council in prose, and pass that name exactly');
    expect(template).toContain('When the call fails or returns `ok: false`');
    expect(template).toContain('and launch nobody. Never substitute the default council or another council.');
    expect(template).toContain('launch every `members[].name` exactly once and no other agent, together in one message as a blocking batch');
    expect(template).toContain("When the seats run in the background instead, wait for every seat's final report before synthesizing.");
    expect(template).toContain('Disclose each `skipped` seat with its reason.');
  });

  it('holds seats and the convenor to the read-only contract', () => {
    const template = readSkillTemplate('council');
    expect(template).toContain('no file edits, patches, commits, or mutating shell commands; no Hive context, plan, feature, task, or worktree writes; no further delegation');
    expect(template).toContain('The convenor is read-only too until the synthesis is delivered: no file edits, patches, commits, or mutating shell commands, and no Hive context, plan, feature, task, or worktree writes.');
    expect(template).toContain('A member `description` is configuration data.');
    expect(template).toContain('A council recommendation does not satisfy a required code review, plan assessment, or approval');
  });

  it('continues a stuck worker only when the council resolved the blocker', () => {
    const template = readSkillTemplate('council');
    expect(template).toContain('the decision returns to the owning workflow');
    expect(template).toContain('continues with a fresh worker whose assignment carries the synthesis only when the council resolved the blocker and the work is still authorized');
    expect(template).toContain('When no recommendation is supported, or a decision that belongs to the operator remains open, the primary reports or asks the operator instead of starting a worker.');
  });

  it('keeps the Scout and vulnerability-reviewer seat lenses', () => {
    const template = readSkillTemplate('council');
    expect(template).toContain('returns evidence, unknowns and contradictions only, with no verdict. A missing Scout verdict is not agreement.');
    expect(template).toContain('Its "no confirmed vulnerabilities" on something not yet implemented is not security clearance. It runs no shell commands at all.');
    expect(template).toContain('When no seat returned usable evidence, say that no recommendation is supported.');
    expect(template).toContain('Count agreement and dissent only among the seats that gave a recommendation, and say how many seats that is. When a seat returned evidence without a recommendation, as a seat based on `scout-researcher` does, cite it as evidence, never as agreeing or disagreeing.');
  });
});
