---
name: hill-climbing
description: Use when the operator asks to prepare or run a hill climb (sustained improvement of a measurable goal, one kept-if-better change at a time), or invokes `/hill-climb` to run or steer one. A one-off fix or optimization request without that method does not trigger it.
---

# Hill Climbing

A hill climb improves one measurable result in steps. The climb holds one **current best**. Each attempt makes one targeted change, or one closely coupled set of changes, and is kept only when the agreed check measures it better than the current best and the guards pass. The next attempt starts from the new current best. A hill climb fits when the goal is a score an existing check produces and the route to it is unknown; a known fix or a single optimization is ordinary work.

## Authority

`/hill-climb`, or the operator's explicit request in this turn to run a hill climb, authorizes the loop below as ad-hoc work. Loading this skill, earlier history, or a bare confirmation authorizes nothing. While a conversation is preparing a climb, for example during `/grill`, use this skill to know what to settle and start nothing: no branch, notebook, or worker. A role that cannot run ad-hoc work, or that lacks the Hive worktree and exploration tools the loop uses, can still help prepare; asked to run the climb, it names what is missing and stops. A repeated `/hill-climb` steers the climb already running or retained from this conversation instead of starting another.

## Preparation

Settle with the operator only what the conversation leaves open:

- the goal, the score, and which direction is better;
- the **judge**: the check that produces the score, as a named command that project verification supplies, and the guards that must keep passing;
- what attempts may change;
- the stop conditions;
- how noise is handled when it could change a keep decision (`verification`, "Measured numbers and eval results");
- any paid or external effect the check has, which the operator names.

## The Judge Is Fixed

The climb never changes its own judge. A changed check, guard, or deciding input (fixture, dataset, threshold, environment) makes earlier measurements incomparable. When the check is missing or unsuitable, stop the climb and name the separate `project-verification` work that would supply it. Nothing inside the climb repairs or changes the check or the guards, including the small in-work improvement `project-verification` otherwise allows. Identify the fixed judge in each attempt's handoff. Before an attempt is merged or its score adopted, confirm that its diff leaves the check, the guards, and their deciding inputs unchanged.

## Setup

Your repository-backed placement rules resolve the climb's immediate target as a retained work branch, the **climb checkout**. Its HEAD is the current best. Measure the baseline there. Open one exploration as the climb's notebook; the Exploration Frontier guidance owns how explorations are opened, resumed, and closed.

## The Loop

1. Analyse what limits the result now. Use `systematic-debugging` for an unexplained failure, not for every rejected score.
2. Run each attempt as an implementation lane that targets the climb checkout, because a winning attempt must be mergeable; an Experiment placement never merges. `orchestrating-ad-hoc-work` owns lanes, pins, drift, merge, and cleanup.
3. Measure the tree that would actually be kept against the current best. When the climb checkout moved after the attempt started, for example because another attempt was kept, reconcile the attempt and measure again before keeping it.
4. Keep or reject. Only a change that the judge measured as better than the current best, with the guards passing, is merged into the climb checkout. Every measurement needs the actual check output and the exact commit it ran on (`verification`). Decide whose measurement decides, such as the attempt worker's own run or a separate run; a wrong kept number becomes the bar for every later attempt.

A route that must first make the result worse before it can improve is a different strategy: report it, and keep none of its worsening steps.

## Recording

- **Directions**: one frontier item per direction. A settled direction that is revisited gets a fresh key, because writing a settled item back to open erases its evidence.
- **Measurements**: one fresh observation per measurement, including the baseline and any remeasurement, naming the score and the measured commit, with the guard result and the keep or reject decision where they apply. A kept attempt names the resulting climb-checkout commit. Use the observation status the tool defines for the evidence: a measurement you observed is `confirmed` whether the attempt was kept or rejected. A retry of an earlier idea names the earlier observation.
- An attempt with no valid comparison, such as a broken check or missing output, is not a rejection: record what is missing. When only the merge failed, keep the valid measurement.
- Before discarding a rejected attempt's worktree and branch, record its result and keep its check output somewhere that outlives the worktree. `/hill-climb` authorizes discarding only a rejected attempt whose result is recorded; a climb started by a plain-language request retains its rejected attempts until the operator explicitly authorizes discarding them. A kept attempt whose merge failed, an attempt with no valid comparison, and anything that is not a climb attempt stay retained unless the operator explicitly says to discard them.
- On resume, inspect the climb checkout first and confirm it is on its intended branch; then its HEAD is the current best. When no recorded measurement matches HEAD, recover that evidence or measure HEAD before comparing again.
- When the climb continues in a linked exploration, carry forward the best measurement by reference and the open directions.

## Review

Review Routing owns review of a kept step and of the whole climb branch. Deferring a kept step's review lets a defect sit under later steps, and a fix made afterwards changes the measured code, so the score must be re-established unless there is a concrete reason the fix cannot affect it (`verification`).

## Stop and Report

Stop when the goal is met, no credible direction is left, or a limit the operator set is reached. Report the baseline and the best with their commits, the attempts kept and rejected, the directions tried, the exploration ID or IDs, the climb checkout, why the climb stopped, and any credible direction left; when none is left, say so. Onward delivery is a separate step through Closure in `orchestrating-ad-hoc-work` or `/merge-to-main`.
