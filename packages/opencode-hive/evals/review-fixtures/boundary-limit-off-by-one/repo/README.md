# Import batches

The upload endpoint calls `acceptsBatch` with the number of rows in the file.
Each batch must contain at least one row and at most `MAX_BATCH` rows.

Run `node check.ts` with Node 24.
