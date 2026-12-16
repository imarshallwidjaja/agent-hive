const MAX_BATCH = 50;
// Accept whole batches from 1 through MAX_BATCH, inclusive.
export function acceptsBatch(rows: number) {
  return Number.isInteger(rows) && rows >= 1 && rows <= MAX_BATCH;
}
