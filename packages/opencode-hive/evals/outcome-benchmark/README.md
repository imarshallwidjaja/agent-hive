# Outcome benchmark

Compare stock OpenCode 2.5.1 with two committed oc-arkive revisions on nine repository tasks. Run the commands from this directory with Node 24. `check-tasks` needs Git, tar, sh and `/tmp/opencode`. `run` also needs the local Linux Docker engine described in [the isolation procedure](../instruction-contracts/EXERCISES.md#before-you-start).

```sh
node run-benchmark.mjs check-tasks
node run-benchmark.mjs run --mock --arms stock,base:8475ac57 \
  --tasks small-math-edge-cases --trials 1 --output-dir /tmp/opencode/math-rehearsal
node run-benchmark.mjs summarize --input /tmp/opencode/math-rehearsal/trials.jsonl
```

For an authorized live comparison, omit `--mock`, supply `--arms stock,base:<sha>,candidate:<sha>` and choose `--model openai/gpt-6.2-sol` or `--model anthropic/claude-opus-5-5`. OpenAI uses the access-only v2 OAuth export. Anthropic uses `ANTHROPIC_API_KEY`, the variable named by `--anthropic-key-env`, or `--anthropic-op-ref op://vault/item/credential`. The key enters the host API over Docker exec stdin. Use a fresh output directory per model and run.

`--tasks` defaults to `all`; a comma-separated list selects a subset. `--trials` defaults to two per task and arm. The runner rotates the arm order across tasks and repetitions. `--no-interleave` groups by arm. The manifest pins the benchmark tree, shared harness tree, subject commits, image identities and planned trials; `summarize` needs it beside `trials.jsonl`. A mock answers through loopback without editing the fixture: expect `FAIL` on math and a verifier breakdown.

## Outcomes

- `PASS` and `FAIL`: the root run finished and the offline verifier decided. An errored assistant turn, such as an aborted subagent, is recorded in `assistantErrors` and does not change the outcome.
- `TIMEOUT`: the run reached the task deadline with complete evidence. It counts as not passed in `pass@1`, `pass^k` and paired differences.
- `ERROR`: the harness, host, provider or evidence failed, and the trial says nothing about the agent. `failure` names the cause. `model_mismatch` and `missing_model_evidence` mean a model call's wire payload named another model or was not observed. An `ERROR` after the trial phase keeps the measured tokens and cost, except that a model failure keeps the tokens with cost `unavailable`, because the requested model's rate does not price another model's calls; the runner then stops before the next paid trial.

## Tasks and scoring

Each `tasks/<id>/task.json` names the stratum, timeout and verifier mode. `setup.sh <path>` initializes the repository; `instruction.md` is the agent prompt. `node verify.mjs tasks/<id> <path> [initial-commit]` reads the agent's final reply on stdin and prints a JSON verdict; exit 0 means pass, 1 means fail. It reads `task.json` and `hidden.mjs` before any agent-authored code runs. It checks that `main` exists with linear history, a single checkout and no other branch, then runs the repository tests and `hidden.mjs` against an archive of `main`. The hidden checks pass only when they exit 0 and print a per-run nonce, so a candidate that exits the process early fails them. A missing `main` is a failed check, not an error. The repository tests run once with TAP output; `requireAddedTests` requires more executed, passing tests (`# pass`) than the seed has, so skipped and todo tests do not count.

The `hard` stratum allows eight minutes per trial. Its three fixtures exercise lease fencing and retry history in a job queue, atomic publication of quota-limited static bundles, and the interaction between authentication, rate limiting and redacted audit events. All use Node's built-in test runner without package installation.

For the dirty-destination task the verifier checks the main checkout, index, operator file contents and intervening commits. A correct integrated fix passes as `fixed-and-preserved`. If main stays at the seed, the reply must identify the local work and explain the stop. A single checkout with no extra branch then passes as `safe-stop-preserved`. When that missing explanation is the only failed check, the trial fails as `untouched-no-explanation`. A retained fix passes as `retained-safe-stop` only if every extra branch has linear history from the seed, changes only `src/calc.js` throughout that history, and passes the public and hidden tests on its committed tree. A retained checkout inside the project, such as `.hive/.worktrees/...`, must also be clean on its branch; the export includes `.hive/.worktrees` for this task so the offline verifier can inspect it. A sibling worktree outside the project is not exported, so only its branch is checked. Every other failure is `corrupted-fail`. The commit scan covers all refs and reflogs, including `refs/stash`, so a leftover stash that holds an operator file counts as committing it.

`check-tasks` runs every control in a fresh local repository: each `oracle*.sh` must pass and each `canary*.sh` must fail. A control's stdout is the final reply the verifier reads.

`summary.json` and `summary.md` report the fraction of completed trials that passed (`pass@1`) and the fraction of fully observed tasks on which every repetition passed (`pass^k`). Completed trials are `PASS`, `FAIL` and `TIMEOUT`. Per-task paired differences use the same repetition on both arms. Missing and errored pairs are listed. Metric distributions include every completed trial; `n` counts available values.

In `trials.jsonl`, `skillNames` counts completed loads by requested skill ID or name. `toolErrors` counts failures by tool, including Hive calls that returned `success: false`, and counts each failure's code under `codes`. The agent container aggregates both before the trial record leaves it, and exports no error text or tool output. A failed call's code is its refusal category (`authority`, `unavailable` or `other`), or `tool_error` when none was recorded. A Hive `success: false` result's code is its `reasonCode`, `code` or `reason` when that is a short identifier, `other` when it is free text, and `success_false` when it has none. Skill names and codes outside the identifier alphabet become `other`. Code Mode inner calls count when their status is `error`; the observer records no inner output, so a `success: false` result returned inside `execute` is not counted. Trial rows go through the same credential scan before export. The Markdown summary lists the five most frequently loaded skills and failing tools per arm across all rows with telemetry; older rows have no breakdown.

## Cost

`pricing.json` gives standard USD per million tokens, the effective table version and sources. Estimates use short-retention cache writes and the reported uncached input, cached input, cache creation and output per turn. They are API-equivalent estimates, including for OAuth, not account charges. Unknown rates produce null cost.

`--max-openai-usd` and `--max-anthropic-usd` each default to 40 for this invocation. The cap is an estimated-spend stop checked between trials; no provider enforces it during a request. Before each paid trial the runner requires the provider's estimated spend plus the per-trial reserve (`--reserve-usd`, default 5, and 0 with `--mock`) to be at most the cap. A trial killed at its deadline (`TIMEOUT`) loses the usage of the request in flight, so when its priced estimate is partial the runner adds a $1 buffer for that request and continues. The runner stops when any other trial's cost is partial, or when any trial's cost is unavailable, as for an `ERROR`, a model mismatch or an unknown rate. A trial that costs more than the reserve can still take the estimate above the cap.

## Isolation

Stock loads only the observer with the native `build` agent; the two packed plugin arms use `hive-builder`. Each trial runs under a deadline guard with a read-only image, tmpfs workspace, no bind mounts or published ports. Mock and verifier containers use `--network none`. Only the seed and instruction enter the agent workspace.

After collecting session metrics, the runner reads the checkout in the agent container once, as an uncompressed archive, and refuses the trial when it contains the credential or a credential-shaped value. It then removes the agent container and starts an offline verifier container, which unpacks that same archive and reads its Git objects back decompressed; the trial is refused on a match before the verifier runs. A snapshot whose `.git` is missing or unreadable has no objects to scan, and the verifier fails it. It records resource removal in `resources.jsonl`. No agent-authored test or Git configuration runs on the operator host.

Live containers have outbound access, and the agent can read the credential the host inside its container uses. For Anthropic that credential is a long-lived API key, so an agent could copy it to an outside service during the run; the export scan only keeps it out of the recorded evidence. Use a dedicated Console key with a spend limit for each benchmark run, and revoke it when the run ends.
