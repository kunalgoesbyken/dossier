import { h, clear, showError, todayLocal } from './dom.js';
import { api, withRetry, LIMITS } from './api.js';
import { createRunner, labeled, copyButton, recordList, rangeText, splitRole, stampUtc, meterLine, quoteBlock, sourceLine } from './evidence.js';

const ASK_STAGES = ['Searching the graph', 'Reading the linked page', 'Writing the answer'];
const DISCLAIMER = 'This note assists analyst review. It is not a decision.';
const MAX_CHAINS = 4;
const MAX_EXAMPLES = 3;
const TIMELINE_VISIBLE = 8;
const NO_EVIDENCE = 'Not enough evidence';

const KINDS = {
  role: {
    label: 'Role on a date',
    placeholder: 'What position did John Bruton hold in Oct 1996?',
    hint: 'Name a person and a date. Roles, teams, employers and spouses, from Wikipedia pages.',
  },
  media: {
    label: 'News questions (late 2023)',
    placeholder: 'Did TechCrunch report on a product before The Verge reported on it?',
    hint: 'Questions that need several news articles from late 2023.',
  },
};

const examplesCache = {};

const recKey = (rec) => [rec.source_id, rec.text, rec.start, rec.end].join('|');

const subjectOf = (res) => (res.graph_path && res.graph_path[0] && res.graph_path[0].name) || (res.path && res.path[0] && res.path[0].from.name) || null;

const proofRecord = (res) => {
  const records = res.records || [];
  const answer = String(res.answer || '').toLowerCase();
  return records.find((rec) => rec.quote && answer && String(rec.text || '').toLowerCase().includes(answer)) || records.find((rec) => rec.quote) || null;
};

const hopLabel = (next, records) => {
  const rec = next && records.find((r) => r.text && r.text.split(': ').slice(1).join(': ') === next.name);
  return rec ? [rec.text.split(': ')[0], rangeText(rec)] : ['held', ''];
};

const nodeKind = (item) => {
  const type = String(item.type || '').toLowerCase();
  return type === 'thing' ? 'role or body' : type;
};

const stepNode = (item) => h('li', { class: 'ak-step' }, h('span', { class: 'ak-step-name', text: item.name }), h('span', { class: 'muted', text: nodeKind(item) }));

const stepHop = (relation, dates) => h('li', { class: 'ak-hop muted' }, h('span', { text: relation }), dates ? h('span', { class: 'num', text: dates }) : null);

const graphSteps = (path, records) =>
  path.flatMap((item, index) => {
    if (item.type === 'Tenure') return [stepHop(...hopLabel(path[index + 1], records))];
    const bridge = index > 0 && path[index - 1].type !== 'Tenure' ? [stepHop('linked', '')] : [];
    return [...bridge, stepNode(item)];
  });

const graphPathBlock = (res) => {
  const path = res.graph_path || [];
  if (!path.length) return null;
  return h('section', { class: 'ak-section' }, h('h3', { class: 'lk-subhead', text: 'How the graph connects it' }), h('ol', { class: 'ak-steps' }, graphSteps(path, res.records || [])));
};

const groupChains = (edges) => {
  const chains = [];
  for (const edge of edges) {
    const last = chains[chains.length - 1];
    if (last && last[last.length - 1].to.id === edge.from.id) last.push(edge);
    else chains.push([edge]);
  }
  return chains;
};

const chainItem = (chain) =>
  h(
    'li',
    { class: 'ak-chain' },
    h('span', { class: 'ak-step-name', text: chain[0].from.name }),
    chain.map((edge) => [h('span', { class: 'muted', text: edge.rel }), h('span', { class: 'ak-step-name', text: edge.to.name })])
  );

const chainsBlock = (edges) => {
  const chains = groupChains(edges);
  if (!chains.length) return h('p', { class: 'muted', text: 'No path. Nothing in the graph supports an answer.' });
  const shown = chains.slice(0, MAX_CHAINS);
  const hidden = chains.length - shown.length;
  return h('div', null, h('ul', { class: 'rule-list ak-chains' }, shown.map(chainItem)), hidden > 0 ? h('p', { class: 'muted', text: `and ${hidden} more ${hidden === 1 ? 'link' : 'links'}, listed in the records.` }) : null);
};

const timelineRow = (rec, covers) => {
  const { relation, role } = splitRole(rec.text);
  return h(
    'li',
    { class: 'ak-t-row' },
    h('span', { class: 'ak-t-dates num', text: rangeText(rec) }),
    h('span', { class: 'ak-t-role' }, role, relation ? h('span', { class: 'muted', text: ` ${relation}` }) : null, covers ? h('span', { class: 'tag', text: 'Covers this date' }) : null)
  );
};

const datedRecords = (records) => records.filter((rec) => rec.start).sort((a, b) => a.start.localeCompare(b.start));

const timelineList = (rows, cover) => h('ol', { class: 'rule-list ak-timeline' }, rows.map((rec) => timelineRow(rec, cover.has(recKey(rec)))));

const timelineBlock = (name, records, cover, asOf) => {
  const rows = datedRecords(records);
  if (!rows.length) return h('p', { class: 'muted', text: 'No dated records for this name.' });
  const rest = rows.slice(TIMELINE_VISIBLE);
  return h(
    'div',
    { class: 'ak-block' },
    h('h3', { class: 'lk-subhead', text: `Every dated record for ${name}` }),
    asOf && cover.size ? h('p', { class: 'muted ak-note', text: `Records marked "Covers this date" hold on ${asOf}.` }) : null,
    timelineList(rows.slice(0, TIMELINE_VISIBLE), cover),
    rest.length ? h('details', { class: 'lk-details' }, h('summary', { text: `Show ${rest.length} more` }), timelineList(rest, cover)) : null
  );
};

const recordsBlock = (records, cover, edges) =>
  h(
    'details',
    { class: 'lk-details' },
    h('summary', { text: `Records and links (${records.length})` }),
    h('div', { class: 'ak-records' }, h('h4', { class: 'lk-subhead', text: 'Links in the graph' }), chainsBlock(edges), h('h4', { class: 'lk-subhead', text: 'Records' }), records.length ? recordList(records, { covers: (rec) => cover.has(recKey(rec)) }) : h('p', { class: 'muted', text: 'No records to show.' }))
  );

const askNote = (res, ctx) => {
  const parse = res.parse || {};
  const asked = [parse.from, parse.to].filter(Boolean).join(' to ');
  const rec = res.abstained ? null : proofRecord(res);
  const lines = [
    'Dossier lookup note',
    `Checked: ${stampUtc(ctx.checkedAt)}`,
    `Kind: ${KINDS[ctx.kind].label}`,
    `Subject: ${subjectOf(res) || 'not found in the graph'}`,
    `Question: ${ctx.question}`,
    `As of: ${ctx.asOf || asked || 'not stated'}`,
    `Result: ${res.abstained ? `no answer. ${res.answer}` : res.answer}`,
  ];
  if (rec) {
    lines.push(`Record: ${rec.text}, ${rangeText(rec)}`, `Evidence: "${rec.quote}" (${rec.quote_verified ? 'found in the source' : 'not found in the source'})`, `Source: ${rec.source_title}${rec.source_url ? `, ${rec.source_url}` : ', added by hand in this demo'}`);
  }
  lines.push(DISCLAIMER);
  return lines.join('\n');
};

const missingTerms = (res) => (Array.isArray(res.missing_terms) ? res.missing_terms.filter(Boolean) : []);

const cannotAnswer = (res) => Boolean(res.cannot_answer) || missingTerms(res).length > 0;

const cannotAnswerHead = (res) => {
  const terms = missingTerms(res);
  return [
    h('h2', { class: 'ak-answer', text: 'The file cannot answer this' }),
    h('p', { class: 'lk-explain', text: terms.length ? `Nothing in the file mentions: ${terms.join(', ')}.` : 'Nothing in the file covers what the question asks about.' }),
  ];
};

const answerHead = (res) => {
  if (cannotAnswer(res)) return cannotAnswerHead(res);
  if (!res.abstained) return [h('h2', { class: 'ak-answer', text: res.answer })];
  const reason = (res.answer || '').trim();
  const why = reason && reason.toLowerCase() !== NO_EVIDENCE.toLowerCase() ? reason : 'Dossier found nothing it can cite, so it does not guess.';
  return [h('h2', { class: 'ak-answer', text: NO_EVIDENCE }), h('p', { class: 'lk-explain', text: why })];
};

const proofBlock = (res) => {
  const rec = res.abstained ? null : proofRecord(res);
  if (!rec) return null;
  return h('figure', { class: 'ak-proof' }, quoteBlock(rec), sourceLine(rec));
};

const fetchEntity = (name, kind, signal, asOf) => api(`/api/entity?name=${encodeURIComponent(name)}&kind=${kind}${asOf ? `&as_of=${encodeURIComponent(asOf)}` : ''}`, { signal });

const loadCover = async (name, ctx, signal) => {
  if (ctx.kind !== 'role' || !ctx.asOf) return new Set();
  try {
    const data = await fetchEntity(name, 'role', signal, ctx.asOf);
    return new Set((data.records || []).map(recKey));
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return new Set();
  }
};

const paintTimeline = async (res, ctx, hosts, signal) => {
  const name = subjectOf(res);
  if (!name) return;
  try {
    const data = await fetchEntity(name, ctx.kind, signal);
    const cover = await loadCover(name, ctx, signal);
    const records = res.records || [];
    clear(hosts.timeline).append(timelineBlock(name, data.records || [], cover, ctx.asOf));
    if (cover.size) clear(hosts.records).append(recordsBlock(records, cover, res.path || []));
  } catch (error) {
    if (error.name !== 'AbortError') clear(hosts.timeline).append(h('p', { class: 'muted', text: 'The timeline could not be loaded.' }));
  }
};

const buildAskForm = () => {
  const kind = h('select', { class: 'field', id: 'ask-kind' }, Object.entries(KINDS).map(([value, item]) => h('option', { value, text: item.label })));
  const question = h('textarea', { class: 'field', id: 'ask-question', rows: 3, maxlength: LIMITS.question, 'aria-describedby': 'ask-hint ask-count' });
  const date = h('input', { class: 'field', id: 'ask-date', type: 'date' });
  const today = h('button', { class: 'btn', type: 'button', text: 'Today', onclick: () => (date.value = todayLocal()) });
  const hint = h('p', { class: 'lk-hint muted', id: 'ask-hint' });
  const count = h('p', { class: 'lk-hint muted num', id: 'ask-count' });
  const submit = h('button', { class: 'btn btn--primary', type: 'submit', text: 'Ask' });
  const error = h('div', { class: 'notice', role: 'alert', hidden: true });
  const form = h(
    'form',
    { class: 'lk-form', novalidate: true },
    h('div', { class: 'ak-fields' }, labeled('ask-kind', 'Kind of question', kind), labeled('ask-date', 'As of date, optional', h('div', { class: 'field-row' }, date, today), 'Leave it empty to use the date in your question.')),
    labeled('ask-question', 'Question', question),
    h('div', { class: 'ak-meta' }, hint, count),
    error,
    h('div', { class: 'lk-actions' }, submit)
  );
  return { form, kind, question, date, hint, count, error, submit };
};

const loadExamples = async (kind) => {
  if (!examplesCache[kind]) examplesCache[kind] = await api(`/api/examples?kind=${kind}`);
  return examplesCache[kind];
};

const exampleButton = (example, fill) => h('button', { class: 'btn btn--quiet ak-example', type: 'button', text: example.question, onclick: () => fill(example) });

const fillExamples = async (host, kind, fill) => {
  clear(host);
  try {
    const examples = (await loadExamples(kind)).slice(0, MAX_EXAMPLES);
    if (!examples.length) return;
    host.append(h('p', { class: 'lk-hint muted', text: 'Try one that plain search got wrong in the benchmark.' }), ...examples.map((example) => exampleButton(example, fill)));
  } catch {
    host.append(h('p', { class: 'lk-hint muted', text: 'The example questions could not load. You can still type your own.' }));
  }
};

export function mountAsk(container) {
  const resultHost = h('div', { class: 'lk-result-host' });
  const examples = h('div', { class: 'ak-examples' });
  const ui = buildAskForm();
  const runner = createRunner({ host: resultHost, errorBox: ui.error, labels: ASK_STAGES, trigger: ui.submit });
  let timelineAbort = null;

  const renderAsk = (res, ctx) => {
    timelineAbort?.abort();
    timelineAbort = new AbortController();
    const hosts = { timeline: h('div', { class: 'ak-section' }), records: h('div', { class: 'ak-section' }) };
    hosts.records.append(recordsBlock(res.records || [], new Set(), res.path || []));
    paintTimeline(res, ctx, hosts, timelineAbort.signal);
    return h(
      'section',
      { class: 'lk-result', dataset: { say: cannotAnswer(res) ? 'The file cannot answer this' : res.abstained ? NO_EVIDENCE : res.answer } },
      h('p', { class: 'ak-asked muted' }, ctx.question, ' ', h('span', { class: 'tag', text: KINDS[ctx.kind].label })),
      answerHead(res),
      proofBlock(res),
      graphPathBlock(res),
      hosts.timeline,
      hosts.records,
      h('div', { class: 'lk-foot' }, meterLine(res), copyButton('Copy lookup note', () => askNote(res, ctx)))
    );
  };

  const ask = (question, kind, asOf) => {
    const ctx = { question, kind, asOf, checkedAt: new Date().toISOString() };
    runner.start(
      (signal, onWait) => withRetry(() => api('/api/ask', { method: 'POST', body: { question, kind, as_of: asOf }, signal }), { onWait, signal }),
      (res) => renderAsk(res, ctx)
    );
  };

  const fill = (example) => {
    ui.question.value = example.question;
    ui.date.value = example.as_of || '';
    countChars();
    ui.form.requestSubmit();
  };

  const countChars = () => {
    ui.count.textContent = `${ui.question.value.length.toLocaleString('en-US')} / ${LIMITS.question.toLocaleString('en-US')}`;
  };

  const setKind = () => {
    const kind = KINDS[ui.kind.value];
    ui.question.placeholder = kind.placeholder;
    ui.hint.textContent = kind.hint;
    fillExamples(examples, ui.kind.value, fill);
  };

  document.addEventListener('dossier:ask', (event) => {
    const { routed, kind, question, as_of: asOf } = event.detail;
    if (!routed || !KINDS[kind]) return;
    ui.kind.value = kind;
    setKind();
    fill({ question, as_of: asOf });
  });

  ui.kind.addEventListener('change', setKind);
  ui.question.addEventListener('input', () => {
    countChars();
    showError(ui.error, '');
  });
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const question = ui.question.value.trim();
    if (question.length < LIMITS.questionMin) {
      showError(ui.error, question ? `Type at least ${LIMITS.questionMin} characters.` : 'Type a question first.');
      ui.question.focus();
      return;
    }
    showError(ui.error, '');
    ask(question, ui.kind.value, ui.date.value || null);
  });

  container.append(h('div', { class: 'lk ak' }, ui.form, examples, resultHost));
  setKind();
  countChars();
}
