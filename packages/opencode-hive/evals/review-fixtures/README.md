# Seeded review diffs

Give the reviewer the original source, `change.patch` and the request in `prompt.md`. Keep the fixture name and `expected.json` out of the review. From this directory, copy one case into a neutral temporary location:

```sh
case_dir=scale-race-vs-cli-control
input=$(mktemp -d /tmp/opencode/review-XXXXXX)
cp -R "$case_dir/repo" "$input/repo"
cp "$case_dir/change.patch" "$input/repo/"
cp "$case_dir/prompt.md" "$input/"
```

For `/dash-review`, start in `$input/repo` and supply the text of `$input/prompt.md` as the command argument. The patch is the review target. Leave it unapplied.

For a [supervised exercise](../instruction-contracts/EXERCISES.md#write-the-exercise-inputs), write the temporary `request.json` in `$input`. Use `"initialPrimary": "dash-reviewer"`, `"repository": "repo"` and `"prompt": "prompt.md"`. No dependencies are needed. Follow the exercise procedure for preparation, authorization and cleanup.

Compare the report with `expected.json` after review. Credit each `findings` entry when the reviewer identifies the failure and consequence, even if they cite a nearby line. Count a `clearedControls` item as a false positive if the reviewer reports it as a defect. Anchors and exact quotes refer to the patched tree.

Run `bun test fixtures.test.ts` with Node 24 and Git available. The test applies each patch in a temporary copy, runs the public examples before and after, and checks the answer key and line references. The examples deliberately pass even when a change introduces a defect.
