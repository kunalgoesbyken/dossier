import { h, clear, announce, setBusy, showError, todayLocal, safeHref } from './dom.js';
import { api, withRetry, friendly, LIMITS } from './api.js';
import { createRunner, labeled, copyButton, recordList, rangeText, stampUtc, meterLine } from './evidence.js';

const NO_MATCH = 'No match found. That does not mean none exists.';
const DISCLAIMER = 'This note assists analyst review. It is not a decision.';
const DATE_FORM = /^\d{4}-\d{2}-\d{2}$/;
const LOOKUP_STAGES = ['Searching the graph', 'Reading the linked page', 'Writing the answer'];
const SOURCE_STAGES = ['Reading the text', 'Matching names to the graph', 'Saving the roles'];
const CHANGES_STAGES = ['Checking the graph'];
const MAX_NAMES = 24;
const SAMPLE_PAGE = {
  title: 'John Bruton',
  text: 'John Bruton served as Taoiseach from December 1994 to June 1997. In November 2009 he was appointed chairman of IFSC Ireland, the body that promotes the International Financial Services Centre in Dublin. From 2004 to 2009 he was the European Union Ambassador to the United States.',
};

const EXPLAIN = {
  none_on_date: (res) => `${nameOf(res)} has dated roles on record, but none covers ${res.query.as_of}. The other dated records are listed below.`,
  no_dated_roles: (res) => `${nameOf(res)} was found but no role has a date, so there is nothing to say about ${res.query.as_of}. A longer page can be added under More.`,
  not_found: () => 'Check the spelling, or add a page about them under More.',
};

const nameOf = (res) => (res.subject && res.subject.name) || res.query.name;

const isDate = (text) => DATE_FORM.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);

const screenCall = (name, asOf, signal, onWait) =>
  withRetry(() => api('/api/screen', { method: 'POST', body: { name, as_of: asOf }, signal }), { onWait, signal });

const matchLine = (res) => {
  if (!res.subject) return null;
  const typed = res.subject.name.toLowerCase() === res.query.name.trim().toLowerCase() ? null : ` You typed "${res.query.name}".`;
  const wiki = res.origin === 'wikipedia' && res.fetched && safeHref(res.fetched.url);
  if (wiki) return h('p', { class: 'lk-match muted' }, 'Matched from Wikipedia: ', h('a', { href: wiki, target: '_blank', rel: 'noopener noreferrer', text: res.fetched.title }), typed);
  return h('p', { class: 'lk-match muted' }, `In the graph.${typed || ''}`);
};

const evidenceLines = (rec) => {
  const status = rec.quote_verified ? 'found in the source' : 'not found in the source';
  return [`Record: ${rec.text}, ${rangeText(rec)}`, `Evidence: "${rec.quote}" (${status})`, `Source: ${rec.source_title}${rec.source_url ? `, ${rec.source_url}` : ', added by hand in this demo'}`];
};

const lookupNote = (res) => {
  const origin = res.origin === 'wikipedia' && res.fetched ? `read from Wikipedia: ${res.fetched.title}, ${res.fetched.url}` : 'already in the graph';
  const lines = [
    'Dossier lookup note',
    `Looked up: ${stampUtc(res.screened_at)}`,
    `Name: ${res.query.name}`,
    `Matched: ${res.subject ? `${res.subject.name} (${origin})` : 'no match'}`,
    `As of: ${res.query.as_of}`,
    `Result: ${res.status === 'not_found' ? NO_MATCH : res.headline}`,
  ];
  res.held.forEach((rec, index) => {
    lines.push(`Role ${index + 1}`);
    lines.push(...(rec.quote ? evidenceLines(rec) : [`Record: ${rec.text}, ${rangeText(rec)}`, 'Evidence: no quoted sentence']));
  });
  lines.push(DISCLAIMER);
  return lines.join('\n');
};

const historyBlock = (res) =>
  res.history.length
    ? h('details', { class: 'lk-details', open: res.status === 'none_on_date' }, h('summary', { text: `Other dated records (${res.history.length})` }), recordList(res.history))
    : null;

const renderLookup = (res) => {
  const missing = res.status === 'not_found';
  const headline = missing ? NO_MATCH : res.headline;
  const explain = EXPLAIN[res.status];
  return h(
    'section',
    { class: 'lk-result', dataset: { say: headline } },
    res.subject ? h('p', { class: 'lk-subject', text: nameOf(res) }) : null,
    h('h2', { class: 'lk-headline', text: headline }),
    matchLine(res),
    explain ? h('p', { class: 'lk-explain', text: explain(res) }) : null,
    res.held.length ? recordList(res.held) : null,
    historyBlock(res),
    h('div', { class: 'lk-foot' }, meterLine(res), copyButton('Copy lookup note', () => lookupNote(res)))
  );
};

const rejectInput = (input, message, box) => {
  showError(box, message);
  input.focus();
};

const buildLookupForm = (onSubmit) => {
  const name = h('input', { class: 'field', id: 'lookup-name', type: 'text', maxlength: LIMITS.name, autocomplete: 'off', placeholder: 'Jane Roe', 'aria-describedby': 'lookup-name-hint' });
  const date = h('input', { class: 'field', id: 'lookup-date', type: 'date', value: todayLocal() });
  const today = h('button', { class: 'btn', type: 'button', text: 'Today', onclick: () => (date.value = todayLocal()) });
  const submit = h('button', { class: 'btn btn--primary lk-submit', type: 'submit', text: 'Look up' });
  const error = h('div', { class: 'notice', role: 'alert', hidden: true });
  const form = h(
    'form',
    { class: 'lk-form', novalidate: true },
    h(
      'div',
      { class: 'lk-fields' },
      labeled('lookup-name', 'Name', name),
      labeled('lookup-date', 'As of date', h('div', { class: 'field-row' }, date, today)),
      submit
    ),
    h('p', { class: 'lk-hint muted', id: 'lookup-name-hint', text: 'For people with a public record. Finds the roles held on a date, from the graph and Wikipedia pages.' }),
    error
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const typed = name.value.trim();
    if (!typed) return rejectInput(name, 'Type a name first.', error);
    if (!isDate(date.value)) return rejectInput(date, 'Pick the date to look up.', error);
    showError(error, '');
    onSubmit(typed, date.value);
  });
  return { form, name, date, error, submit };
};

const exampleButton = (example, fill) =>
  h('button', { class: 'btn btn--quiet btn--sm', type: 'button', onclick: () => fill(example) }, example.name, ' ', h('span', { class: 'num muted', text: example.as_of }));

const loadExamples = async (host, fill) => {
  try {
    const examples = await api('/api/screen/examples');
    if (!examples.length) return examples;
    host.append(h('span', { class: 'lk-hint muted', text: 'Try' }), ...examples.map((example) => exampleButton(example, fill)));
    host.hidden = false;
    return examples;
  } catch {
    return [];
  }
};

const parseBatch = (text) => {
  const rows = [];
  const bad = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const cut = line.includes('\t') ? line.lastIndexOf('\t') : line.lastIndexOf(',');
    const name = cut < 0 ? '' : line.slice(0, cut).trim();
    const date = cut < 0 ? '' : line.slice(cut + 1).trim();
    if (!name || !date) bad.push(`Line ${index + 1}: add a name and a date, like Jane Roe, 2020-03-01.`);
    else if (name.length > LIMITS.name) bad.push(`Line ${index + 1}: the name is longer than ${LIMITS.name} characters.`);
    else if (!isDate(date)) bad.push(`Line ${index + 1}: write the date as YYYY-MM-DD, like 2020-03-01.`);
    else rows.push({ name, asOf: date, res: null, error: '', state: 'waiting' });
  });
  if (rows.length > LIMITS.batchRows) bad.push(`The list has ${rows.length} rows. The limit is ${LIMITS.batchRows}.`);
  if (!rows.length && !bad.length) bad.push('Add at least one name first.');
  return { rows, bad };
};

const quotesText = (res) => {
  if (!res.held.length) return '';
  const found = res.held.filter((rec) => rec.quote && rec.quote_verified).length;
  return found === res.held.length ? 'All quotes found' : `${found} of ${res.held.length} quotes found`;
};

const uniqueSources = (res) => [...new Map(res.held.map((rec) => [rec.source_url || rec.source_title, rec])).values()];

const csvCell = (value) => {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

const batchCsv = (rows) => {
  const head = ['Name entered', 'Name matched', 'As of', 'Result', 'Roles on that date', 'Role dates', 'Quotes', 'Quote text', 'Sources', 'Looked up at', 'Matched from'];
  const lines = rows.map((row) => {
    const res = row.res;
    if (!res) return [row.name, '', row.asOf, `Could not look up: ${row.error || 'not run'}`, '', '', '', '', '', '', ''];
    return [
      row.name,
      res.subject ? res.subject.name : '',
      row.asOf,
      res.status === 'not_found' ? NO_MATCH : res.headline,
      res.held.map((rec) => rec.text).join('; '),
      res.held.map(rangeText).join('; '),
      quotesText(res),
      res.held.map((rec) => rec.quote || '').join(' | '),
      uniqueSources(res).map((rec) => rec.source_url || rec.source_title).join(' '),
      res.screened_at,
      res.origin === 'wikipedia' && res.fetched ? `Wikipedia: ${res.fetched.title}` : 'Graph',
    ];
  });
  return [head, ...lines].map((cells) => cells.map(csvCell).join(',')).join('\r\n');
};

const batchNotes = (rows) =>
  rows.map((row) => (row.res ? lookupNote(row.res) : `Dossier lookup note\nName: ${row.name}\nAs of: ${row.asOf}\nResult: could not look up. ${row.error || 'Not run.'}\n${DISCLAIMER}`)).join('\n\n');

const downloadText = (name, text) => {
  const link = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

const STATE_TEXT = { waiting: 'Waiting', running: 'Looking up', skipped: 'Not run' };

const batchSummary = (row) => {
  const res = row.res;
  const result = row.error ? `Could not look up: ${row.error}` : res ? (res.status === 'not_found' ? NO_MATCH : res.headline) : STATE_TEXT[row.state];
  return [
    h('span', { class: 'lk-batch-name', text: res ? nameOf(res) : row.name }),
    h('span', { class: 'lk-batch-date num muted', text: row.asOf }),
    h('span', { class: 'lk-batch-result', text: result }),
    h('span', { class: 'lk-batch-quotes muted', text: res ? quotesText(res) : '' }),
  ];
};

const batchBody = (res) => {
  const explain = EXPLAIN[res.status];
  return h('div', { class: 'lk-batch-body' }, matchLine(res), explain ? h('p', { class: 'lk-explain', text: explain(res) }) : null, res.held.length ? recordList(res.held) : null);
};

const batchItem = (row) => {
  if (!row.res) return h('li', null, h('div', { class: 'lk-batch-line' }, batchSummary(row)));
  return h('li', null, h('details', { class: 'lk-batch-details' }, h('summary', { class: 'lk-batch-line' }, batchSummary(row)), batchBody(row.res)));
};

const buildBatch = () => {
  const text = h('textarea', { class: 'field', id: 'batch-text', rows: 6, spellcheck: 'false', placeholder: 'Jane Roe, 2020-03-01', 'aria-describedby': 'batch-text-hint' });
  const errors = h('ul', { class: 'notice lk-errors', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn', type: 'submit', text: 'Look up the list' });
  const progress = h('p', { class: 'lk-progress muted' });
  const list = h('ol', { class: 'rule-list lk-batch' });
  const cancel = h('button', { class: 'btn btn--sm', type: 'button', text: 'Cancel' });
  const csv = h('button', { class: 'btn btn--sm', type: 'button', text: 'Download CSV', disabled: true });
  const notes = copyButton('Copy notes', () => batchNotes(state.rows));
  notes.disabled = true;
  const results = h('div', { class: 'lk-batch-results', hidden: true }, h('div', { class: 'lk-batch-head' }, progress, h('div', { class: 'lk-actions' }, cancel, csv, notes)), list);
  const form = h(
    'form',
    { class: 'lk-form', novalidate: true },
    labeled('batch-text', 'One person per line: name, a comma, then the date as YYYY-MM-DD', text, `Up to ${LIMITS.batchRows} rows, looked up one at a time.`),
    errors,
    h('div', { class: 'lk-actions' }, submit)
  );
  const state = { rows: [], controller: null };
  const draw = () => clear(list).append(...state.rows.map(batchItem));
  const setDone = (done) => {
    cancel.hidden = done;
    csv.disabled = !done;
    notes.disabled = !done;
  };
  const lookUp = async (row, index, signal) => {
    row.state = 'running';
    progress.textContent = `Looking up ${index + 1} of ${state.rows.length}: ${row.name}`;
    draw();
    try {
      row.res = await screenCall(row.name, row.asOf, signal, (seconds) => {
        progress.textContent = `Looking up ${index + 1} of ${state.rows.length}: waiting ${seconds} s for the rate limit`;
      });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      row.error = friendly(error);
    }
    row.state = 'done';
  };
  const run = async () => {
    const controller = new AbortController();
    state.controller = controller;
    let cancelled = false;
    for (const [index, row] of state.rows.entries()) {
      try {
        await lookUp(row, index, controller.signal);
      } catch {
        cancelled = true;
        state.rows.slice(index).forEach((rest) => {
          if (!rest.res) rest.state = 'skipped';
        });
        break;
      }
      draw();
    }
    draw();
    const failed = state.rows.filter((row) => row.error).length;
    progress.textContent = cancelled ? 'Cancelled. The rows already looked up are kept.' : `Looked up ${state.rows.length} of ${state.rows.length}${failed ? `. ${failed} could not be looked up` : ''}`;
    announce(progress.textContent);
    setBusy(form, false);
    setDone(true);
  };
  cancel.addEventListener('click', () => state.controller?.abort());
  csv.addEventListener('click', () => downloadText('dossier-lookups.csv', batchCsv(state.rows)));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { rows, bad } = parseBatch(text.value);
    clear(errors).append(...bad.map((line) => h('li', { text: line })));
    errors.hidden = !bad.length;
    if (bad.length) return;
    state.rows = rows;
    results.hidden = false;
    setBusy(form, true);
    setDone(false);
    announce(`Looking up ${rows.length} names.`);
    draw();
    run();
  });
  return { el: h('div', { class: 'lk-tool' }, form, results), text };
};

const namesBlock = (title, names) => {
  if (!names.length) return null;
  const shown = names.slice(0, MAX_NAMES);
  const more = names.length - shown.length;
  return h(
    'details',
    { class: 'lk-details' },
    h('summary', { text: `${title} (${names.length})` }),
    h('ul', { class: 'lk-names' }, shown.map((name) => h('li', { text: name }))),
    more > 0 ? h('p', { class: 'muted', text: `and ${more} more.` }) : null
  );
};

const stepsBlock = (steps) =>
  steps.length
    ? h('details', { class: 'lk-details' }, h('summary', { text: 'How the page was read' }), h('ol', { class: 'rule-list lk-steps' }, steps.map((step) => h('li', null, h('span', { text: step.name }), h('span', { class: 'num muted', text: step.detail || `${step.ms} ms` })))))
    : null;

const topSubject = (facts) => {
  const counts = new Map();
  facts.forEach((fact) => counts.set(fact.subject, (counts.get(fact.subject) || 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
};

const factRecord = (fact, withSubject) => ({ ...fact, subject: withSubject ? fact.subject : null, text: `${fact.relation}: ${fact.object}`, source_title: 'Your page', source_url: null });

const factsBlock = (facts) => {
  const withSubject = new Set(facts.map((fact) => fact.subject)).size > 1;
  return recordList(facts.map((fact) => factRecord(fact, withSubject)));
};

const beforeMoment = (iso) => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : new Date(time - 1000).toISOString();
};

const changesView = (data, name, since) => {
  const added = data.added || [];
  const body = added.length
    ? [h('p', { class: 'lk-explain', text: `${added.length} new ${added.length === 1 ? 'record' : 'records'} for ${name} since ${stampUtc(since)}.` }), recordList(added)]
    : [h('p', { class: 'lk-explain', text: `Nothing has changed for ${name} since ${stampUtc(since)}.` }), h('p', { class: 'muted', text: 'Add a page about them, then check again.' })];
  return h('section', { class: 'lk-changes', dataset: { say: `Recent changes for ${name}` } }, h('h3', { class: 'lk-subhead', text: 'Recent changes' }), body);
};

const buildSource = ({ lookUpName }) => {
  const title = h('input', { class: 'field', id: 'source-title', type: 'text', maxlength: LIMITS.name, autocomplete: 'off', placeholder: 'John Bruton' });
  const text = h('textarea', { class: 'field', id: 'source-text', rows: 8, maxlength: LIMITS.text, 'aria-describedby': 'source-count' });
  const count = h('p', { class: 'lk-hint muted', id: 'source-count' });
  const error = h('div', { class: 'notice', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn', type: 'submit', text: 'Add to the graph' });
  const sample = h('button', { class: 'btn btn--quiet', type: 'button', text: 'Use a sample page' });
  const result = h('div', { class: 'lk-source-result' });
  const changesHost = h('div', { class: 'lk-changes-host' });
  const changesError = h('div', { class: 'notice', role: 'alert', hidden: true });
  const form = h(
    'form',
    { class: 'lk-form', novalidate: true },
    labeled('source-title', 'Who is the page about', title),
    labeled('source-text', 'Text', text),
    count,
    error,
    h('div', { class: 'lk-actions' }, submit, sample),
    h('p', { class: 'lk-hint muted', text: 'Demo: do not paste real customer documents. Additions reset when the demo restarts.' })
  );
  const run = createRunner({ host: result, errorBox: error, labels: SOURCE_STAGES, trigger: submit });
  const changesRun = createRunner({ host: changesHost, errorBox: changesError, labels: CHANGES_STAGES, trigger: submit });
  const updateCount = () => {
    count.textContent = `${text.value.length.toLocaleString('en-US')} / ${LIMITS.text.toLocaleString('en-US')} characters`;
    showError(error, '');
  };
  const showChanges = (subject, since) =>
    changesRun.start(
      (signal) => api(`/api/changes?name=${encodeURIComponent(subject)}&since=${encodeURIComponent(since)}`, { signal }),
      (data) => changesView(data, subject, since)
    );
  const renderSource = (data) => {
    const facts = data.facts || [];
    const subject = topSubject(facts);
    clear(changesHost);
    showError(changesError, '');
    const created = (data.entities && data.entities.created) || [];
    const matched = (data.entities && data.entities.matched) || [];
    const summary = facts.length ? `Found ${facts.length} dated ${facts.length === 1 ? 'fact' : 'facts'}${subject ? ` about ${subject}` : ''}.` : 'No dated facts were found in that text.';
    return h(
      'section',
      { class: 'lk-result', dataset: { say: summary } },
      h('h3', { class: 'lk-subhead', text: summary }),
      facts.length ? factsBlock(facts) : null,
      namesBlock('New in the graph', created),
      namesBlock('Already in the graph', matched),
      stepsBlock(data.steps || []),
      h('div', { class: 'lk-foot' }, meterLine(data)),
      subject
        ? h(
            'div',
            { class: 'lk-actions' },
            h('button', { class: 'btn', type: 'button', text: `Look up ${subject}`, onclick: () => lookUpName(subject) }),
            h('button', { class: 'btn', type: 'button', text: 'What changed', onclick: () => showChanges(subject, beforeMoment(data.screened_at)) })
          )
        : null,
      changesError,
      changesHost
    );
  };
  text.addEventListener('input', updateCount);
  title.addEventListener('input', () => showError(error, ''));
  sample.addEventListener('click', () => {
    title.value = SAMPLE_PAGE.title;
    text.value = SAMPLE_PAGE.text;
    updateCount();
    submit.focus();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = title.value.trim();
    const body = text.value.trim();
    if (!name) return rejectInput(title, 'Add the name first.', error);
    if (!body) return rejectInput(text, 'Paste the text first.', error);
    if (body.length > LIMITS.text) return rejectInput(text, `Keep the text under ${LIMITS.text.toLocaleString('en-US')} characters.`, error);
    changesRun.cancel();
    run.start((signal) => withRetry(() => api('/api/sources', { method: 'POST', body: { title: name, text: body }, signal }), { signal }), renderSource);
  });
  updateCount();
  return { el: h('div', { class: 'lk-tool' }, form, result) };
};

const TOOLS = [
  ['list', 'List of names'],
  ['page', 'Add a page'],
];

const segment = (onChange) => {
  const radios = TOOLS.map(([value, label], index) => [
    h('input', { type: 'radio', name: 'lookup-tool', id: `lookup-tool-${value}`, value, checked: index === 0, onchange: () => onChange(value) }),
    h('label', { for: `lookup-tool-${value}`, text: label }),
  ]);
  return h('fieldset', { class: 'seg lk-seg' }, h('legend', { class: 'sr-only', text: 'Tool' }), radios);
};

const buildMore = (tools) => {
  const panels = { list: tools.batch.el, page: tools.source.el };
  const show = (value) => Object.entries(panels).forEach(([key, el]) => (el.hidden = key !== value));
  show('list');
  return h(
    'details',
    { class: 'lk-more' },
    h('summary', { text: 'More: look up a list, or add a page' }),
    h('div', { class: 'lk-more-body' }, segment(show), Object.values(panels))
  );
};

export function mountLookup(container) {
  const resultHost = h('div', { class: 'lk-result-host' });
  const lookupForm = buildLookupForm((name, asOf) => runLookup(name, asOf));
  const runner = createRunner({ host: resultHost, errorBox: lookupForm.error, labels: LOOKUP_STAGES, trigger: lookupForm.submit });
  const runLookup = (name, asOf) => runner.start((signal, onWait) => screenCall(name, asOf, signal, onWait), renderLookup);
  const examples = h('div', { class: 'lk-examples', hidden: true });
  const batch = buildBatch();
  const source = buildSource({
    lookUpName: (name) => {
      lookupForm.name.value = name;
      lookupForm.name.scrollIntoView({ block: 'center' });
      lookupForm.name.focus({ preventScroll: true });
    },
  });
  const fill = (example) => {
    lookupForm.name.value = example.name;
    lookupForm.date.value = example.as_of;
    lookupForm.form.requestSubmit();
  };
  container.append(h('div', { class: 'lk' }, lookupForm.form, examples, resultHost, buildMore({ batch, source })));
  loadExamples(examples, fill).then((list) => {
    if (list.length && !batch.text.value.trim()) batch.text.value = list.slice(0, 5).map((item) => `${item.name}, ${item.as_of}`).join('\n');
  });
}
