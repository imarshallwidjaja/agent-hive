import type { ExplorationCounts, ExplorationFullView, ExplorationStatus, FrontierItemState, ObservationStatus } from 'hive-core';
import { explorationGraph, getNativeObservationOwnerLabel } from 'hive-core';
import { formatTimestamp } from './worklogPresentation.js';

/** The settlement a frontier target held before its current state, kept when it was reopened or replaced. */
export interface ExplorationPriorSettlement {
  state: Exclude<FrontierItemState, 'open'>;
  evidence: string | null;
  reason: string | null;
  /** Revision by which the settlement held; for a migrated v1 item it may have begun earlier. */
  since: number;
  /** Revision that reopened or replaced it. */
  until: number;
  /** The reopen note; null when a different settlement replaced it. */
  reopened: string | null;
}

/**
 * One frontier target, in stored order. `changed` marks a change recorded after the revision the tab showed before.
 * `basis` and `raisedBy` name observations by key.
 */
export interface ExplorationTargetNode {
  key: string;
  target: string;
  state: FrontierItemState;
  question: string | null;
  evidence: string | null;
  reason: string | null;
  refs: string[];
  /** Revision by which the current state held; for a migrated v1 item it may have begun earlier. */
  since: number;
  basis: string[];
  raisedBy: string | null;
  prior: ExplorationPriorSettlement | null;
  /** A basis observation was superseded, refuted or changed after this target last changed. */
  stale: boolean;
  /** Plain sentences naming each basis observation that makes the target stale; null when it is not stale. */
  staleReason: string | null;
  updatedRevision: number;
  changed: boolean;
}

/** One observation, in stored order. Its recorded status is kept as is, even when another observation supersedes it. */
export interface ExplorationObservationNode {
  key: string;
  summary: string;
  status: ObservationStatus;
  refs: string[];
  supersedes: string | null;
  supersededBy: string[];
  /** The observation at the superseded end of this one's supersedes chain, and how many links below it this one is. */
  chainRoot: string;
  chainDepth: number;
  /** Frontier targets whose basis includes this observation. */
  supports: string[];
  /** Frontier targets this observation raised. */
  raised: string[];
  updatedRevision: number;
  changed: boolean;
}

/**
 * Everything the exploration tab shows, built from one full read. Every string is recorded text and is rendered as
 * text only.
 */
export interface ExplorationViewModel {
  id: string;
  goal: string;
  subject: string | null;
  status: ExplorationStatus;
  closure: { label: 'Conclusion' | 'Reason'; text: string; closedAt: string } | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  priorExplorationId: string | null;
  counts: ExplorationCounts;
  /** Observations that another observation supersedes. */
  supersededCount: number;
  stagnantRevisions: number;
  /** The revision shown before the latest update; items changed after it are marked. Null marks nothing. */
  changedSince: number | null;
  targets: ExplorationTargetNode[];
  observations: ExplorationObservationNode[];
  untrustedNotice: string;
}

export function buildExplorationModel(view: ExplorationFullView, changedSince: number | null): ExplorationViewModel {
  const changed = (revision: number) => changedSince !== null && revision > changedSince;
  const graph = explorationGraph(view);
  const keyOf = (id: string) => id.slice(id.indexOf(':') + 1);
  const append = (map: Map<string, string[]>, key: string, value: string) => map.set(key, [...(map.get(key) ?? []), value]);
  const supersededBy = new Map<string, string[]>();
  const supports = new Map<string, string[]>();
  const raised = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const target = edge.kind === 'supersedes' ? supersededBy : edge.kind === 'basis' ? supports : raised;
    append(target, keyOf(edge.to), keyOf(edge.from));
  }
  const chains = new Map<string, { root: string; depth: number }>();
  for (const node of graph.nodes) if (node.kind === 'observation') chains.set(node.key, { root: node.root, depth: node.depth });
  const observations = new Map(view.observations.map((item) => [item.key, item]));

  /** Mirrors the stale rule in hive-core, one sentence per basis observation and condition. */
  const staleReason = (item: ExplorationFullView['frontier'][number]): string | null => {
    if (!item.stale) return null;
    const sentences: string[] = [];
    for (const key of item.basis ?? []) {
      const observation = observations.get(key)!;
      const replacements = supersededBy.get(key);
      if (replacements) sentences.push(`Basis observation ${key} is superseded by ${replacements.join(', ')}.`);
      if (observation.status === 'refuted') sentences.push(`Basis observation ${key} is recorded as refuted.`);
      if (observation.updatedRevision > item.updatedRevision) {
        sentences.push(`Basis observation ${key} changed in revision ${observation.updatedRevision}, after this target last changed in revision ${item.updatedRevision}.`);
      }
    }
    return sentences.join(' ');
  };

  const closureText = view.status === 'concluded' ? view.conclusion : view.reason;
  return {
    id: view.id,
    goal: view.goal,
    subject: view.subject ?? null,
    status: view.status,
    closure: view.status !== 'active' && closureText !== undefined && view.closedAt !== undefined
      ? { label: view.status === 'concluded' ? 'Conclusion' : 'Reason', text: closureText, closedAt: formatTimestamp(view.closedAt) }
      : null,
    revision: view.revision,
    createdAt: formatTimestamp(view.createdAt),
    updatedAt: formatTimestamp(view.updatedAt),
    updatedBy: `${view.updatedBy.agent} (${getNativeObservationOwnerLabel(view.updatedBy.owner)})`,
    priorExplorationId: view.priorExplorationId ?? null,
    counts: view.counts,
    supersededCount: supersededBy.size,
    stagnantRevisions: view.stagnantRevisions,
    changedSince,
    targets: view.frontier.map((item) => ({
      key: item.key,
      target: item.target,
      state: item.state,
      question: item.question ?? null,
      evidence: item.evidence ?? null,
      reason: item.reason ?? null,
      refs: item.refs ?? [],
      since: item.since,
      basis: item.basis ?? [],
      raisedBy: item.raisedBy ?? null,
      prior: item.prior
        ? {
          state: item.prior.state,
          evidence: item.prior.evidence ?? null,
          reason: item.prior.reason ?? null,
          since: item.prior.since,
          until: item.prior.until,
          reopened: item.prior.reopened ?? null,
        }
        : null,
      stale: item.stale,
      staleReason: staleReason(item),
      updatedRevision: item.updatedRevision,
      changed: changed(item.updatedRevision),
    })),
    observations: view.observations.map((item) => ({
      key: item.key,
      summary: item.summary,
      status: item.status,
      refs: item.refs ?? [],
      supersedes: item.supersedes ?? null,
      supersededBy: supersededBy.get(item.key) ?? [],
      chainRoot: chains.get(item.key)!.root,
      chainDepth: chains.get(item.key)!.depth,
      supports: supports.get(item.key) ?? [],
      raised: raised.get(item.key) ?? [],
      updatedRevision: item.updatedRevision,
      changed: changed(item.updatedRevision),
    })),
    untrustedNotice: view.untrustedNotice,
  };
}
