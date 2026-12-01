/**
 * The exploration tab's document. The host sends the record only through `postMessage`, so no recorded text is ever
 * part of this HTML, and the script builds every element with `textContent`. The policy allows only this document's
 * nonce-tagged style and script: no network, images, frames, forms or other sources.
 */
export function renderExplorationHtml(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Exploration</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main id="app" aria-busy="true"><p class="loading">Reading the exploration record...</p></main>
<div id="announcer" class="visually-hidden" aria-live="polite"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

const STYLE = `
body.vscode-light, body.vscode-high-contrast-light { color-scheme: light; }
body.vscode-dark, body.vscode-high-contrast:not(.vscode-high-contrast-light) { color-scheme: dark; }
body {
  margin: 0;
  padding: 0 1.25rem 2rem;
  font-family: var(--vscode-font-family, system-ui, sans-serif);
  font-size: var(--vscode-font-size, 13px);
  line-height: 1.5;
  color: var(--vscode-foreground, CanvasText);
  background: var(--vscode-editor-background, Canvas);
  overflow-wrap: anywhere;
}
::selection { background: var(--vscode-editor-selectionBackground, Highlight); }
code { font-family: var(--vscode-editor-font-family, ui-monospace, monospace); font-size: 0.92em; overflow-wrap: anywhere; }
:focus-visible { outline: 2px solid var(--vscode-focusBorder, Highlight); outline-offset: 2px; }
.visually-hidden { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.loading, .muted, .frame-note, .untrusted, .hint, .chain-hint { color: var(--vscode-descriptionForeground, GrayText); }
h1.goal { font-size: 1.4em; font-weight: 600; line-height: 1.3; margin: 1.25rem 0 0.75rem; max-inline-size: 72ch; text-wrap: balance; }
.meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 1rem; margin: 0 0 0.5rem; }
.meta { margin: 0; }
.meta > span + span::before { content: "\\00B7"; margin-inline: 0.5em; color: var(--vscode-descriptionForeground, GrayText); }
.meta .status-word { font-weight: 600; }
button.disclosure {
  color: var(--vscode-textLink-foreground, LinkText);
  background: none;
  border: 0;
  padding: 0.2rem 0.25rem;
  min-block-size: 24px;
  cursor: pointer;
}
button.disclosure::before { content: "\\25B8"; display: inline-block; inline-size: 1em; }
button.disclosure[aria-expanded="true"]::before { transform: rotate(90deg); }
button.disclosure:hover { text-decoration: underline; }
.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.1rem 1rem; margin: 0 0 0.75rem; }
.facts[hidden] { display: none; }
.strip { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.5rem 1rem; align-items: baseline; margin: 0.75rem 0; max-inline-size: 80ch; }
.strip-label { color: var(--vscode-descriptionForeground, GrayText); }
.strip-values { display: flex; flex-direction: column; gap: 0.25rem; min-inline-size: 0; }
.strip-legend { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 1rem; }
.segments { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; margin: 0; padding: 0; list-style: none; }
.segment { display: flex; align-items: baseline; gap: 0.35rem; white-space: nowrap; }
.segment .marker { align-self: center; margin: 0; }
.segment .count { font-variant-numeric: tabular-nums; font-weight: 600; }
.segment.zero { color: var(--vscode-descriptionForeground, GrayText); }
.segment.zero .count { font-weight: 400; }
.segment.zero .marker { opacity: 0.6; }
.strip-note { color: var(--vscode-descriptionForeground, GrayText); white-space: nowrap; }
/* Every bar starts from zero width, so the free space, and with it each bar's width, follows its count alone. */
.track { display: flex; gap: 2px; block-size: 3px; }
.track > span { flex-basis: 0; min-inline-size: 0; background: var(--state, CanvasText); }
.facts dt { color: var(--vscode-descriptionForeground, GrayText); }
.facts dd { margin: 0; min-inline-size: 0; }
.live { margin: 0 0 0.25rem; max-inline-size: 80ch; }
.live strong { font-weight: 600; }
.changes { margin: 0 0 0.25rem; color: var(--vscode-textLink-foreground, LinkText); }
.closure { margin: 1rem 0; max-inline-size: 76ch; }
.closure h2 { font-size: 1em; font-weight: 600; margin: 0 0 0.25rem; }
.prose { white-space: pre-wrap; margin: 0; max-inline-size: 76ch; }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.75rem 0; }
button { font: inherit; }
button.action {
  color: var(--vscode-button-secondaryForeground, ButtonText);
  background: var(--vscode-button-secondaryBackground, ButtonFace);
  border: 1px solid var(--vscode-button-border, var(--vscode-contrastBorder, transparent));
  border-radius: 2px;
  padding: 0.25rem 0.75rem;
  min-block-size: 26px;
  max-inline-size: 100%;
  text-align: start;
  cursor: pointer;
}
button.action:hover { background: var(--vscode-button-secondaryHoverBackground, ButtonFace); }
.notice {
  margin: 0 0 0.75rem;
  padding: 0.4rem 0.75rem;
  color: var(--vscode-inputValidation-warningForeground, inherit);
  background: var(--vscode-inputValidation-warningBackground, transparent);
  border: 1px solid var(--vscode-inputValidation-warningBorder, CanvasText);
  max-inline-size: 76ch;
}
.untrusted { margin: 0 0 1.25rem; font-size: 0.92em; max-inline-size: 80ch; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) clamp(15em, 32%, 24em); gap: 1.5rem; align-items: start; }
.map { min-inline-size: 0; }
.frame { border: 1px solid var(--vscode-panel-border, GrayText); padding: 0.75rem 1rem 1rem; margin: 0 0 1.25rem; min-inline-size: 0; }
.frame-title { font-size: 1.05em; font-weight: 600; margin: 0; }
.frame-note { margin: 0.15rem 0 0.75rem; max-inline-size: 76ch; }
.subhead { font-size: 1em; font-weight: 600; margin: 1rem 0 0.5rem; }
[role="group"] > .subhead:first-child { margin-block-start: 0; }
.empty { margin: 0; color: var(--vscode-descriptionForeground, GrayText); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(14em, 100%), 1fr)); gap: 0.5rem; }
button.node {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.15rem 0.5rem;
  align-content: start;
  min-inline-size: 0;
  text-align: start;
  color: var(--vscode-editorWidget-foreground, var(--vscode-foreground, CanvasText));
  background: var(--vscode-editorWidget-background, Canvas);
  border: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, var(--vscode-panel-border, GrayText)));
  border-radius: 3px;
  padding: 0.45rem 0.6rem;
  min-block-size: 2.75rem;
  cursor: pointer;
}
button.node:hover {
  color: var(--vscode-list-hoverForeground, var(--vscode-editorWidget-foreground, var(--vscode-foreground, CanvasText)));
  background: var(--vscode-list-hoverBackground, Canvas);
}
button.node[aria-pressed="true"] {
  color: var(--vscode-list-activeSelectionForeground, var(--vscode-foreground, CanvasText));
  background: var(--vscode-list-activeSelectionBackground, Canvas);
  border-color: var(--vscode-list-activeSelectionForeground, var(--vscode-contrastActiveBorder, CanvasText));
}
button.node[aria-pressed="true"] .node-meta, button.node[aria-pressed="true"] .changed-tag, button.node[aria-pressed="true"] .stale-tag { color: inherit; }
button.node.changed { border-style: dashed; border-color: var(--vscode-charts-blue, LinkText); }
.node-label { display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
.node-meta { grid-column: 2; display: flex; flex-wrap: wrap; gap: 0.1rem 0.6rem; font-size: 0.92em; color: var(--vscode-descriptionForeground, GrayText); }
.changed-tag { color: var(--vscode-textLink-foreground, LinkText); font-weight: 600; }
.stale-tag { color: var(--vscode-editorWarning-foreground, CanvasText); border: 1px solid currentColor; border-radius: 2px; padding: 0 0.3em; line-height: 1.35; }
.selected-tag { font-weight: 600; }
.state-open, .status-hypothesis { --state: var(--vscode-charts-yellow, CanvasText); }
.state-covered, .status-confirmed { --state: var(--vscode-charts-green, CanvasText); }
.state-blocked, .status-refuted { --state: var(--vscode-charts-red, CanvasText); }
.state-dropped { --state: var(--vscode-disabledForeground, GrayText); }
.marker { flex: none; inline-size: 0.7rem; block-size: 0.7rem; margin-block-start: 0.3em; box-sizing: border-box; border: 2px solid currentColor; color: var(--state, CanvasText); }
.state-open .marker, .state-covered .marker { border-radius: 50%; }
.state-covered .marker, .state-blocked .marker, .status-confirmed .marker { background: currentColor; }
.state-dropped .node-label { opacity: 0.85; }
.status-confirmed .marker, .status-hypothesis .marker, .status-refuted .marker { transform: rotate(45deg) scale(0.85); }
.chain-scroll { overflow-x: auto; margin: 0 -6px 0.25rem; padding: 6px; }
.chain-scroll.overflowing { border-inline: 1px dashed var(--vscode-descriptionForeground, GrayText); }
.chain { position: relative; display: grid; gap: 0.5rem 3em; align-items: center; min-inline-size: min-content; }
.chain-hint { margin: 0 0 0.75rem; font-size: 0.92em; }
.chain-hint[hidden] { display: none; }
.edges { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; overflow: visible; pointer-events: none; color: var(--vscode-descriptionForeground, GrayText); }
.edges path.edge { fill: none; stroke: currentColor; stroke-width: 1.5; }
.edges path.head { fill: currentColor; }
.detail {
  position: sticky;
  inset-block-start: 0.75rem;
  max-block-size: calc(100vh - 1.5rem);
  overflow: auto;
  color: var(--vscode-editorWidget-foreground, var(--vscode-foreground, CanvasText));
  background: var(--vscode-editorWidget-background, transparent);
  border: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, var(--vscode-panel-border, GrayText)));
  padding: 0.75rem 1rem;
}
.detail h2 { font-size: 1em; font-weight: 600; margin: 0 0 0.5rem; }
.detail h3 { font-size: 1em; font-weight: 600; margin: 1rem 0 0.25rem; }
.detail-title { font-weight: 600; margin: 0 0 0.75rem; }
.detail dl { margin: 0; }
.detail dt { color: var(--vscode-descriptionForeground, GrayText); margin-block-start: 0.5rem; }
.detail dd { margin: 0; }
.relation { display: flex; flex-wrap: wrap; gap: 0.35rem; padding: 2px; }
.prior > p { margin: 0.5rem 0 0; }
.refs { margin: 0.25rem 0 0; padding-inline-start: 1.25rem; }
.refs li { margin: 0.15rem 0; }
.hint { margin: 0; font-size: 0.92em; }
@media (max-width: 640px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .detail { position: static; max-block-size: none; }
}
@media (max-width: 420px) {
  body { padding: 0 0.6rem 1.5rem; }
  .frame { padding: 0.5rem 0.6rem 0.75rem; }
  .facts { grid-template-columns: minmax(0, 1fr); }
  .facts dd { margin-block-end: 0.25rem; }
}
@media (max-width: 560px) {
  .strip { grid-template-columns: minmax(0, 1fr); gap: 0.15rem; }
  .strip-values { margin-block-end: 0.4rem; }
}
@media (forced-colors: active) {
  :focus-visible { outline-color: CanvasText; }
  .segment.zero { color: GrayText; }
  .track > span { forced-color-adjust: none; background: CanvasText; }
  button.node[aria-pressed="true"] { forced-color-adjust: none; color: HighlightText; background: Highlight; border-color: HighlightText; }
  .marker { forced-color-adjust: none; color: CanvasText; }
  button.node[aria-pressed="true"] .marker { color: HighlightText; }
  .edges { color: CanvasText; }
}
`;

const SCRIPT = `
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const announcer = document.getElementById('announcer');
  // Key order is the order of the state strip and of the frontier groups.
  const TARGET_STATES = { open: 'Open', blocked: 'Blocked', covered: 'Covered', dropped: 'Dropped' };
  const OBSERVATION_STATUSES = { confirmed: 'Confirmed', hypothesis: 'Hypothesis', refuted: 'Refuted' };
  const EXPLORATION_STATUSES = { active: 'Active', concluded: 'Concluded', abandoned: 'Abandoned' };
  const NAVIGATION_KEYS = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];

  // What the tab restores after an update, and after VS Code discards the hidden webview and loads it again.
  const saved = vscode.getState() || {};
  const view = {
    selected: typeof saved.selected === 'string' ? saved.selected : null,
    focus: typeof saved.focus === 'string' ? saved.focus : null,
    scroll: readScroll(saved.scroll),
    // Whether the record details under the status line are shown.
    details: saved.details === true,
  };
  let model = null;
  let nodes = new Map();
  let edgeSets = [];
  let firstRender = true;
  let markerCount = 0;

  /** Chain scroll positions keyed by the chain's root observation key, which may be any recorded text. */
  function chainMap() { return Object.create(null); }

  function readScroll(value) {
    const scroll = { page: 0, detail: 0, chains: chainMap() };
    if (!value || typeof value !== 'object') return scroll;
    if (typeof value.page === 'number') scroll.page = value.page;
    if (typeof value.detail === 'number') scroll.detail = value.detail;
    if (value.chains && typeof value.chains === 'object') {
      for (const key of Object.keys(value.chains)) if (typeof value.chains[key] === 'number') scroll.chains[key] = value.chains[key];
    }
    return scroll;
  }

  function el(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function byFocusKey(key) {
    return Array.from(app.querySelectorAll('[data-focus-key]')).find(function (e) { return e.dataset.focusKey === key; });
  }

  function focusInside() {
    const active = document.activeElement;
    return !!active && active !== app && app.contains(active);
  }

  function focusedKey() {
    return focusInside() && document.activeElement.dataset ? document.activeElement.dataset.focusKey || null : null;
  }

  function currentScroll() {
    const scroll = { page: window.scrollY, detail: 0, chains: chainMap() };
    const detail = document.getElementById('detail');
    if (detail) scroll.detail = detail.scrollTop;
    for (const chain of Array.from(app.querySelectorAll('.chain-scroll'))) scroll.chains[chain.dataset.chain] = chain.scrollLeft;
    return scroll;
  }

  function persist() {
    // Before the first render the document holds nothing to read, so the saved place is kept as it was.
    if (!firstRender) {
      if (model) view.scroll = currentScroll();
      view.focus = focusedKey();
    }
    vscode.setState({ selected: view.selected, focus: view.focus, scroll: view.scroll, details: view.details });
  }

  let persistQueued = false;
  function schedulePersist() {
    if (persistQueued) return;
    persistQueued = true;
    requestAnimationFrame(function () { persistQueued = false; persist(); });
  }
  // Scroll events do not bubble, so one capturing listener sees the page, the details pane and every chain.
  document.addEventListener('scroll', schedulePersist, { capture: true, passive: true });
  document.addEventListener('focusin', persist);
  // VS Code discards a hidden tab's webview; save its place before it goes.
  document.addEventListener('visibilitychange', persist);
  window.addEventListener('pagehide', persist);

  function announce(text) {
    announcer.textContent = '';
    requestAnimationFrame(function () { announcer.textContent = text; });
  }

  function actionButton(label, focusKey, onClick) {
    const button = el('button', 'action', label);
    button.type = 'button';
    button.dataset.focusKey = focusKey;
    button.addEventListener('click', onClick);
    return button;
  }

  function refreshButton() {
    return actionButton('Refresh', 'refresh', function () { vscode.postMessage({ type: 'refresh' }); });
  }

  function fact(list, term, value, asCode) {
    list.append(el('dt', '', term));
    const dd = el('dd');
    dd.append(asCode ? el('code', '', value) : document.createTextNode(value));
    list.append(dd);
  }

  function nodeKey(kind, key) { return kind + ':' + key; }

  /**
   * One row of the state strip: a legend line with each state's node marker, name and count, over a bar whose segment
   * for each state is as wide as that state's share of the row's total. The bar repeats the legend's numbers, so
   * assistive technology reads only the legend.
   */
  function stripRow(term, prefix, names, counts, note) {
    const values = el('div', 'strip-values');
    const legend = el('div', 'strip-legend');
    const list = el('ul', 'segments');
    const track = el('div', 'track');
    track.setAttribute('aria-hidden', 'true');
    for (const state of Object.keys(names)) {
      const count = counts[state];
      const segment = el('li', 'segment ' + prefix + state + (count ? '' : ' zero'));
      const marker = el('span', 'marker');
      marker.setAttribute('aria-hidden', 'true');
      segment.append(marker, el('span', '', names[state]), el('span', 'count', count));
      list.append(segment);
      if (count) {
        const bar = el('span', prefix + state);
        bar.style.flexGrow = String(count);
        track.append(bar);
      }
    }
    legend.append(list);
    if (note) legend.append(el('span', 'strip-note', note));
    values.append(legend);
    if (track.childElementCount) values.append(track);
    return [el('span', 'strip-label', term), values];
  }

  function stateStrip(m) {
    const strip = el('section', 'strip');
    strip.setAttribute('aria-label', 'Recorded states');
    strip.append.apply(strip, stripRow('Frontier', 'state-', TARGET_STATES, m.counts, m.counts.stale ? m.counts.stale + ' stale' : ''));
    strip.append.apply(strip, stripRow('Observations', 'status-', OBSERVATION_STATUSES, m.counts, m.supersededCount ? m.supersededCount + ' superseded' : ''));
    return strip;
  }

  function header(m) {
    const head = el('header', 'head');
    head.append(el('h1', 'goal', m.goal));
    if (m.closure) {
      const closure = el('section', 'closure');
      closure.append(el('h2', '', m.closure.label), el('p', 'prose', m.closure.text));
      head.append(closure);
    }
    const metaRow = el('div', 'meta-row');
    const meta = el('p', 'meta');
    meta.append(el('span', 'status-word', EXPLORATION_STATUSES[m.status] || m.status), el('span', '', 'Revision ' + m.revision));
    if (m.status === 'active' && m.stagnantRevisions > 0) meta.append(el('span', '', m.stagnantRevisions + ' revisions since recorded progress'));
    const facts = el('dl', 'facts');
    facts.id = 'record-details';
    facts.hidden = !view.details;
    fact(facts, 'Exploration', m.id, true);
    if (m.subject) fact(facts, 'Subject', m.subject);
    fact(facts, 'Created', m.createdAt);
    fact(facts, 'Last update', m.updatedAt + ' by ' + m.updatedBy);
    if (m.closure) fact(facts, 'Closed', m.closure.closedAt);
    const toggle = el('button', 'disclosure', 'Record details');
    toggle.type = 'button';
    toggle.dataset.focusKey = 'record-details';
    toggle.setAttribute('aria-controls', facts.id);
    toggle.setAttribute('aria-expanded', String(view.details));
    toggle.addEventListener('click', function () {
      view.details = !view.details;
      facts.hidden = !view.details;
      toggle.setAttribute('aria-expanded', String(view.details));
      persist();
    });
    metaRow.append(meta, toggle);
    head.append(metaRow, facts, stateStrip(m));

    const live = el('p', 'live');
    if (m.status === 'active') {
      live.append(el('strong', '', 'Live. '), document.createTextNode('This tab reads the record again when its file changes and when you return to it. It shows what agents recorded, not whether an agent is still working.'));
    } else {
      live.append(el('strong', '', 'Closed. '), document.createTextNode('This exploration is final and its record no longer changes. A follow-up is a new exploration that names it as prior.'));
    }
    head.append(live);
    if (m.changedSince !== null) {
      const changed = m.targets.filter(function (t) { return t.changed; }).length + m.observations.filter(function (o) { return o.changed; }).length;
      head.append(el('p', 'changes', changed > 0
        ? 'Dashed outlines mark ' + changed + (changed === 1 ? ' item' : ' items') + ' changed after revision ' + m.changedSince + '.'
        : 'Revision ' + m.revision + ' recorded no target or observation change since revision ' + m.changedSince + '.'));
    }
    const actions = el('div', 'actions');
    actions.append(refreshButton());
    if (m.priorExplorationId) {
      const prior = actionButton('', 'prior', function () { vscode.postMessage({ type: 'openPrior' }); });
      prior.append(document.createTextNode('Open prior exploration '), el('code', '', m.priorExplorationId));
      actions.append(prior);
    }
    head.append(actions);
    const notice = el('p', 'notice');
    notice.hidden = true;
    head.append(notice, el('p', 'untrusted', m.untrustedNotice));
    return head;
  }

  function nodeButton(kind, key, classes, label, meta, changedRevision) {
    const button = el('button', 'node ' + classes);
    button.type = 'button';
    button.tabIndex = -1;
    button.dataset.focusKey = nodeKey(kind, key);
    button.setAttribute('aria-pressed', 'false');
    const marker = el('span', 'marker');
    marker.setAttribute('aria-hidden', 'true');
    const metaRow = el('span', 'node-meta');
    for (const part of meta) metaRow.append(part);
    if (changedRevision !== null) metaRow.append(el('span', 'changed-tag', 'Changed in revision ' + changedRevision));
    // A visible word, so selection never depends on colour and stays distinct from the focus outline.
    const selectedTag = el('span', 'selected-tag', 'Selected');
    selectedTag.setAttribute('aria-hidden', 'true');
    selectedTag.hidden = true;
    metaRow.append(selectedTag);
    button.append(marker, el('span', 'node-label', label), metaRow);
    button.addEventListener('click', function () { select(button.dataset.focusKey, false); });
    return button;
  }

  function targetButton(t) {
    const state = TARGET_STATES[t.state] ? t.state : 'unknown';
    const meta = [el('span', '', TARGET_STATES[t.state] || t.state), el('code', '', t.key)];
    if (t.stale) meta.push(el('span', 'stale-tag', 'Stale'));
    return nodeButton('t', t.key, 'target state-' + state + (t.changed ? ' changed' : ''), t.target, meta, t.changed ? t.updatedRevision : null);
  }

  function observationButton(o) {
    const status = OBSERVATION_STATUSES[o.status] ? o.status : 'unknown';
    const meta = [el('span', '', OBSERVATION_STATUSES[o.status] || o.status), el('code', '', o.key)];
    if (o.supersedes !== null) meta.push(el('span', '', 'Supersedes ' + o.supersedes));
    if (o.supersededBy.length) meta.push(el('span', '', 'Superseded by ' + o.supersededBy.join(', ')));
    return nodeButton('o', o.key, 'observation status-' + status + (o.changed ? ' changed' : ''), o.summary, meta, o.changed ? o.updatedRevision : null);
  }

  function nodeGroup(label, focusKey) {
    const group = el('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    group.dataset.group = focusKey;
    group.addEventListener('keydown', function (event) {
      // Modified keys stay with the editor and the browser, for their own shortcuts.
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!NAVIGATION_KEYS.includes(event.key)) return;
      const buttons = Array.from(group.querySelectorAll('button.node'));
      const index = buttons.indexOf(document.activeElement);
      if (index < 0) return;
      event.preventDefault();
      let next = index;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = buttons.length - 1;
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = Math.min(buttons.length - 1, index + 1);
      else next = Math.max(0, index - 1);
      select(buttons[next].dataset.focusKey, true);
    });
    return group;
  }

  /** Observations grouped into supersedes chains by the chain root and depth the host computed. */
  function supersedesChains(observations) {
    const trees = new Map();
    for (const o of observations) {
      if (!trees.has(o.chainRoot)) trees.set(o.chainRoot, []);
      trees.get(o.chainRoot).push(o);
    }
    const linked = [];
    const unlinked = [];
    for (const [root, members] of trees) {
      if (members.length === 1) unlinked.push(members[0]);
      else linked.push({ root: root, members: members });
    }
    return { linked: linked, unlinked: unlinked };
  }

  function svgElement(name) { return document.createElementNS('http://www.w3.org/2000/svg', name); }

  function chainView(tree) {
    const scroll = el('div', 'chain-scroll');
    scroll.dataset.chain = tree.root;
    const chain = el('div', 'chain');
    const columns = Math.max.apply(null, tree.members.map(function (o) { return o.chainDepth; })) + 1;
    chain.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(min(13em, 70vw), 18em))';
    const svg = svgElement('svg');
    svg.setAttribute('class', 'edges');
    svg.setAttribute('aria-hidden', 'true');
    const markerId = 'supersedes-head-' + (++markerCount);
    const defs = svgElement('defs');
    const marker = svgElement('marker');
    marker.setAttribute('id', markerId);
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '9');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto');
    const head = svgElement('path');
    head.setAttribute('class', 'head');
    head.setAttribute('d', 'M0,0 L10,5 L0,10 z');
    marker.append(head);
    defs.append(marker);
    svg.append(defs);
    const rows = new Map();
    const buttons = new Map();
    const ordered = tree.members.slice().sort(function (a, b) { return a.chainDepth - b.chainDepth; });
    for (const o of ordered) {
      const button = observationButton(o);
      const row = (rows.get(o.chainDepth) || 0) + 1;
      rows.set(o.chainDepth, row);
      button.style.gridColumn = String(o.chainDepth + 1);
      button.style.gridRow = String(row);
      buttons.set(o.key, button);
      chain.append(button);
    }
    // One path per link, made once; layout changes only move it.
    const edges = [];
    for (const o of tree.members) {
      const to = o.supersedes !== null ? buttons.get(o.supersedes) : undefined;
      if (!to) continue;
      const path = svgElement('path');
      path.setAttribute('class', 'edge');
      path.setAttribute('marker-end', 'url(#' + markerId + ')');
      svg.append(path);
      edges.push({ from: buttons.get(o.key), to: to, path: path });
    }
    chain.append(svg);
    scroll.append(chain);
    const hint = el('p', 'chain-hint', 'This chain is wider than the tab. Scroll it sideways, or move through its observations with the arrow keys.');
    hint.hidden = true;
    edgeSets.push({ scroll: scroll, chain: chain, edges: edges, hint: hint });
    const wrapper = el('div', 'chain-wrap');
    wrapper.append(scroll, hint);
    return wrapper;
  }

  /** Moves every link to its nodes' current boxes and marks chains wider than the tab. */
  function layoutChains() {
    for (const set of edgeSets) {
      const box = set.chain.getBoundingClientRect();
      for (const edge of set.edges) {
        const a = edge.from.getBoundingClientRect();
        const b = edge.to.getBoundingClientRect();
        const x1 = a.left - box.left;
        const y1 = a.top + a.height / 2 - box.top;
        const x2 = b.right - box.left;
        const y2 = b.top + b.height / 2 - box.top;
        const bend = Math.max(16, (x1 - x2) / 2);
        edge.path.setAttribute('d', 'M' + x1 + ',' + y1 + ' C' + (x1 - bend) + ',' + y1 + ' ' + (x2 + bend) + ',' + y2 + ' ' + (x2 + 1) + ',' + y2);
      }
      const overflowing = set.scroll.scrollWidth > set.scroll.clientWidth + 1;
      // A chain can take focus only while it scrolls; if it held focus when it stops scrolling, one of its nodes does.
      const heldFocus = document.activeElement === set.scroll;
      set.scroll.classList.toggle('overflowing', overflowing);
      set.hint.hidden = !overflowing;
      if (overflowing) {
        set.scroll.tabIndex = 0;
        set.scroll.dataset.focusKey = 'chain:' + set.scroll.dataset.chain;
        set.scroll.setAttribute('role', 'region');
        set.scroll.setAttribute('aria-label', 'Supersedes chain from ' + set.scroll.dataset.chain + ', scrolls sideways');
      } else {
        set.scroll.removeAttribute('tabindex');
        set.scroll.removeAttribute('role');
        set.scroll.removeAttribute('aria-label');
        delete set.scroll.dataset.focusKey;
        if (heldFocus) chainNode(set.scroll.dataset.chain).focus({ preventScroll: true });
      }
    }
  }
  new ResizeObserver(function () { layoutChains(); }).observe(app);

  function mapView(m) {
    const map = el('section', 'map');
    map.setAttribute('aria-label', 'Exploration map');
    const frontier = el('div', 'frame');
    frontier.append(el('h2', 'frame-title', 'Frontier'),
      el('p', 'frame-note', 'The targets this goal must settle, grouped by state, in recorded order within each group. A target\\'s links to observations are listed in Details.'));
    if (m.targets.length) {
      const group = nodeGroup('Frontier targets', 'targets');
      for (const state of Object.keys(TARGET_STATES)) {
        const members = m.targets.filter(function (t) { return t.state === state; });
        if (!members.length) continue;
        group.append(el('h3', 'subhead', TARGET_STATES[state] + ' (' + members.length + ')'));
        const grid = el('div', 'grid');
        for (const t of members) grid.append(targetButton(t));
        group.append(grid);
      }
      frontier.append(group);
    } else {
      frontier.append(el('p', 'empty', 'No frontier targets recorded yet.'));
    }
    const observations = el('div', 'frame');
    observations.append(el('h2', 'frame-title', 'Observations'),
      el('p', 'frame-note', 'An arrow points from an observation to the one it supersedes. Each keeps the status it was recorded with.'));
    if (m.observations.length) {
      const group = nodeGroup('Observations', 'observations');
      const forest = supersedesChains(m.observations);
      if (forest.linked.length) {
        group.append(el('h3', 'subhead', 'Linked by supersedes'));
        for (const tree of forest.linked) group.append(chainView(tree));
      }
      if (forest.unlinked.length) {
        group.append(el('h3', 'subhead', 'Not linked'));
        const grid = el('div', 'grid');
        for (const o of forest.unlinked) grid.append(observationButton(o));
        group.append(grid);
      }
      observations.append(group);
    } else {
      observations.append(el('p', 'empty', 'No observations recorded yet.'));
    }
    map.append(frontier, observations);
    return map;
  }

  function references(container, refs) {
    container.append(el('h3', '', 'References'));
    if (!refs.length) {
      container.append(el('p', 'muted', 'None recorded.'));
      return;
    }
    container.append(el('p', 'hint', 'Shown as recorded text. The viewer does not open them.'));
    const list = el('ul', 'refs');
    for (const ref of refs) {
      const item = el('li');
      item.append(el('code', '', ref));
      list.append(item);
    }
    container.append(list);
  }

  function detailRow(list, term, value, prose) {
    if (value === null || value === undefined) return;
    list.append(el('dt', '', term));
    const dd = el('dd');
    if (typeof value === 'string') dd.append(prose ? el('p', 'prose', value) : document.createTextNode(value));
    else dd.append(value);
    list.append(dd);
  }

  function changedText(item) {
    let text = 'Revision ' + item.updatedRevision;
    if (item.changed && model.changedSince !== null) text += ', newer than revision ' + model.changedSince + ' shown before';
    return text;
  }

  /** A button that selects a linked target ('t') or observation ('o'). */
  function relationButton(term, kind, key) {
    const button = actionButton('', 'relation:' + term + ':' + nodeKey(kind, key), function () { select(nodeKey(kind, key), true); });
    button.setAttribute('aria-label', 'Go to ' + (kind === 't' ? 'target ' : 'observation ') + key);
    button.append(el('code', '', key));
    return button;
  }

  function relationRow(list, term, kind, keys) {
    if (!keys.length) return;
    const relation = el('div', 'relation');
    for (const key of keys) relation.append(relationButton(term, kind, key));
    detailRow(list, term, relation);
  }

  function priorSettlement(prior) {
    const section = el('section', 'prior');
    section.append(el('h3', '', 'Prior settlement'));
    const list = el('dl');
    detailRow(list, 'State', (TARGET_STATES[prior.state] || prior.state) + ' by revision ' + prior.since);
    detailRow(list, 'Evidence', prior.evidence, true);
    detailRow(list, 'Reason', prior.reason, true);
    section.append(list);
    section.append(prior.reopened !== null
      ? el('p', 'prose', 'Reopened in revision ' + prior.until + ': ' + prior.reopened)
      : el('p', '', 'Replaced in revision ' + prior.until));
    return section;
  }

  function renderDetail() {
    const detail = document.getElementById('detail');
    if (!detail) return;
    const content = [];
    const selected = view.selected ? nodes.get(view.selected) : undefined;
    if (!selected) {
      content.push(el('h2', '', 'Details'), el('p', 'muted', 'Select a target or observation to read its question, evidence, reason, links and references.'));
    } else if (selected.kind === 'target') {
      const t = selected.item;
      const heading = el('h2', '', 'Target ');
      heading.append(el('code', '', t.key));
      const list = el('dl');
      detailRow(list, 'State', (TARGET_STATES[t.state] || t.state) + ' by revision ' + t.since);
      detailRow(list, 'Stale', t.staleReason, true);
      detailRow(list, 'Question', t.question, true);
      detailRow(list, 'Evidence', t.evidence, true);
      detailRow(list, 'Reason', t.reason, true);
      relationRow(list, 'Basis', 'o', t.basis);
      if (t.raisedBy !== null) relationRow(list, 'Raised by', 'o', [t.raisedBy]);
      detailRow(list, 'Last changed', changedText(t));
      content.push(heading, el('p', 'detail-title', t.target), list);
      if (t.prior) content.push(priorSettlement(t.prior));
    } else {
      const o = selected.item;
      const heading = el('h2', '', 'Observation ');
      heading.append(el('code', '', o.key));
      const list = el('dl');
      detailRow(list, 'Recorded status', OBSERVATION_STATUSES[o.status] || o.status);
      if (o.supersedes !== null) relationRow(list, 'Supersedes', 'o', [o.supersedes]);
      relationRow(list, 'Superseded by', 'o', o.supersededBy);
      relationRow(list, 'Supports', 't', o.supports);
      relationRow(list, 'Raised', 't', o.raised);
      detailRow(list, 'Last changed', changedText(o));
      content.push(heading, el('p', 'detail-title prose', o.summary), list);
    }
    detail.replaceChildren.apply(detail, content);
    if (selected) references(detail, selected.item.refs);
  }

  function updateTabStops() {
    for (const group of Array.from(app.querySelectorAll('[role="group"]'))) {
      const buttons = Array.from(group.querySelectorAll('button.node'));
      const stop = buttons.find(function (b) { return b.dataset.focusKey === view.selected; }) || buttons[0];
      for (const button of buttons) {
        const selected = button.dataset.focusKey === view.selected;
        button.tabIndex = button === stop ? 0 : -1;
        button.setAttribute('aria-pressed', String(selected));
        button.querySelector('.selected-tag').hidden = !selected;
      }
    }
  }

  function select(key, focus) {
    if (!nodes.has(key)) return;
    view.selected = key;
    updateTabStops();
    renderDetail();
    const detail = document.getElementById('detail');
    if (detail) detail.scrollTop = 0;
    if (focus) {
      const button = byFocusKey(key);
      if (button) {
        button.focus();
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    persist();
  }

  /** The first node of the chain rooted at an observation, which is the superseded end of the chain. */
  function chainNode(root) {
    const scroll = Array.from(app.querySelectorAll('.chain-scroll')).find(function (s) { return s.dataset.chain === root; });
    return scroll ? scroll.querySelector('button.node') : null;
  }

  /**
   * Where focus goes when the control it was on is gone: a chain's own first node, its group's tab stop, then the
   * details pane, then Refresh.
   */
  function focusFallback(key) {
    if (key && key.indexOf('chain:') === 0) {
      const node = chainNode(key.slice('chain:'.length));
      if (node) return node;
    }
    const group = key && key.indexOf('t:') === 0 ? 'targets' : key && (key.indexOf('o:') === 0 || key.indexOf('chain:') === 0) ? 'observations' : null;
    if (group) {
      const container = Array.from(app.querySelectorAll('[role="group"]')).find(function (g) { return g.dataset.group === group; });
      const stop = container && container.querySelector('button.node[tabindex="0"]');
      if (stop) return stop;
    }
    return document.getElementById('detail') || byFocusKey('refresh');
  }

  function restoreFocus(key, wasInside) {
    const target = key ? byFocusKey(key) : undefined;
    const next = target || (wasInside ? focusFallback(key) : undefined);
    if (next) next.focus({ preventScroll: true });
  }

  function restoreScroll(scroll) {
    for (const chain of Array.from(app.querySelectorAll('.chain-scroll'))) {
      const left = scroll.chains[chain.dataset.chain];
      if (typeof left === 'number') chain.scrollLeft = left;
    }
    const detail = document.getElementById('detail');
    if (detail) detail.scrollTop = scroll.detail;
    window.scrollTo(0, scroll.page);
  }

  /**
   * After an update regroups the map, the restored scroll can leave the focused control off screen. Scroll it, or the
   * selected node when the details pane holds focus, just into view; leave the page where it was if it is visible.
   */
  function revealFocus() {
    let target = focusInside() ? document.activeElement : null;
    if (!target || target.id === 'detail') target = (view.selected && byFocusKey(view.selected)) || target;
    if (!target) return;
    const box = target.getBoundingClientRect();
    if (box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth) return;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function render(next, announcement) {
    // A tab loaded again after being hidden had focus inside it when it saved a focus key.
    const wasInside = focusInside() || (firstRender && view.focus !== null);
    const focus = firstRender ? view.focus : focusedKey();
    const scroll = firstRender || !model ? view.scroll : currentScroll();
    model = next;
    nodes = new Map();
    for (const t of next.targets) nodes.set(nodeKey('t', t.key), { kind: 'target', item: t });
    for (const o of next.observations) nodes.set(nodeKey('o', o.key), { kind: 'observation', item: o });
    if (view.selected && !nodes.has(view.selected)) view.selected = null;
    edgeSets = [];
    const layout = el('div', 'layout');
    const detail = el('aside', 'detail');
    detail.id = 'detail';
    detail.tabIndex = 0;
    detail.dataset.focusKey = 'detail';
    detail.setAttribute('aria-label', 'Selected item details');
    layout.append(mapView(next), detail);
    app.replaceChildren(header(next), layout);
    app.removeAttribute('aria-busy');
    document.title = 'Exploration ' + next.id;
    updateTabStops();
    renderDetail();
    layoutChains();
    restoreFocus(focus, wasInside);
    restoreScroll(scroll);
    if (wasInside) revealFocus();
    firstRender = false;
    persist();
    if (announcement) announce(announcement);
  }

  function renderUnavailable(id, reason, message) {
    const wasInside = focusInside() || (firstRender && view.focus !== null);
    if (model) view.scroll = currentScroll();
    model = null;
    nodes = new Map();
    edgeSets = [];
    const missing = reason === 'not_found';
    const head = el('header', 'head');
    head.append(el('h1', 'goal', missing ? 'Exploration ' + id + ' is not in this project' : 'Exploration ' + id + ' cannot be read'));
    head.append(el('p', 'prose', missing
      ? 'No stored record has this ID under .hive/explorations. It may have been removed, or it belongs to another project.'
      : 'The stored record could not be read (' + reason + '). The viewer changed nothing. Repair or inspect the file outside the viewer, then refresh.'));
    if (!missing && message) head.append(el('p', 'prose muted', message));
    const actions = el('div', 'actions');
    actions.append(refreshButton());
    head.append(actions);
    app.replaceChildren(head);
    app.removeAttribute('aria-busy');
    document.title = 'Exploration ' + id;
    firstRender = false;
    if (wasInside) byFocusKey('refresh').focus({ preventScroll: true });
    persist();
    announce(missing ? 'Exploration ' + id + ' is not in this project.' : 'Exploration ' + id + ' cannot be read.');
  }

  function showNotice(text) {
    const notice = app.querySelector('.notice');
    if (notice) {
      notice.textContent = text;
      notice.hidden = false;
    }
    announce(text);
  }

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'render' && message.model && typeof message.model === 'object') {
      render(message.model, typeof message.announcement === 'string' ? message.announcement : '');
    } else if (message.type === 'unavailable') {
      renderUnavailable(String(message.id), String(message.reason), typeof message.message === 'string' ? message.message : '');
    } else if (message.type === 'notice' && typeof message.text === 'string') {
      showNotice(message.text);
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
`;
