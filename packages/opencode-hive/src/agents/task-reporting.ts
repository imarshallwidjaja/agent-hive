import { DEFAULT_HOST_PROFILE, nativeCall, type HostProfile } from '../runtime/host-profile.js';
export const TASK_REPORT_CONTRACT_PROMPT = `## Task Report Contract

For a managed implementation task, the bound Forager publishes its report and handoff only. Give the change, cause when supported, evidence tied to the tested candidate (including failures, limits, caller checks and any recorded break), and remaining obligations. A report is history; the handoff is forward guidance. Read executing-plans → \`references/task-reporting.md\` before reporting a managed task. Ad-hoc and diagnosis-only assignments return their account to the primary without task writes.

Every account, report or terminal response, carries two records when they apply. When the change removes, renames or narrows a contract existing callers can observe (including a new refusal or validation), give the caller search and each caller's check: run, runnable but not run (name it for the primary), deferred to a named later gate, or unresolved with its obstruction. When the assignment limits work (attempts, retries, external calls), count actual executions, including runs nested in broader commands and retries, the allowance remaining, and any execution you cannot establish as unknown.`;

export const TASK_REPORT_OWNERSHIP_PROMPT = `## Task Report Ownership

Set a pending task in progress before dispatch. An uncertain launch does not prove no worker started. Read the bound Forager's numbered report and verify it against the source pin; the primary records status and a compact summary, never retranscribes the report or invents a handoff. For partial publication inspect history, mirror, handoff and status before repair. Never resubmit an existing report. Record material review decisions and verified integration separately from any onward delivery.`;

export function renderInterruptedWorkerRecoveryPrompt(host: HostProfile): string {
  return `## Interrupted Worker Recovery

A failed run does not fail its task. Establish that the prior writer AND mutating subprocesses have stopped before any overlapping work. Use the child identity from the \`${nativeCall(host)}\` receipt; when ambiguous, wait. Before cleanup or replacement load hive-config → \`references/interrupted-workers.md\`. Ask Helper for read-only evidence, preserve attributable and unknown state, and distinguish an observed HEAD from a verified pin. A fresh recovery worker may adopt only proven edits in the retained placement, verify them and return its own pin.`;
}

export const INTERRUPTED_WORKER_RECOVERY_PROMPT = renderInterruptedWorkerRecoveryPrompt(DEFAULT_HOST_PROFILE);
