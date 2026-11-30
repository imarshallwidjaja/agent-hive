---
name: hill-climbing
description: Use when the operator asks to prepare or run a hill climb (sustained improvement of a measurable goal, one kept-if-better change at a time), or invokes `/hill-climb` to run or steer one. A one-off fix or optimization request without that method does not trigger it.
---

# Hill Climbing

A hill climb improves one measurable result in steps. The climb holds one **current best**. Each attempt makes one targeted change, or one closely coupled set of changes, and is kept only when the agreed check measures it better than the current best and the guards pass. The next attempt starts from the new current best. A hill climb fits when the goal is a score an existing check produces and the route to it is unknown; a known fix or a single optimization is ordinary work.

## Authority

`/hill-climb`, or the operator's explicit request in this turn to run a hill climb, authorizes the loop below as ad-hoc work. An explicit request to run the hill climb after alignment, made up front in the same `/grill` or `/interview` interaction and not withdrawn since, is that request in advance under the `grilling` skill's Separate Action Boundary: it starts the climb once, after the operator confirms alignment and the grilling ends. Loading this skill, any other earlier history, a recommendation, or a bare confirmation authorizes nothing. A request in words is a plain-language start: it carries no grant that only `/hill-climb` gives, such as discarding rejected attempts (Recording), and implies no paid or external effect and no onward delivery. While a conversation is only preparing a climb, for example during `/grill` before alignment is confirmed, or the operator has said not to start, use this skill to know what to settle and start nothing: no baseline measurement, branch, notebook, or worker. A role that cannot run ad-hoc work, or that lacks the Hive worktree and exploration tools the loop uses, can still help prepare; asked to run the climb, it names what is missing and stops. A repeated `/hill-climb` steers the climb already running or retained from this conversation instead of starting another.

## Terms

The operator sets the terms:

- the goal, such as "reach 0 failing tests" or "minimize import time"; a target score is optional;
- what attempts may change;
- the stop conditions, such as a met target or an attempt or time budget;
- the **judge**: the score and which direction is better, the check that produces it as a named command that project verification supplies, the guards that must keep passing, the deciding inputs (fixture, dataset, threshold, environment), and how noise is handled when it could change a keep decision (`verification`, "Measured numbers and eval results"), all fixed before the first comparison;
- any paid or external effect the check has, which the operator names.

Attempt size, when an attempt is reviewed, and whose measurement decides are yours to choose unless the operator states a preference. No term or preference relaxes the keep rule, the fixed judge, the evidence a measurement needs, binding reviews and gates, or the run and discard authority.

## Preparation

Settle only the material terms the conversation leaves open. Read first: the project's verification guidance, its scripts, and any check output already available. Run the check only when reading cannot show what it measures and the run is already authorized and safe; that run is not a baseline. A paid, external, or mutating effect that existing authority does not cover needs explicit authorization; naming or identifying the effect does not authorize it. Ask only when it is not already authorized. When the evidence still leaves a material decision to the operator, load the native `grilling` skill, or reuse it if already loaded, and settle those terms with its method; inside a running `/grill`, settle them in that loop. Agreeing the terms does not start the climb (Authority).

## The Judge Is Fixed

The climb never changes its own judge. A changed judge makes earlier measurements incomparable. When the check is missing or unsuitable, stop the climb and name the separate `project-verification` work that would supply it. Nothing inside the climb repairs or changes the check or the guards, including the small in-work improvement `project-verification` otherwise allows. Identify the fixed judge in each attempt's handoff. Before an attempt is merged or its score adopted, confirm that its diff leaves the check, the guards, and their deciding inputs unchanged.

When the operator changes the judge, the comparable series ends; no score is compared across judges. Naming another judge, such as tests to use next time, authorizes no run, state, check repair, or baseline. A new climb with a fresh baseline starts only under its own authority (Authority) and with a suitable judge available.

## Setup

Your repository-backed placement rules resolve the climb's immediate target as a retained work branch, the **climb checkout**. Its HEAD is the current best. Measure the baseline there. Open one exploration as the climb's notebook; the Exploration Frontier guidance owns how explorations are opened, resumed, and closed.

## The Loop

1. Check Stopping before each attempt. Analyse what limits the result now. Use `systematic-debugging` for an unexplained failure, not for every rejected score.
2. Run each attempt as an implementation lane that targets the climb checkout, because a winning attempt must be mergeable; an Experiment placement never merges. `orchestrating-ad-hoc-work` owns lanes, pins, drift, merge, and cleanup.
3. Measure the tree that would actually be kept against the current best. When the climb checkout moved after the attempt started, for example because another attempt was kept, reconcile the attempt and measure again before keeping it.
4. Keep or reject. Only a change that the judge measured as strictly better than the current best, with the guards passing, is merged into the climb checkout. A tie is a rejection. Every measurement needs the actual check output and the exact commit it ran on (`verification`). A wrong kept number becomes the bar for every later attempt.

A route that must first make the result worse before it can improve is a different strategy: report it, and keep none of its worsening steps.

## Stopping

Before dispatching any attempt, including the first after the baseline or a resume, check the stop conditions under the terms in force at that moment, and stop when one holds or no credible direction is left; when the baseline already meets the goal, start no attempt. Tightening a budget from five attempts to two after three means stop. Raising a budget removes only that limit; a met goal still stops the climb.

An explicit operator request for one more attempt overrides the stop that applies for that attempt only. The attempt still keeps to what attempts may change, the run and paid-effect authority, and the fixed judge. Afterwards, check the stop conditions again: the spent request, or any other amendment, does not set aside later stops. For example, after the climb reaches its goal of 0 failing tests, the operator asks for exactly one more attempt with the same check and guards. Run it and record what it measures; if it ties, reject it and leave HEAD where it was, and the met goal stops the climb again.

When the climb stops, report the baseline and the best with their commits, the attempts kept and rejected, the directions tried, the exploration ID or IDs, the climb checkout, why it stopped, and any credible direction left; when none is left, say so. Onward delivery is a separate step through Closure in `orchestrating-ad-hoc-work` or `/merge-to-main`.

## Recording

- **Terms**: when the climb opens its exploration, record the agreed terms compactly as one observation, and each amendment while the exploration is active as its own observation with a fresh key. The record is history, not authority.
- **Directions**: one frontier item per direction. A settled direction that is revisited gets a fresh key, because writing a settled item back to open erases its evidence.
- **Measurements**: one fresh observation per measurement, including the baseline and any remeasurement, naming the score and the measured commit, with the guard result and the keep or reject decision where they apply. A kept attempt names the resulting climb-checkout commit. Use the observation status the tool defines for the evidence: a measurement you observed is `confirmed` whether the attempt was kept or rejected. A retry of an earlier idea names the earlier observation.
- An attempt with no valid comparison, such as a broken check or missing output, is not a rejection: record what is missing. When only the merge failed, keep the valid measurement.
- Before discarding a rejected attempt's worktree and branch, record its result and keep its check output somewhere that outlives the worktree. `/hill-climb` authorizes discarding only a rejected attempt whose result is recorded; a climb started by a plain-language request retains its rejected attempts until the operator explicitly authorizes discarding them. A kept attempt whose merge failed, an attempt with no valid comparison, and anything that is not a climb attempt stay retained unless the operator explicitly says to discard them.
- On resume, inspect the climb checkout first and confirm it is on its intended branch; then its HEAD is the current best. When no recorded measurement matches HEAD, recover that evidence or measure HEAD before comparing again. When context was lost, ask only about material terms the record and conversation leave unsettled.
- A concluded or abandoned exploration cannot be reopened. An amendment made after closure stays in the conversation and writes no state. When continuing is separately authorized, open a linked exploration as the Exploration Frontier guidance describes, and before the next attempt record there the terms, any amendments since closure in order, and references to the best measurement and the open directions.

## Review

Review Routing owns review of a kept step and of the whole climb branch. Deferring a kept step's review lets a defect sit under later steps, and a fix made afterwards changes the measured code, so the score must be re-established unless there is a concrete reason the fix cannot affect it (`verification`).
