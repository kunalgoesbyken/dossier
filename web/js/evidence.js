import { h, clear, announce, setBusy, showError, startClock, reveal, safeHref, copyText, fmt } from './dom.js';
import { friendly, isAbort } from './api.js';

const STAGE_STEP_MS = 3000;
const SLOW_MS = 20000;
const COPIED_MS = 1800;
export const ANSWER_STAGES = ['Searching the graph', 'Reading the linked page', 'Writing the answer'];
export const DISCLAIMER = 'This note assists analyst review. It is not a decision.';
const PLAIN_RELATION = { 'position held': '', 'member of sports team': 'member of' };

export const rangeText = (rec) => {
  if (rec.published_at) return rec.start || rec.published_at;
  if (rec.start && rec.end) return `${rec.start} to ${rec.end}`;
  if (rec.start) return `from ${rec.start}`;
  if (rec.end) return `until ${rec.end}`;
  return 'No date';
};

export const splitRole = (text) => {
  const cut = String(text).indexOf(': ');
  if (cut < 0) return { relation: '', role: String(text) };
  const relation = text.slice(0, cut);
  return { relation: relation in PLAIN_RELATION ? PLAIN_RELATION[relation] : relation, role: text.slice(cut + 2) };
};

export const stampUtc = (iso) => {
  const time = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(time) ? String(iso) : `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

export const labeled = (id, label, control, hint) =>
  h(
    'div',
    { class: 'lk-field' },
    h('label', { class: 'lk-label', for: id, text: label }),
    control,
    hint ? h('p', { class: 'lk-hint muted', id: `${id}-hint`, text: hint }) : null
  );

export const copyButton = (label, getText, className = 'btn btn--sm') => {
  const button = h('button', { class: className, type: 'button', text: label });
  button.addEventListener('click', async () => {
    const done = await copyText(getText());
    button.textContent = done ? 'Copied' : 'Copy failed';
    announce(button.textContent);
    setTimeout(() => {
      button.textContent = label;
    }, COPIED_MS);
  });
  return button;
};

const sourceLink = (rec) => {
  const href = rec.source_url && safeHref(rec.source_url);
  return href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: rec.source_title }) : h('span', { text: rec.source_title });
};

export const quoteStatus = (rec) => {
  if (!rec.quote || typeof rec.quote_verified !== 'boolean') return null;
  return rec.quote_verified ? 'Quote found in source' : 'Quote not found in source';
};

export const quoteBlock = (rec) =>
  rec.quote ? h('blockquote', { class: 'lk-quote' }, h('mark', { text: rec.quote })) : h('p', { class: 'lk-quote lk-quote--none muted', text: 'This record has no quoted sentence.' });

export const sourceLine = (rec) => {
  const status = quoteStatus(rec);
  return h(
    'p',
    { class: 'lk-source' },
    status ? h('span', { class: rec.quote_verified ? 'lk-found' : 'lk-missed', text: status }) : null,
    rec.user_submitted ? h('span', { class: 'tag', text: 'Added in this demo' }) : null,
    sourceLink(rec),
    rec.published_at ? h('span', { text: `published ${rec.published_at}` }) : null
  );
};

const recordItem = (rec, { covers = false } = {}) => {
  const { relation, role } = splitRole(rec.text);
  return h(
    'li',
    { class: 'lk-rec' },
    h(
      'div',
      { class: 'lk-rec-head' },
      h('p', { class: 'lk-rec-role' }, role, relation ? h('span', { class: 'lk-rec-relation muted', text: relation }) : null),
      h('p', { class: 'lk-rec-dates', text: rangeText(rec) })
    ),
    rec.subject ? h('p', { class: 'lk-rec-subject muted', text: rec.subject }) : null,
    covers ? h('p', null, h('span', { class: 'tag', text: 'Covers this date' })) : null,
    quoteBlock(rec),
    sourceLine(rec)
  );
};

export const recordList = (records, { covers } = {}) => h('ol', { class: 'rule-list lk-recs' }, records.map((rec) => recordItem(rec, { covers: covers ? covers(rec) : false })));

export const evidenceLines = (rec) => [
  `Record: ${rec.text}, ${rangeText(rec)}`,
  `Evidence: "${rec.quote}" (${rec.quote_verified ? 'found in the source' : 'not found in the source'})`,
  `Source: ${rec.source_title}${rec.source_url ? `, ${rec.source_url}` : ', added by hand in this demo'}`,
];

export const meterLine = (res) => {
  const used = res.tokens_in > 0 || res.tokens_out > 0;
  const parts = [
    used ? res.model : null,
    used ? `${fmt.int(res.tokens_in)} tokens in, ${fmt.int(res.tokens_out)} out` : null,
    used ? fmt.usd(res.cost_usd) : null,
    res.latency_ms != null ? fmt.ms(res.latency_ms) : null,
  ];
  return h('p', { class: 'lk-meter muted', text: parts.filter(Boolean).join(', ') });
};

const stageLines = (labels) => labels.map((text) => h('li', { class: 'lk-stage', text }));

const pendingView = (labels, onCancel) => {
  const items = stageLines(labels);
  const clock = h('span', { class: 'lk-clock muted' });
  const waiting = h('p', { class: 'lk-wait muted', hidden: true });
  const slow = h('p', { class: 'lk-slow', hidden: true, text: 'Taking longer than usual. Keep waiting or cancel.' });
  const cancel = h('button', { class: 'btn btn--sm', type: 'button', text: 'Cancel', onclick: onCancel });
  const el = h('div', { class: 'lk-pending' }, h('ol', { class: 'lk-stages' }, items), h('p', { class: 'lk-pending-foot' }, cancel, clock), waiting, slow);
  const setStage = (index) => {
    items.forEach((item, at) => {
      item.classList.toggle('is-done', at < index);
      item.classList.toggle('is-now', at === index);
    });
    announce(labels[index]);
  };
  const stageTimers = labels.map((_, index) => setTimeout(() => setStage(index), index * STAGE_STEP_MS));
  const slowTimer = setTimeout(() => {
    slow.hidden = false;
    announce(slow.textContent);
  }, SLOW_MS);
  const stopClock = startClock(clock);
  const wait = (seconds) => {
    if (waiting.hidden) announce('Busy. Waiting to try again.');
    waiting.hidden = false;
    waiting.textContent = `Too many requests right now. Trying again in ${seconds} s.`;
  };
  const stop = () => {
    stageTimers.forEach(clearTimeout);
    clearTimeout(slowTimer);
    stopClock();
  };
  return { el, wait, stop };
};

export const createRunner = ({ host, errorBox, labels, trigger }) => {
  let current = null;

  const supersede = () => {
    if (!current) return;
    current.view.stop();
    current.controller.abort();
    current = null;
  };

  const finish = (run) => {
    run.view.stop();
    setBusy(trigger, false);
    current = null;
  };

  const showFailure = (error, run, retry) => {
    clear(host);
    if (isAbort(error)) showError(errorBox, 'Cancelled. Nothing was changed.', retry);
    else showError(errorBox, friendly(error), retry);
    finish(run);
  };

  const start = async (call, render) => {
    supersede();
    const controller = new AbortController();
    const run = { controller, view: pendingView(labels, () => controller.abort()) };
    current = run;
    showError(errorBox, '');
    clear(host).append(run.view.el);
    setBusy(trigger, true);
    try {
      const data = await call(controller.signal, run.view.wait);
      if (current !== run) return;
      const node = render(data);
      finish(run);
      clear(host).append(node);
      announce(node.dataset.say || '');
      reveal(node);
    } catch (error) {
      if (current === run) showFailure(error, run, () => start(call, render));
    }
  };

  return { start, cancel: supersede };
};
