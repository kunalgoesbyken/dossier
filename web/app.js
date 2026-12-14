const DAY = 864e5;
const MAX_CHAINS = 4;

const KINDS = {
  role: {
    label: "Role on a date",
    placeholder: "What position did John Bruton hold in Oct 1996?",
    hint: "Name a person and a date. Roles, teams, employers and spouses from Wikipedia pages.",
  },
  media: {
    label: "Adverse media",
    placeholder: "Did TechCrunch report on a product before The Verge reported on it?",
    hint: "Questions that need several news articles from late 2023.",
  },
};

const SOURCE_MAX = 40000;
const MAX_NAMES = 24;
const TITLE_MAX = 200;
const PIPELINE = [
  { name: "extract", label: "Extract", idle: "Read the text for dated facts." },
  { name: "parse", label: "Parse", idle: "Turn the reply into records." },
  { name: "resolve", label: "Resolve", idle: "Match names to the graph." },
  { name: "write", label: "Write", idle: "Save the roles and their links." },
  { name: "index", label: "Index", idle: "Make the facts searchable." },
];
const SAMPLE = {
  title: "John Bruton",
  text: "John Bruton served as Taoiseach from December 1994 to June 1997. In November 2009 he was appointed chairman of IFSC Ireland, the body that promotes the International Financial Services Centre in Dublin. From 2004 to 2009 he was the European Union Ambassador to the United States.",
};
const STATUS_TEXT = {
  429: "Too many requests right now. Wait a minute, then try again.",
  502: "The reading service did not answer. Try again in a moment.",
};
const BATCH_MAX = 25;
const NAME_MAX = 200;
const DEFAULT_WAIT = 20;
const MAX_WAIT = 60;
const SLOW_AFTER = 2;
const DATE_FORM = /^\d{4}-\d{2}-\d{2}$/;
const DISCLAIMER = "This note is decision support for an analyst to review, not a compliance determination.";
const EXPLAIN = {
  none_on_date: (res) => `${nameOf(res)} has dated roles on record, but none covers ${res.query.as_of}. The other dated records are listed below.`,
  no_dated_roles: (res) => `Dossier found ${nameOf(res)} but no role with dates, so it cannot say what they held on ${res.query.as_of}. A longer profile can be added below.`,
  not_found: () => "Check the spelling, or add a page about them below.",
};
const BAD_INPUT = "That input was not accepted. Check its length and try again.";
const OFFLINE = "Could not reach the server. Check your connection and try again.";

const state = { mode: "file", screenToken: 0, screenRes: null, batch: null, examples: [], kind: "role", question: "", asOf: null, token: 0, entityKey: null, tl: null, result: null, checkedAt: null, cover: null, source: null, sourceTimer: null, changesToken: 0, opener: null };
const examplesCache = {};
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const $ = (selector) => document.querySelector(selector);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

async function failure(res) {
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (typeof (body && body.detail) === "string") return body.detail;
  if (STATUS_TEXT[res.status]) return STATUS_TEXT[res.status];
  if (res.status === 422) return "Check what you typed and try again.";
  if (res.status === 413) return "That is too large. Use a smaller file or less text.";
  if (res.status === 404) return "That was not found.";
  if (res.status === 400) return BAD_INPUT;
  return "Something went wrong. Try again.";
}

async function api(path, options = {}) {
  let res;
  const headers = options.body instanceof FormData ? {} : { "content-type": "application/json" };
  try {
    res = await fetch(path, { headers, ...options });
  } catch {
    throw new Error(OFFLINE);
  }
  if (!res.ok) {
    const err = new Error(await failure(res));
    err.status = res.status;
    err.retryAfter = Number(res.headers.get("retry-after")) || 0;
    throw err;
  }
  return res.json();
}

function dayOf(text, edge) {
  if (!text) return null;
  const parts = text.split("-").map(Number);
  if (parts.some(Number.isNaN)) return null;
  const [y, m, d] = parts;
  if (edge === "end") {
    if (parts.length === 1) return Date.UTC(y, 11, 31) / DAY;
    if (parts.length === 2) return Date.UTC(y, m, 0) / DAY;
    return Date.UTC(y, m - 1, d) / DAY;
  }
  return Date.UTC(y, (m || 1) - 1, d || 1) / DAY;
}

const isoOf = (day) => new Date(Math.round(day) * DAY).toISOString().slice(0, 10);

function rangeText(rec) {
  if (rec.published_at) return rec.start || rec.published_at;
  if (rec.start && rec.end) return `${rec.start} to ${rec.end}`;
  if (rec.start) return `from ${rec.start}`;
  if (rec.end) return `until ${rec.end}`;
  return "undated";
}

const recKey = (rec) => [rec.source_id, rec.text, rec.start, rec.end].join("|");

function isActive(rec) {
  if (!state.asOf) return false;
  if (state.kind === "role") return Boolean(state.cover && state.cover.has(recKey(rec)));
  return Boolean(rec.published_at) && dayOf(rec.published_at) <= dayOf(state.asOf);
}

const toTime = (iso) => Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);

function stamp(iso) {
  const time = toTime(iso);
  return Number.isNaN(time) ? String(iso) : `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function beforeMoment(iso) {
  const time = toTime(iso);
  return Number.isNaN(time) ? iso : new Date(time - 1000).toISOString();
}

function money(value) {
  return `$${Number(value).toFixed(4)}`;
}

function duration(ms) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function syncDates() {
  $("#as-of").value = state.asOf || "";
  $("#card-as-of").value = state.asOf || "";
  $("#clear-as-of").hidden = !state.asOf;
  $("#asof-state").textContent = state.asOf
    ? `Showing what the records say for ${state.asOf}.`
    : "Using the date in your question. Pick a day to ask as of another one.";
}

function setKind(kind) {
  state.kind = kind;
  const cfg = KINDS[kind];
  $("#question").placeholder = cfg.placeholder;
  $("#kind-hint").textContent = cfg.hint;
  $("#kind-hint").classList.remove("is-error");
  loadExamples(kind);
}

async function loadExamples(kind) {
  const list = $("#tries");
  try {
    examplesCache[kind] ||= await api(`/api/examples?kind=${kind}`);
  } catch {
    examplesCache[kind] = [];
  }
  if (kind !== state.kind) return;
  list.replaceChildren(
    ...examplesCache[kind].slice(0, 3).map((ex) =>
      h(
        "li",
        null,
        h(
          "button",
          { class: "try", type: "button", onclick: () => runExample(ex) },
          h("span", { class: "try-q", text: ex.question }),
          ex.baseline_answer ? h("span", { class: "try-miss" }, "Hybrid search said ", h("b", { text: ex.baseline_answer })) : null
        )
      )
    )
  );
}

function runExample(ex) {
  $("#question").value = ex.question;
  $("#as-of").value = ex.as_of || "";
  $("#ask").requestSubmit();
}

function onSubmit(event) {
  event.preventDefault();
  const question = $("#question").value.trim();
  if (question.length < 3) {
    $("#kind-hint").textContent = "Type a question first.";
    $("#kind-hint").classList.add("is-error");
    $("#question").focus();
    return;
  }
  state.question = question;
  state.asOf = $("#as-of").value || null;
  ask(true);
}

function showResult(scroll) {
  const result = $("#result");
  const wasHidden = result.hidden;
  result.hidden = false;
  if (scroll && wasHidden) result.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
}

function setBusy(busy) {
  $("#answer").setAttribute("aria-busy", String(busy));
  const button = $("#submit");
  button.setAttribute("aria-busy", String(busy));
  button.disabled = busy;
}

async function ask(scroll) {
  const mine = ++state.token;
  showResult(scroll);
  setBusy(true);
  $("#asked").textContent = state.question;
  $("#kind-chip").textContent = KINDS[state.kind].label;
  state.cover = null;
  syncDates();
  if (!state.result) renderPending();
  try {
    const res = await api("/api/ask", { method: "POST", body: JSON.stringify({ question: state.question, kind: state.kind, as_of: state.asOf }) });
    if (mine !== state.token) return;
    state.result = res;
    state.checkedAt = new Date().toISOString();
    renderResult(res);
    await loadTimeline(res, mine);
  } catch (err) {
    if (mine === state.token) renderError(err.message);
  } finally {
    if (mine === state.token) setBusy(false);
  }
}

function renderPending() {
  const value = $("#answer-value");
  value.textContent = "Checking the records.";
  value.className = "answer-value answer-busy";
  $("#answer-why").hidden = true;
}

function renderError(message) {
  state.result = null;
  const value = $("#answer-value");
  value.textContent = "No answer yet";
  value.className = "answer-value";
  $("#answer").classList.add("answer--none");
  const why = $("#answer-why");
  why.textContent = message;
  why.hidden = false;
  $("#chains").replaceChildren();
  $("#gpath-box").hidden = true;
  $("#answer-source").hidden = true;
  $("#copy-case").hidden = true;
  $("#records").replaceChildren();
  $("#meter").replaceChildren();
  $("#timeline").hidden = true;
}

function hopLabel(next, records) {
  const rec = next && records.find((r) => r.text && r.text.split(": ").slice(1).join(": ") === next.name);
  return rec ? [rec.text.split(": ")[0], rangeText(rec)] : ["held", ""];
}

function renderGraphPath(path, records) {
  const box = $("#gpath-box");
  box.hidden = !path.length;
  const items = [];
  path.forEach((item, i) => {
    if (item.type === "Tenure") {
      const [rel, dates] = hopLabel(path[i + 1], records);
      items.push(h("li", { class: "hop" }, h("span", { class: "hop-rel", text: rel }), dates ? h("span", { class: "hop-dates", text: dates }) : null));
    } else {
      if (i > 0 && path[i - 1].type !== "Tenure") items.push(h("li", { class: "hop" }, h("span", { class: "hop-rel", text: "linked" })));
      items.push(h("li", null, node(item)));
    }
  });
  $("#gpath").replaceChildren(...items);
}

function node(item) {
  const type = String(item.type || "").toLowerCase();
  return h("span", { class: `node${type === "person" ? " node--person" : ""}` }, h("b", { text: item.name }), h("span", { text: type === "thing" ? "role or body" : type }));
}

function renderChains(path) {
  const chains = [];
  for (const edge of path) {
    const last = chains[chains.length - 1];
    if (last && last[last.length - 1].to.id === edge.from.id) last.push(edge);
    else chains.push([edge]);
  }
  const box = $("#chains");
  if (!chains.length) {
    box.replaceChildren(h("p", { class: "muted", text: "No path. Nothing in the graph supports an answer." }));
    return;
  }
  const shown = chains.slice(0, MAX_CHAINS);
  const hidden = chains.length - shown.length;
  const rows = shown.map((chain) =>
    h(
      "div",
      { class: "chain" },
      node(chain[0].from),
      chain.map((edge) => [h("span", { class: "edge" }, h("span", { text: edge.rel }), h("i")), node(edge.to)])
    )
  );
  if (hidden > 0) rows.push(h("p", { class: "help", text: `and ${hidden} more ${hidden === 1 ? "link" : "links"}, listed in the records.` }));
  box.replaceChildren(...rows);
}

const hasCheck = (rec) => Boolean(rec.quote) && typeof rec.quote_verified === "boolean";

function verifiedChip(rec, found, notFound) {
  if (!hasCheck(rec)) return null;
  return h("span", { class: `chip ${rec.quote_verified ? "chip--ok" : "chip--warn"}`, text: rec.quote_verified ? found : notFound });
}

function sourceLink(rec) {
  return rec.source_url ? h("a", { href: rec.source_url, target: "_blank", rel: "noopener noreferrer", text: rec.source_title }) : h("span", { text: rec.source_title });
}

const demoChip = (rec) => (rec.user_submitted ? h("span", { class: "chip chip--warn", text: "Added in this demo, not a vetted source" }) : null);

function recordItem(rec, withCover = true, notFound = "Paraphrased") {
  return h(
    "li",
    { class: "rec" },
    h(
      "div",
      { class: "rec-head" },
      h("span", { class: "rec-text", text: rec.text }),
      h("span", { class: "rec-dates", text: rangeText(rec) })
    ),
    withCover && state.kind === "role" && isActive(rec) ? h("span", { class: "chip chip--ok", text: "Covers this date" }) : null,
    demoChip(rec),
    rec.quote ? h("p", { class: "quote" }, h("mark", { text: rec.quote })) : h("p", { class: "quote quote--none", text: "This record has no quoted sentence." }),
    h(
      "p",
      { class: "source" },
      verifiedChip(rec, "Quote found in source", notFound),
      sourceLink(rec),
      rec.published_at ? h("span", { class: "measured", text: `published ${rec.published_at}` }) : null,
      h("span", { class: "measured", text: rec.source_id })
    )
  );
}

function proofRecord(res) {
  const records = res.records || [];
  const answer = String(res.answer || "").toLowerCase();
  return records.find((r) => r.quote && answer && String(r.text || "").toLowerCase().includes(answer)) || records.find((r) => r.quote) || null;
}

function renderProof(rec) {
  const box = $("#answer-source");
  box.hidden = !rec;
  if (!rec) return;
  $("#proof-body").replaceChildren(
    h("p", { class: "quote" }, h("mark", { text: rec.quote })),
    h(
      "p",
      { class: "source" },
      verifiedChip(rec, "Quote found in source", "Paraphrased"),
      demoChip(rec),
      sourceLink(rec),
      h("span", { class: "rec-dates", text: rangeText(rec) })
    )
  );
}

function renderRecords(records) {
  const list = $("#records");
  if (!records.length) {
    list.replaceChildren(h("li", { class: "muted", text: "No records to show." }));
    return;
  }
  list.replaceChildren(...records.map((rec) => recordItem(rec)));
}

function renderMeter(box, items) {
  box.replaceChildren(
    ...items.map(([label, value]) => h("div", { class: "meter-item" }, h("p", { class: "label", text: label }), h("p", { class: "measured", text: value })))
  );
}

function tokenItems(res) {
  return [
    ["Tokens in", Number(res.tokens_in).toLocaleString("en-US")],
    ["Tokens out", Number(res.tokens_out).toLocaleString("en-US")],
    ["Cost", money(res.cost_usd)],
    ["Model", res.model],
  ];
}

function renderResult(res) {
  const value = $("#answer-value");
  const why = $("#answer-why");
  const none = res.abstained;
  $("#answer").classList.toggle("answer--none", none);
  value.className = "answer-value";
  if (none) {
    value.textContent = "Not enough evidence";
    const reason = (res.answer || "").trim();
    why.textContent = reason && reason.toLowerCase() !== "not enough evidence" ? reason : "Dossier found nothing it can cite, so it does not guess.";
    why.hidden = false;
  } else {
    value.textContent = res.answer;
    why.hidden = true;
  }
  renderProof(none ? null : proofRecord(res));
  renderGraphPath(res.graph_path || [], res.records || []);
  renderChains(res.path || []);
  renderRecords(res.records || []);
  renderMeter($("#meter"), [["Time", duration(res.latency_ms)], ...tokenItems(res)]);
  $("#copy-case").hidden = false;
  syncDates();
}

function subjectOf(res) {
  return (res.graph_path && res.graph_path[0] && res.graph_path[0].name) || (res.path && res.path[0] && res.path[0].from.name) || null;
}

function askNote(res) {
  const parse = res.parse || {};
  const asked = [parse.from, parse.to].filter(Boolean).join(" to ");
  const rec = res.abstained ? null : proofRecord(res);
  const lines = [
    "Dossier lookup note",
    `Checked: ${stamp(state.checkedAt)}`,
    `Check: ${KINDS[state.kind].label}`,
    `Subject: ${subjectOf(res) || "not found in the graph"}`,
    `Question: ${state.question}`,
    `As of: ${state.asOf || asked || "not stated"}`,
    `Result: ${res.abstained ? `no answer. ${res.answer}` : res.answer}`,
  ];
  if (rec) lines.push(...evidenceLines(rec));
  lines.push(runLine(res), DISCLAIMER);
  return lines.join("\n");
}

function evidenceLines(rec, found = "found word for word in the source", notFound = "paraphrased") {
  return [
    `Record: ${rec.text}, ${rangeText(rec)}`,
    `Evidence: "${rec.quote}" (${rec.quote_verified ? found : notFound})`,
    `Source: ${rec.source_title}${rec.source_url ? `, ${rec.source_url}` : ", added by hand in this demo"}`,
  ];
}

const runLine = (res) => `Model: ${res.model}, ${money(res.cost_usd)}, ${duration(res.latency_ms)}`;

const nameOf = (res) => (res.subject && res.subject.name) || res.query.name;

function caseNote(res) {
  const origin = res.origin === "wikipedia" && res.fetched ? `read from Wikipedia: ${res.fetched.title}, ${res.fetched.url}` : "already in the graph";
  const lines = [
    "Dossier lookup note",
    `Screened: ${stamp(res.screened_at)}`,
    `Customer: ${res.query.name}`,
    `Matched: ${res.subject ? `${res.subject.name} (${origin})` : "no match"}`,
    `Onboarding date: ${res.query.as_of}`,
    `Result: ${res.headline}`,
  ];
  res.held.forEach((rec, i) => {
    lines.push(`Role ${i + 1}`);
    lines.push(...(rec.quote ? evidenceLines(rec, "quote found in the source", "quote not found in the source") : [`Record: ${rec.text}, ${rangeText(rec)}`, "Evidence: no quoted sentence"]));
  });
  lines.push(runLine(res), DISCLAIMER);
  return lines.join("\n");
}

function flash(button, text, rest) {
  button.textContent = text;
  setTimeout(() => {
    button.textContent = rest;
  }, 1800);
}

function saveFile(name, text, type = "text/plain") {
  const link = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function copyText(button, text, file, rest) {
  try {
    await navigator.clipboard.writeText(text);
    flash(button, "Copied", rest);
  } catch {
    saveFile(file, text);
    flash(button, "Saved as a file", rest);
  }
}

const copyCase = (event) => copyText(event.currentTarget, askNote(state.result), "dossier-case-note.txt", "Copy case note");

function hideTimeline() {
  $("#timeline").hidden = true;
  state.tl = null;
}

async function loadCover(name, mine) {
  state.cover = null;
  if (state.kind !== "role" || !state.asOf) return;
  try {
    const data = await api(`/api/entity?name=${encodeURIComponent(name)}&kind=role&as_of=${encodeURIComponent(state.asOf)}`);
    if (mine === state.token) state.cover = new Set((data.records || []).map(recKey));
  } catch {
    state.cover = null;
  }
}

async function loadTimeline(res, mine) {
  const name = subjectOf(res) || (state.tl && state.tl.name);
  if (!name) {
    hideTimeline();
    return;
  }
  const key = `${state.kind}:${name}`;
  if (!(key === state.entityKey && state.tl)) {
    try {
      const data = await api(`/api/entity?name=${encodeURIComponent(name)}&kind=${state.kind}`);
      if (mine !== state.token) return;
      state.entityKey = key;
      buildTimeline(name, data.records || [], res);
    } catch {
      state.entityKey = null;
      hideTimeline();
      return;
    }
  }
  await loadCover(name, mine);
  if (mine !== state.token || !state.tl) return;
  applyAsOf();
  if (state.kind === "role") renderRecords(res.records || []);
}

function niceTicks(min, max) {
  const ticks = [];
  const years = (max - min) / 365.25;
  if (years < 3) {
    const start = new Date(min * DAY);
    const first = start.getUTCFullYear() * 12 + start.getUTCMonth();
    const end = new Date(max * DAY);
    const last = end.getUTCFullYear() * 12 + end.getUTCMonth();
    const step = [1, 2, 3, 6].find((s) => (last - first) / s <= 5) || 6;
    for (let m = Math.ceil(first / step) * step; m <= last; m += step) {
      const y = Math.floor(m / 12);
      const mo = (m % 12) + 1;
      ticks.push({ day: Date.UTC(y, mo - 1, 1) / DAY, text: `${y}-${String(mo).padStart(2, "0")}` });
    }
    return ticks.filter((t) => t.day >= min && t.day <= max);
  }
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => years / s <= 6) || 500;
  const y0 = new Date(min * DAY).getUTCFullYear();
  const y1 = new Date(max * DAY).getUTCFullYear();
  for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
    const d = Date.UTC(y, 0, 1) / DAY;
    if (d >= min && d <= max) ticks.push({ day: d, text: String(y) });
  }
  return ticks;
}

function buildTimeline(name, records, res) {
  const rows = [];
  for (const rec of records) {
    const start = dayOf(rec.start);
    if (start == null) continue;
    const point = Boolean(rec.published_at);
    const end = point ? start : dayOf(rec.end, "end");
    rows.push({ rec, start, end, open: !point && end == null });
  }
  const section = $("#timeline");
  $("#timeline-name").textContent = name;
  if (!rows.length) {
    state.tl = null;
    section.hidden = true;
    return;
  }
  const known = rows.flatMap((r) => [r.start, r.end]).filter((d) => d != null);
  let min = Math.min(...known);
  let max = Math.max(...known);
  if (max - min < 30) {
    min -= 183;
    max += 183;
  }
  const pad = (max - min) * 0.03;
  min -= pad;
  max += pad;
  const pct = (day) => Math.min(100, Math.max(0, ((day - min) / (max - min)) * 100));
  const ticks = niceTicks(min, max);

  const axis = h(
    "div",
    { class: "tl-axis" },
    h("span", { class: "tl-axis-gap" }),
    h(
      "div",
      { class: "tl-ticks" },
      ticks.map((t) => {
        const p = pct(t.day);
        return h("span", { class: `tl-tick${p < 6 ? " is-first" : ""}${p > 94 ? " is-last" : ""}`, style: `left:${p}%`, text: t.text });
      })
    )
  );
  const items = rows.map((r) => {
    const left = pct(r.start);
    const right = r.end == null ? 100 : pct(r.end);
    const bar = h("span", { class: `tl-bar${r.open ? " is-open" : ""}`, style: `left:${left}%;width:${Math.max(0, right - left)}%` });
    const li = h(
      "li",
      { class: "tl-row" },
      h(
        "div",
        { class: "tl-label", title: `${r.rec.text} (${rangeText(r.rec)})` },
        h("span", { class: "tl-text", text: r.rec.text }),
        hasCheck(r.rec) ? h("span", { class: `tl-check${r.rec.quote_verified ? " is-ok" : ""}`, text: r.rec.quote_verified ? "Quote found in source" : "Paraphrased" }) : null
      ),
      h("div", { class: "tl-track" }, ticks.map((t) => h("span", { class: "tl-grid", style: `left:${pct(t.day)}%` })), bar)
    );
    return { ...r, li };
  });

  const line = h("div", {
    class: "tl-line",
    role: "slider",
    tabindex: "0",
    "aria-label": "As of date",
    style: "left:0%",
  });
  const overlay = h("div", { class: "tl-overlay" }, line);
  const tl = $("#tl");
  tl.replaceChildren(axis, h("ol", { class: "tl-rows" }, items.map((i) => i.li)), overlay);
  section.hidden = false;

  const answered = (res.records || []).map((r) => dayOf(r.start)).filter((d) => d != null);
  state.tl = { name, min, max, items, line, overlay, idle: answered.length ? answered[0] : (min + max) / 2, timer: null };
  bindTimeline();
}

function applyAsOf() {
  const tl = state.tl;
  if (!tl) return;
  const set = Boolean(state.asOf);
  const day = set ? dayOf(state.asOf) : tl.idle;
  const p = Math.min(100, Math.max(0, ((day - tl.min) / (tl.max - tl.min)) * 100));
  tl.line.style.left = `${p}%`;
  tl.line.classList.toggle("is-idle", !set);
  tl.line.setAttribute("aria-valuemin", String(Math.round(tl.min)));
  tl.line.setAttribute("aria-valuemax", String(Math.round(tl.max)));
  tl.line.setAttribute("aria-valuenow", String(Math.round(day)));
  tl.line.setAttribute("aria-valuetext", set ? state.asOf : "No date set");
  for (const item of tl.items) item.li.classList.toggle("is-active", isActive(item.rec));
  $("#timeline-help").textContent = set
    ? `Bars lit in amber cover ${state.asOf}. Drag the line to ask as of another day.`
    : "Drag the line, or use the arrow keys, to ask as of another day.";
}

function moveTo(day, commit) {
  const tl = state.tl;
  if (!tl) return;
  const clamped = Math.min(tl.max, Math.max(tl.min, day));
  state.asOf = isoOf(clamped);
  state.cover = null;
  syncDates();
  applyAsOf();
  clearTimeout(tl.timer);
  if (commit) tl.timer = setTimeout(() => ask(false), 350);
}

function bindTimeline() {
  const { overlay, line } = state.tl;
  const fromPointer = (event) => {
    const box = overlay.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    return state.tl.min + ratio * (state.tl.max - state.tl.min);
  };
  let dragging = false;
  overlay.addEventListener("pointerdown", (event) => {
    dragging = true;
    overlay.setPointerCapture(event.pointerId);
    moveTo(fromPointer(event), false);
    line.focus({ preventScroll: true });
  });
  overlay.addEventListener("pointermove", (event) => {
    if (dragging) moveTo(fromPointer(event), false);
  });
  const finish = (event) => {
    if (!dragging) return;
    dragging = false;
    moveTo(fromPointer(event), true);
  };
  overlay.addEventListener("pointerup", finish);
  overlay.addEventListener("pointercancel", () => {
    dragging = false;
  });
  line.addEventListener("keydown", (event) => {
    const tl = state.tl;
    const span = tl.max - tl.min;
    const current = state.asOf ? dayOf(state.asOf) : tl.idle;
    const small = Math.max(1, Math.round(span / 300));
    const moves = { ArrowLeft: -small, ArrowDown: -small, ArrowRight: small, ArrowUp: small, PageDown: -span / 20, PageUp: span / 20 };
    if (event.key in moves) moveTo(current + moves[event.key], true);
    else if (event.key === "Home") moveTo(tl.min, true);
    else if (event.key === "End") moveTo(tl.max, true);
    else return;
    event.preventDefault();
  });
}

function pipeRow(label, time, detail, mode) {
  return h("li", { class: `pipe-row is-${mode}` }, h("span", { class: "pipe-name", text: label }), h("span", { class: "pipe-time", text: time }), h("p", { class: "pipe-detail", text: detail }));
}

function renderPipeline(mode, steps) {
  const rows =
    mode === "done"
      ? steps.map((s) => pipeRow((PIPELINE.find((p) => p.name === s.name) || { label: s.name }).label, duration(s.ms), s.detail || "", "done"))
      : PIPELINE.map((s, i) => {
          const live = mode === "run" && i === 0;
          return pipeRow(s.label, mode === "run" ? (live ? "Running" : "Waiting") : "", s.idle, live ? "run" : "wait");
        });
  $("#pipeline").replaceChildren(...rows);
}

function showSourceError(message) {
  const box = $("#source-error");
  box.textContent = message;
  box.hidden = !message;
}

function setSourceBusy(busy) {
  const button = $("#source-submit");
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  $("#pipeline").setAttribute("aria-busy", String(busy));
  clearInterval(state.sourceTimer);
  const clock = $("#source-elapsed");
  if (!busy) {
    clock.textContent = "";
    return;
  }
  const started = Date.now();
  clock.textContent = "0 s";
  state.sourceTimer = setInterval(() => {
    clock.textContent = `${Math.round((Date.now() - started) / 1000)} s`;
  }, 1000);
}

function topSubject(facts) {
  const counts = new Map();
  for (const fact of facts) counts.set(fact.subject, (counts.get(fact.subject) || 0) + 1);
  let best = null;
  for (const [name, n] of counts) if (!best || n > best[1]) best = [name, n];
  return best && best[0];
}

function factsTable(facts) {
  if (!facts.length) return h("p", { class: "muted", text: "No dated facts were found in that text." });
  const heads = ["Subject", "Relation", "Object", "Dates", "Source sentence", "Check"];
  return h(
    "div",
    { class: "facts-wrap" },
    h(
      "table",
      null,
      h("thead", null, h("tr", null, heads.map((text) => h("th", { scope: "col", text })))),
      h(
        "tbody",
        null,
        facts.map((f) =>
          h(
            "tr",
            null,
            h("th", { scope: "row", "data-label": "Subject", text: f.subject }),
            h("td", { "data-label": "Relation", text: f.relation }),
            h("td", { "data-label": "Object", text: f.object }),
            h("td", { class: "measured", "data-label": "Dates", text: rangeText(f) }),
            h("td", { "data-label": "Source sentence" }, f.quote ? h("p", { class: "quote" }, h("mark", { text: f.quote })) : h("span", { class: "muted", text: "No quote" })),
            h("td", { "data-label": "Check" }, verifiedChip(f, "Quote found in source", "Paraphrased") || h("span", { class: "muted", text: "Not checked" }))
          )
        )
      )
    )
  );
}

function nameList(names) {
  if (!names.length) return h("p", { class: "muted", text: "None." });
  const shown = names.slice(0, MAX_NAMES);
  const more = names.length - shown.length;
  return h("div", { class: "names-box" }, h("ul", { class: "names" }, shown.map((name) => h("li", { class: "chip", text: name }))), more > 0 ? h("p", { class: "help", text: `and ${more} more.` }) : null);
}

function renderSource(data, title) {
  const facts = data.facts || [];
  const created = (data.entities && data.entities.created) || [];
  const matched = (data.entities && data.entities.matched) || [];
  const subject = topSubject(facts);
  state.source = subject ? { subject, since: beforeMoment(data.screened_at) } : null;
  $("#source-out-title").textContent = title;
  $("#source-stamp").textContent = `Read ${stamp(data.screened_at)}`;
  $("#facts-count").textContent = String(facts.length);
  $("#facts").replaceChildren(factsTable(facts));
  $("#names-created-count").textContent = String(created.length);
  $("#names-matched-count").textContent = String(matched.length);
  $("#names-created").replaceChildren(nameList(created));
  $("#names-matched").replaceChildren(nameList(matched));
  const written = data.written && data.written.tenures != null ? data.written.tenures : facts.length;
  renderMeter($("#source-meter"), [["Facts written", String(written)], ...tokenItems(data)]);
  $("#source-next").hidden = !subject;
  if (subject) {
    $("#source-ask").textContent = `Look up ${subject}`;
    $("#source-ask").dataset.subject = subject;
  }
  $("#source-out").hidden = false;
}

async function onSourceSubmit(event) {
  event.preventDefault();
  const title = $("#source-title").value.trim();
  const text = $("#source-text").value.trim();
  if (!title || !text || text.length > SOURCE_MAX) {
    const field = !title ? "title" : "text";
    showSourceError(!title ? "Add the name first." : !text ? "Paste the text first." : `Keep the text under ${SOURCE_MAX.toLocaleString("en-US")} characters.`);
    $(`#source-${field}`).focus();
    return;
  }
  showSourceError("");
  $("#source-out").hidden = true;
  setSourceBusy(true);
  renderPipeline("run");
  $("#source-status").textContent = "Reading the source.";
  try {
    const data = await api("/api/sources", { method: "POST", body: JSON.stringify({ title, text }) });
    renderPipeline("done", data.steps || []);
    renderSource(data, title);
    $("#source-status").textContent = `Done. ${(data.facts || []).length} facts found.`;
  } catch (err) {
    renderPipeline("idle");
    $("#source-status").textContent = "";
    showSourceError(err.message);
  } finally {
    setSourceBusy(false);
  }
}

function screenAbout(subject) {
  setMode("screen");
  $("#screen-name").value = subject;
  $("#screen").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  $("#screen-name").focus({ preventScroll: true });
}

function renderChanges(data, name, since) {
  const who = (data.entity && data.entity.name) || name;
  const added = data.added || [];
  $("#changes-body").replaceChildren(
    added.length
      ? h(
          "section",
          { class: "block", "aria-labelledby": "changes-added" },
          h("h3", { class: "label", id: "changes-added" }, "New records ", h("span", { class: "chip", text: String(added.length) })),
          h("ol", { class: "records" }, added.map((rec) => recordItem(rec, false)))
        )
      : h("div", { class: "block" }, h("p", { class: "empty-title", text: `Nothing has changed for ${who} since ${stamp(since)}.` }), h("p", { class: "help", text: "Add a document about them, then check again." }))
  );
}

async function openChanges(name, since, opener) {
  const mine = ++state.changesToken;
  state.opener = opener;
  const section = $("#changes");
  const body = $("#changes-body");
  section.hidden = false;
  $("#changes-for").textContent = `${name}, since ${stamp(since)}`;
  body.setAttribute("aria-busy", "true");
  body.replaceChildren(h("p", { class: "block muted", text: "Checking the graph." }));
  section.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  $("#changes-title").focus({ preventScroll: true });
  try {
    const data = await api(`/api/changes?name=${encodeURIComponent(name)}&since=${encodeURIComponent(since)}`);
    if (mine === state.changesToken) renderChanges(data, name, since);
  } catch (err) {
    if (mine === state.changesToken) body.replaceChildren(h("p", { class: "block help is-error", role: "alert", text: err.message }));
  } finally {
    if (mine === state.changesToken) body.setAttribute("aria-busy", "false");
  }
}

function closeChanges() {
  state.changesToken++;
  $("#changes").hidden = true;
  const back = state.opener && state.opener.isConnected && !state.opener.closest("[hidden]") ? state.opener : $("#source-title");
  back.focus();
}

function bindSource() {
  const text = $("#source-text");
  text.maxLength = SOURCE_MAX;
  $("#source-title").maxLength = TITLE_MAX;
  const count = $("#source-count");
  const update = () => {
    count.textContent = `${text.value.length.toLocaleString("en-US")} / ${SOURCE_MAX.toLocaleString("en-US")}`;
    count.classList.toggle("is-full", text.value.length >= SOURCE_MAX);
    showSourceError("");
  };
  text.addEventListener("input", update);
  $("#source-title").addEventListener("input", () => showSourceError(""));
  update();
  renderPipeline("idle");
  $("#source-form").addEventListener("submit", onSourceSubmit);
  $("#source-ask").addEventListener("click", (event) => screenAbout(event.currentTarget.dataset.subject));
  $("#source-changes").addEventListener("click", (event) => state.source && openChanges(state.source.subject, state.source.since, event.currentTarget));
  $("#changes-close").addEventListener("click", closeChanges);
  $("#source-sample").addEventListener("click", () => {
    $("#source-title").value = SAMPLE.title;
    text.value = SAMPLE.text;
    update();
    $("#source-submit").focus();
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setMode(mode) {
  state.mode = mode;
  $("main").dataset.mode = mode;
  $(`#mode-${mode}`).checked = true;
  document.querySelectorAll("[data-panel]").forEach((el) => {
    el.hidden = el.dataset.panel !== mode;
  });
}

async function screenCall(name, asOf, onWait) {
  const options = { method: "POST", body: JSON.stringify({ name, as_of: asOf }) };
  try {
    return await api("/api/screen", options);
  } catch (err) {
    if (err.status !== 429) throw err;
    const seconds = Math.min(err.retryAfter || DEFAULT_WAIT, MAX_WAIT);
    onWait(seconds);
    await sleep(seconds * 1000);
    return api("/api/screen", options);
  }
}

function validDate(text) {
  return DATE_FORM.test(text) && isoOf(dayOf(text)) === text;
}

function pendingText(name, seconds, waiting) {
  if (waiting) return `Too many requests. Waiting ${waiting} s, then trying again.`;
  if (seconds < SLOW_AFTER) return `Checking the graph for ${name}.`;
  return `Reading their Wikipedia page. A name that is not in the graph yet takes 5 to 20 seconds. ${seconds} s`;
}

function showScreenError(message) {
  const box = $("#screen-error");
  box.textContent = message;
  box.hidden = !message;
}

function matchLine(res) {
  if (!res.subject) return h("p", { class: "asked" }, `No match for “${res.query.name}”`);
  const typed = res.subject.name.toLowerCase() === res.query.name.trim().toLowerCase() ? null : ` You typed “${res.query.name}”.`;
  if (res.origin === "wikipedia" && res.fetched) return h("p", { class: "asked" }, "Matched from Wikipedia: ", h("a", { href: res.fetched.url, target: "_blank", rel: "noopener noreferrer", text: res.fetched.title }), typed);
  return h("p", { class: "asked" }, "In the graph.", typed);
}

function renderScreen(res) {
  const history = res.history || [];
  const explain = EXPLAIN[res.status];
  const meter = h("div", { class: "meter" });
  renderMeter(meter, [["Time", duration(res.latency_ms)], ...tokenItems(res)]);
  const copy = h("button", { class: "btn btn--small", type: "button", text: "Copy case note" });
  copy.addEventListener("click", () => copyText(copy, caseNote(res), "dossier-case-note.txt", "Copy case note"));
  $("#screen-card").replaceChildren(
    h(
      "header",
      { class: "card-head" },
      h("div", { class: "card-title-box" }, h("h2", { class: "card-title", tabindex: "-1", text: nameOf(res) }), matchLine(res)),
      h("span", { class: "chip", text: `Onboarding date ${res.query.as_of}` })
    ),
    h(
      "div",
      { class: "answer" },
      h("p", { class: `answer-value${res.status === "held" ? "" : " answer-value--plain"}`, text: res.headline }),
      explain ? h("p", { class: "answer-why", text: explain(res) }) : null,
      res.held.length ? h("ol", { class: "records roles" }, res.held.map((rec) => recordItem(rec, false, "Quote not found"))) : null,
      h("div", { class: "answer-foot" }, meter, copy)
    ),
    history.length
      ? h("details", { class: "more", open: res.status === "none_on_date" }, h("summary", { text: `Other dated records (${history.length})` }), h("div", { class: "more-body" }, h("ol", { class: "records" }, history.map((rec) => recordItem(rec, false, "Quote not found")))))
      : null
  );
}

function renderScreenPending(name, seconds, waiting) {
  $("#screen-card").replaceChildren(
    h("header", { class: "card-head" }, h("div", { class: "card-title-box" }, h("h2", { class: "card-title", text: name }))),
    h("div", { class: "answer" }, h("p", { class: "answer-value answer-value--plain answer-busy", text: pendingText(name, seconds, waiting) }))
  );
}

function renderScreenError(message) {
  $("#screen-card").replaceChildren(h("div", { class: "answer answer--none" }, h("p", { class: "answer-value answer-value--plain", text: "No result yet" }), h("p", { class: "answer-why", text: message })));
}

async function runScreen(name, asOf) {
  const mine = ++state.screenToken;
  const section = $("#screen-result");
  const wasHidden = section.hidden;
  const button = $("#screen-submit");
  const started = Date.now();
  let waiting = 0;
  section.hidden = false;
  if (wasHidden) section.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  $("#screen-card").setAttribute("aria-busy", "true");
  const tick = () => renderScreenPending(name, Math.round((Date.now() - started) / 1000), waiting);
  tick();
  const timer = setInterval(tick, 1000);
  try {
    const res = await screenCall(name, asOf, (seconds) => {
      waiting = seconds;
      tick();
    });
    if (mine !== state.screenToken) return;
    clearInterval(timer);
    state.screenRes = res;
    renderScreen(res);
  } catch (err) {
    if (mine === state.screenToken) {
      clearInterval(timer);
      renderScreenError(err.message);
    }
  } finally {
    clearInterval(timer);
    if (mine === state.screenToken) {
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      $("#screen-card").setAttribute("aria-busy", "false");
    }
  }
}

function onScreenSubmit(event) {
  event.preventDefault();
  const name = $("#screen-name").value.trim();
  const asOf = $("#screen-date").value;
  if (!name || !validDate(asOf)) {
    showScreenError(!name ? "Type the customer’s name first." : "Pick the onboarding date.");
    $(!name ? "#screen-name" : "#screen-date").focus();
    return;
  }
  showScreenError("");
  runScreen(name, asOf);
}

function parseBatch(text) {
  const rows = [];
  const bad = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const cut = line.includes("\t") ? line.lastIndexOf("\t") : line.lastIndexOf(",");
    const name = cut < 0 ? "" : line.slice(0, cut).trim();
    const date = cut < 0 ? "" : line.slice(cut + 1).trim();
    if (!name || !date) bad.push(`Line ${i + 1}: add a name and a date, like Jane Roe, 2020-03-01.`);
    else if (name.length > NAME_MAX) bad.push(`Line ${i + 1}: the name is longer than ${NAME_MAX} characters.`);
    else if (!validDate(date)) bad.push(`Line ${i + 1}: write the date as YYYY-MM-DD, like 2020-03-01.`);
    else rows.push({ name, asOf: date });
  });
  if (rows.length > BATCH_MAX) bad.push(`The list has ${rows.length} rows. The limit is ${BATCH_MAX}.`);
  if (!rows.length && !bad.length) bad.push("Add at least one customer first.");
  return { rows, bad };
}

function showBatchErrors(messages) {
  const box = $("#batch-errors");
  box.replaceChildren(...messages.map((text) => h("li", { text })));
  box.hidden = !messages.length;
}

function verifiedText(res) {
  const held = res.held;
  if (!held.length) return "Nothing to check";
  const found = held.filter((rec) => rec.quote && rec.quote_verified).length;
  return found === held.length ? "All quotes found" : `${found} of ${held.length} quotes found`;
}

const uniqueSources = (res) => [...new Map(res.held.map((rec) => [rec.source_url || rec.source_title, rec])).values()];

function rowSummary(row) {
  const res = row.res;
  if (row.error) return { name: row.name, result: `Could not look up: ${row.error}`, roles: "", verified: "", sources: [] };
  if (!res) return { name: row.name, result: row.running ? "Looking up" : "Waiting", roles: "", verified: "", sources: [] };
  return { name: nameOf(res), result: res.headline, roles: res.held.map((rec) => rec.text).join("; ") || "None", verified: verifiedText(res), sources: uniqueSources(res) };
}

function batchRow(row) {
  const sum = rowSummary(row);
  const detail = h("tr", { class: "batch-detail", hidden: !row.open }, h("td", { colspan: "6" }, batchDetail(row)));
  const toggle = h("button", { class: "row-toggle", type: "button", "aria-expanded": String(Boolean(row.open)), text: sum.name });
  toggle.addEventListener("click", () => {
    row.open = !row.open;
    toggle.setAttribute("aria-expanded", String(row.open));
    detail.hidden = !row.open;
  });
  const main = h(
    "tr",
    { class: `batch-row${row.error ? " is-error" : ""}` },
    h("th", { scope: "row", "data-label": "Name matched" }, toggle),
    h("td", { class: "measured", "data-label": "Date", text: row.asOf }),
    h("td", { "data-label": "Result", text: sum.result }),
    h("td", { "data-label": "Roles on that date", text: sum.roles }),
    h("td", { "data-label": "Verified", text: sum.verified }),
    h("td", { "data-label": "Source" }, sum.sources.map((rec) => h("p", null, sourceLink(rec))))
  );
  return [main, detail];
}

function batchDetail(row) {
  const res = row.res;
  if (row.error) return h("p", { class: "help is-error", text: row.error });
  if (!res) return h("p", { class: "muted", text: "Not looked up yet." });
  const explain = EXPLAIN[res.status];
  return h(
    "div",
    { class: "batch-detail-body" },
    matchLine(res),
    explain ? h("p", { class: "help", text: explain(res) }) : null,
    res.held.length ? h("ol", { class: "records roles" }, res.held.map((rec) => recordItem(rec, false, "Quote not found"))) : null
  );
}

function renderBatch() {
  $("#batch-body").replaceChildren(...state.batch.rows.flatMap(batchRow));
}

const csvCell = (value) => {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

function batchCsv(rows) {
  const head = ["Name entered", "Name matched", "Onboarding date", "Result", "Roles on that date", "Role dates", "Verified", "Quotes", "Sources", "Looked up at", "Matched from"];
  const lines = rows.map((row) => {
    const res = row.res;
    if (!res) return [row.name, "", row.asOf, `Could not look up: ${row.error || "not run"}`, "", "", "", "", "", "", ""];
    return [
      row.name,
      res.subject ? res.subject.name : "",
      row.asOf,
      res.headline,
      res.held.map((rec) => rec.text).join("; "),
      res.held.map(rangeText).join("; "),
      verifiedText(res),
      res.held.map((rec) => rec.quote || "").join(" | "),
      uniqueSources(res).map((rec) => rec.source_url || rec.source_title).join(" "),
      res.screened_at,
      res.origin === "wikipedia" && res.fetched ? `Wikipedia: ${res.fetched.title}` : "Graph",
    ];
  });
  return [head, ...lines].map((cells) => cells.map(csvCell).join(",")).join("\r\n");
}

function batchNotes(rows) {
  return rows.map((row) => (row.res ? caseNote(row.res) : `Dossier lookup note\nCustomer: ${row.name}\nOnboarding date: ${row.asOf}\nResult: could not look up. ${row.error || "Not run."}\n${DISCLAIMER}`)).join("\n\n");
}

async function onBatchSubmit(event) {
  event.preventDefault();
  const { rows, bad } = parseBatch($("#batch-text").value);
  showBatchErrors(bad);
  if (bad.length) return;
  const batch = { rows: rows.map((row) => ({ ...row, res: null, error: "", running: false, open: false })) };
  state.batch = batch;
  const section = $("#batch-result");
  const progress = $("#batch-progress");
  const submit = $("#batch-submit");
  const buttons = [$("#batch-csv"), $("#batch-notes")];
  section.hidden = false;
  section.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  submit.disabled = true;
  submit.setAttribute("aria-busy", "true");
  buttons.forEach((button) => {
    button.disabled = true;
  });
  renderBatch();
  for (const [i, row] of batch.rows.entries()) {
    if (state.batch !== batch) return;
    row.running = true;
    progress.textContent = `Looking up ${i + 1} of ${batch.rows.length}: ${row.name}`;
    renderBatch();
    try {
      row.res = await screenCall(row.name, row.asOf, (seconds) => {
        progress.textContent = `Looking up ${i + 1} of ${batch.rows.length}: waiting ${seconds} s for the rate limit`;
      });
    } catch (err) {
      row.error = err.message;
    }
    row.running = false;
    renderBatch();
  }
  const failed = batch.rows.filter((row) => row.error).length;
  progress.textContent = `Looked up ${batch.rows.length} of ${batch.rows.length}${failed ? `. ${failed} could not be looked up` : ""}`;
  submit.disabled = false;
  submit.setAttribute("aria-busy", "false");
  buttons.forEach((button) => {
    button.disabled = false;
  });
}

function exampleChip(ex) {
  const button = h("button", { class: "eg-btn", type: "button" }, h("span", { text: ex.name }), h("span", { class: "measured", text: ex.as_of }));
  button.addEventListener("click", () => {
    $("#screen-name").value = ex.name;
    $("#screen-date").value = ex.as_of;
    showScreenError("");
    $("#screen-form").requestSubmit();
  });
  return h("li", null, button);
}

async function loadScreenExamples() {
  try {
    state.examples = await api("/api/screen/examples");
  } catch {
    state.examples = [];
  }
  const has = state.examples.length > 0;
  $("#screen-examples").hidden = !has;
  if (!has) return;
  $("#screen-examples-list").replaceChildren(...state.examples.map(exampleChip));
  const area = $("#batch-text");
  if (!area.value.trim()) area.value = state.examples.slice(0, 5).map((ex) => `${ex.name}, ${ex.as_of}`).join("\n");
}

function bindScreen() {
  $("#screen-date").value = new Date().toISOString().slice(0, 10);
  document.querySelectorAll('input[name="mode"]').forEach((input) => input.addEventListener("change", () => setMode(input.value)));
  document.querySelectorAll("a[data-mode]").forEach((link) => link.addEventListener("click", () => setMode(link.dataset.mode)));
  $("#screen-form").addEventListener("submit", onScreenSubmit);
  $("#screen-name").addEventListener("input", () => showScreenError(""));
  $("#batch-form").addEventListener("submit", onBatchSubmit);
  $("#batch-text").addEventListener("input", () => showBatchErrors([]));
  $("#batch-csv").addEventListener("click", () => saveFile("dossier-lookups.csv", batchCsv(state.batch.rows), "text/csv"));
  $("#batch-notes").addEventListener("click", (event) => copyText(event.currentTarget, batchNotes(state.batch.rows), "dossier-case-notes.txt", "Copy case notes"));
  loadScreenExamples();
}

const CASE_KEY = "dossier.case";
const FILE_MAX = 2 * 1024 * 1024;
const BUSY_WAIT = 5;
const KIND_LABELS = { cv: "CV", employer_letter: "Employer letter", registry_extract: "Registry extract", annual_report: "Annual report", news: "News article", other: "Other" };
const PUBLIC_TIP = "model-judged, confirm in the source";
const GROUP_HELD = "Held on this date";
const GROUP_UNKNOWN = "End not stated";
const GROUP_UNKNOWN_HELP = "These started before this date and no document says they ended. They are not counted as held.";
const GROUP_RECENT = "Ended within 12 months before this date (12 months is the minimum look-back in EU and UK rules; FATF says it is risk-based): for analyst review";
const GROUP_RECENT_HELP = "Only roles that may be public office are listed here.";
const FILE_DISCLAIMER = "This note assists analyst review. Documents are read as provided.";

const fileState = { id: null, view: null, sample: false, busy: false, booting: true, tools: false, providers: [], asOfToken: 0, timer: null };

const kindLabel = (kind) => KIND_LABELS[kind] || String(kind || "Other");
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function entryPeriod(e) {
  if (e.start && e.end_state === "present") return `${e.start} to present`;
  if (e.start && e.end) return `${e.start} to ${e.end}`;
  if (e.start) return `from ${e.start}`;
  if (e.end) return `until ${e.end}`;
  return "undated";
}

const endNote = (e) => (e.start && e.end_state === "unknown" ? "end not stated" : null);
const isPublic = (e) => Boolean(fileState.view && (fileState.view.public_roles || []).includes(e.entry_id));
const isDated = (e) => Boolean(e.start || e.end);

function publicMark() {
  return h("span", { class: "chip chip--warn", tabindex: "0", title: PUBLIC_TIP }, "may be public office", h("span", { class: "visually-hidden", text: `, ${PUBLIC_TIP}` }));
}

const quoteChip = (e) => verifiedChip(e, "Quote found in source", "Quote not found in source");

function quoteBlock(e) {
  return e.quote ? h("p", { class: "quote" }, h("mark", { text: e.quote })) : h("p", { class: "quote quote--none", text: "No quoted sentence." });
}

function saveCase() {
  try {
    localStorage.setItem(CASE_KEY, JSON.stringify({ id: fileState.id, sample: fileState.sample }));
  } catch {}
}

function readSavedCase() {
  try {
    const saved = JSON.parse(localStorage.getItem(CASE_KEY));
    return saved && typeof saved.id === "string" ? saved : null;
  } catch {
    return null;
  }
}

function forgetCase() {
  try {
    localStorage.removeItem(CASE_KEY);
  } catch {}
}

function showCaseError(message) {
  const box = $("#case-error");
  box.textContent = message;
  box.hidden = !message;
  if (message) box.scrollIntoView({ behavior: "auto", block: "nearest" });
}

function syncFileControls() {
  const has = Boolean(fileState.id);
  const busy = fileState.busy;
  const docs = fileState.view ? (fileState.view.documents || []).length : 0;
  $("#case-top").hidden = has || fileState.booting;
  $("#file-bar").hidden = !has;
  $("#file-tools").hidden = fileState.booting || (has && !fileState.tools);
  $("#file-tools").classList.toggle("is-solo", !has);
  $("#file-side").hidden = !has;
  $("#docs-panel").hidden = !docs;
  $("#case-sample").disabled = busy || has;
  $("#doc-submit").disabled = busy;
  $("#case-delete").disabled = busy;
  $("#case-subject").readOnly = has;
  const toggle = $("#case-tools-toggle");
  toggle.textContent = fileState.tools ? "Close the form" : "Add a document";
  toggle.setAttribute("aria-expanded", String(fileState.tools));
  $("#case-lock").textContent = has ? `${fileState.sample ? "Sample file" : "File"} for ${fileState.view.subject}, ${plural(docs, "document", "documents")} read.` : "";
  $("#case-card").setAttribute("aria-busy", String(busy));
  $("#doc-submit").setAttribute("aria-busy", String(busy));
  renderSources();
}

function startWork(text) {
  fileState.busy = true;
  const bar = $("#case-work");
  const clock = $("#work-clock");
  $("#work-text").textContent = text;
  bar.hidden = false;
  const started = Date.now();
  clock.textContent = "0 s";
  clearInterval(fileState.timer);
  fileState.timer = setInterval(() => {
    clock.textContent = `${Math.round((Date.now() - started) / 1000)} s`;
  }, 1000);
  syncFileControls();
}

function stopWork() {
  fileState.busy = false;
  clearInterval(fileState.timer);
  $("#case-work").hidden = true;
  syncFileControls();
}

const setWork = (text) => {
  $("#work-text").textContent = text;
};

async function caseCall(path, options) {
  try {
    return await api(path, options);
  } catch (err) {
    if (err.status === 409) {
      setWork(`Another document is being read. Trying again in ${BUSY_WAIT} s.`);
      await sleep(BUSY_WAIT * 1000);
      return api(path, options);
    }
    if (err.status === 429) {
      const seconds = Math.min(err.retryAfter || DEFAULT_WAIT, MAX_WAIT);
      setWork(`Too many requests. Waiting ${seconds} s, then trying again.`);
      await sleep(seconds * 1000);
      return api(path, options);
    }
    throw err;
  }
}

const jsonJob = (path, fields) => (id, subject) => [path, { method: "POST", body: JSON.stringify({ case_id: id, subject, ...fields }) }];

function fileJob(file, fields) {
  return (id, subject) => {
    const form = new FormData();
    if (id) form.set("case_id", id);
    form.set("subject", subject);
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set("file", file);
    return ["/api/case/document/file", { method: "POST", body: form }];
  };
}

const providerJob = (name) => (id) => ["/api/case/provider", { method: "POST", body: JSON.stringify({ case_id: id, provider: name }) }];

function adopt(view, scroll) {
  const first = !fileState.view;
  fileState.id = view.case_id;
  fileState.view = view;
  saveCase();
  renderCase();
  syncFileControls();
  if (first && scroll) $("#case-result").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
}

function loseCase(message) {
  fileState.id = null;
  fileState.view = null;
  fileState.sample = false;
  fileState.asOfToken++;
  fileState.tools = false;
  forgetCase();
  $("#case-result").hidden = true;
  renderDocs();
  syncFileControls();
  if (message) showCaseError(message);
}

async function runJobs(jobs, workText, lenient, scroll = true) {
  const subject = fileState.view ? fileState.view.subject : $("#case-subject").value.trim();
  showCaseError("");
  startWork(workText(0, jobs.length));
  let done = 0;
  try {
    for (const [i, job] of jobs.entries()) {
      setWork(workText(i, jobs.length));
      const [path, options] = job(fileState.id, subject);
      adopt(await caseCall(path, options), scroll);
      done++;
    }
    setWork("Checking the date");
    await loadAsOf();
    return true;
  } catch (err) {
    if (err.status === 404 && !lenient) loseCase("This file is no longer on the server. Add the documents again.");
    else showCaseError(jobs.length > 1 ? `Stopped at document ${done + 1} of ${jobs.length}. ${err.message}` : err.message);
    return false;
  } finally {
    stopWork();
  }
}

async function loadSample(scroll = true) {
  showCaseError("");
  fileState.busy = true;
  let sample;
  try {
    sample = await api("/api/case/sample");
  } catch (err) {
    fileState.busy = false;
    showCaseError(err.message);
    return;
  }
  fileState.busy = false;
  $("#case-subject").value = sample.subject;
  fileState.sample = true;
  const jobs = sample.documents.map((d) => jsonJob("/api/case/document", { label: d.label, kind: d.kind, text: d.text }));
  const ok = await runJobs(jobs, (i, n) => `Reading document ${i + 1} of ${n}`, false, scroll);
  if (!ok && !fileState.id) fileState.sample = false;
}

function pickJob() {
  const source = document.querySelector('input[name="doc-source"]:checked').value;
  const kind = $("#doc-kind").value;
  const label = $("#doc-label").value.trim();
  if (source === "paste") {
    const text = $("#doc-text").value.trim();
    if (!text) return { error: "Paste the text first.", focus: "#doc-text" };
    return { job: jsonJob("/api/case/document", { label: label || "Pasted text", kind, text }) };
  }
  if (source === "file") {
    const file = $("#doc-file").files[0];
    if (!file) return { error: "Choose a .txt or .pdf file first.", focus: "#doc-file" };
    if (file.size > FILE_MAX) return { error: "That file is over 2 MB. Use a smaller one.", focus: "#doc-file" };
    return { job: fileJob(file, { label: label || file.name, kind }) };
  }
  const url = $("#doc-url").value.trim();
  if (!url) return { error: "Type the web page address first.", focus: "#doc-url" };
  let host = "Web page";
  try {
    host = new URL(url).hostname;
  } catch {}
  return { job: jsonJob("/api/case/document/url", { label: label || host, kind, url }) };
}

async function onDocSubmit(event) {
  event.preventDefault();
  if (fileState.busy) return;
  if (!fileState.view && !$("#case-subject").value.trim()) {
    showCaseError("Type the customer’s name first.");
    $("#case-subject").focus();
    return;
  }
  const picked = pickJob();
  if (picked.error) {
    showCaseError(picked.error);
    $(picked.focus).focus();
    return;
  }
  fileState.tools = true;
  const ok = await runJobs([picked.job], () => "Reading the document");
  if (!ok) return;
  $("#doc-label").value = "";
  $("#doc-text").value = "";
  $("#doc-file").value = "";
  $("#doc-url").value = "";
  updateDocCount();
}

async function addFromSource(provider) {
  if (fileState.busy || !fileState.id) return;
  await runJobs([providerJob(provider.name)], () => `Reading from ${provider.label}`, true);
}

async function deleteCase() {
  const id = fileState.id;
  if (!id || fileState.busy) return;
  fileState.busy = true;
  syncFileControls();
  try {
    await api(`/api/case/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    if (err.status !== 404) {
      fileState.busy = false;
      syncFileControls();
      showCaseError(err.message);
      return;
    }
  }
  fileState.busy = false;
  showCaseError("");
  loseCase("");
  $("#case-subject").value = "";
  $("#case-subject").focus();
}

async function loadAsOf() {
  const id = fileState.id;
  if (!id || !fileState.view) return;
  const date = $("#case-as-of").value;
  const mine = ++fileState.asOfToken;
  if (!validDate(date)) {
    fileState.view.as_of = null;
    renderAsOf();
    renderNote();
    return;
  }
  $("#asof-body").setAttribute("aria-busy", "true");
  $("#asof-body").replaceChildren(h("p", { class: "answer-busy", text: "Checking the date." }));
  try {
    const view = await api(`/api/case/${encodeURIComponent(id)}?as_of=${encodeURIComponent(date)}`);
    if (mine !== fileState.asOfToken) return;
    fileState.view.as_of = view.as_of;
    fileState.view.public_roles = view.public_roles || fileState.view.public_roles;
    renderCase();
  } catch (err) {
    if (mine !== fileState.asOfToken) return;
    if (err.status === 404) {
      loseCase("This file is no longer on the server. Add the documents again.");
      return;
    }
    $("#asof-body").replaceChildren(h("p", { class: "help is-error", role: "alert", text: err.message }));
  } finally {
    if (mine === fileState.asOfToken) $("#asof-body").setAttribute("aria-busy", "false");
  }
}

async function restoreCase(saved) {
  fileState.sample = Boolean(saved.sample);
  const date = $("#case-as-of").value;
  startWork("Loading your file");
  try {
    const view = await api(`/api/case/${encodeURIComponent(saved.id)}${validDate(date) ? `?as_of=${date}` : ""}`);
    $("#case-subject").value = view.subject;
    adopt(view, false);
  } catch (err) {
    if (err.status === 404) loseCase("Your earlier file is no longer on the server.");
    else showCaseError(err.message);
  } finally {
    stopWork();
  }
}

async function boot() {
  const saved = readSavedCase();
  if (saved) await restoreCase(saved);
  else await loadSample(false);
  fileState.booting = false;
  syncFileControls();
}

function docItem(d) {
  return h(
    "li",
    { class: "doc" },
    h("p", { class: "doc-name", text: d.label }),
    h("p", { class: "help", text: `${kindLabel(d.kind)}, ${Number(d.chars).toLocaleString("en-US")} characters` }),
    h("p", { class: "measured", text: `${plural(d.facts, "fact", "facts")}, ${d.dated} dated, ${plural(d.quotes_verified, "quote", "quotes")} found` })
  );
}

function renderDocs() {
  const docs = fileState.view ? fileState.view.documents || [] : [];
  $("#docs").replaceChildren(...docs.map(docItem));
}

function sourceState(p) {
  return p.configured ? "Ready" : `Needs ${(p.needs || []).join(", ")} on the server`;
}

function renderSources() {
  const list = fileState.providers;
  $("#sources-panel").hidden = !list.length;
  const added = fileState.view && fileState.view.coverage && fileState.view.coverage.wikipedia === "added";
  $("#sources").replaceChildren(
    ...list.map((p) => {
      const done = p.name === "wikipedia" && added;
      const button = h("button", { class: "btn btn--small", type: "button", text: done ? "Added" : "Add from this source", "aria-label": `${done ? "Added from" : "Add from"} ${p.label}` });
      button.disabled = fileState.busy || done;
      button.addEventListener("click", () => addFromSource(p));
      return h("li", { class: "doc" }, h("p", { class: "doc-name", text: p.label }), h("p", { class: "help", text: sourceState(p) }), p.configured ? h("div", null, button) : null);
    })
  );
}

async function loadProviders() {
  try {
    fileState.providers = await api("/api/providers");
  } catch {
    fileState.providers = [];
  }
  renderSources();
}

function conflictSide(e) {
  return h("div", { class: "side" }, h("p", { class: "label", text: e.doc_label }), h("p", { class: "rec-dates", text: entryPeriod(e) }), quoteBlock(e), quoteChip(e));
}

function conflictItem(c) {
  return h("li", { class: "conflict" }, h("p", { class: "conflict-plain", text: c.plain }), h("div", { class: "seams pair" }, conflictSide(c.a), conflictSide(c.b)));
}

function timelineTable(entries) {
  if (!entries.length) return h("p", { class: "muted", text: "No dated entries yet." });
  const heads = ["Period", "Role", "Organisation", "Document", "Quote"];
  return h(
    "div",
    { class: "facts-wrap" },
    h(
      "table",
      null,
      h("thead", null, h("tr", null, heads.map((text) => h("th", { scope: "col", text })))),
      h(
        "tbody",
        null,
        entries.map((e) =>
          h(
            "tr",
            null,
            h("th", { scope: "row", "data-label": "Period" }, h("span", { class: "measured", text: entryPeriod(e) }), endNote(e) ? h("span", { class: "tl-note", text: endNote(e) }) : null),
            h("td", { "data-label": "Role" }, h("span", { text: e.relation }), isPublic(e) ? publicMark() : null),
            h("td", { "data-label": "Organisation", text: e.object }),
            h("td", { "data-label": "Document", text: e.doc_label }),
            h("td", { "data-label": "Quote" }, h("div", { class: "quote-cell" }, quoteBlock(e), quoteChip(e)))
          )
        )
      )
    )
  );
}

function entryItem(e) {
  return h(
    "li",
    { class: "rec" },
    h("div", { class: "rec-head" }, h("span", { class: "rec-text", text: `${e.relation}: ${e.object}` }), h("span", { class: "rec-dates", text: entryPeriod(e) })),
    isPublic(e) ? publicMark() : null,
    quoteBlock(e),
    h("p", { class: "source" }, quoteChip(e), h("span", { text: e.doc_label }))
  );
}

function asOfGroups(block, byId) {
  const pick = (ids) => (ids || []).map((id) => byId.get(id)).filter(Boolean);
  return [
    { title: GROUP_HELD, entries: pick(block.held) },
    { title: GROUP_UNKNOWN, help: GROUP_UNKNOWN_HELP, entries: pick(block.unknown_end) },
    { title: GROUP_RECENT, help: GROUP_RECENT_HELP, entries: pick(block.ended_recently) },
  ].filter((g) => g.entries.length);
}

function renderAsOf() {
  const view = fileState.view;
  const box = $("#asof-body");
  if (!view) return;
  const block = view.as_of;
  if (!block) {
    box.replaceChildren(h("p", { class: "help", text: "Pick a date to see what the documents say they held that day." }));
    return;
  }
  const byId = new Map((view.timeline || []).map((e) => [e.entry_id, e]));
  box.replaceChildren(
    h("p", { class: "answer-value answer-value--plain", text: block.headline }),
    ...asOfGroups(block, byId).map((g) =>
      h("section", { class: "group" }, h("h4", { class: "group-title", text: g.title }), g.help ? h("p", { class: "help", text: g.help }) : null, h("ol", { class: "records" }, g.entries.map(entryItem)))
    )
  );
}

function totalsText(view) {
  const totals = view.totals || {};
  const docs = totals.documents ?? (view.documents || []).length;
  const ms = totals.latency_ms ?? (totals.seconds != null ? totals.seconds * 1000 : view.latency_ms);
  const cost = totals.cost_usd ?? view.cost_usd;
  if (!docs) return "";
  let text = `${plural(docs, "document", "documents")} read`;
  if (ms != null) text += ` in ${Math.round(ms / 1000)} s`;
  if (cost != null) text += ` for $${Number(Number(cost).toFixed(4))}`;
  return text;
}

function entryLines(e) {
  const lines = [`${e.relation}: ${e.object}, ${entryPeriod(e)}${endNote(e) ? ", end not stated" : ""}${isPublic(e) ? ", may be public office (model-judged, confirm in the source)" : ""}`, `Document: ${e.doc_label}`];
  if (e.quote) lines.push(`Quote: "${e.quote}" (${e.quote_verified ? "found word for word in the source" : "not found in the source"})`);
  return lines;
}

function fileNote(view) {
  const lines = ["Dossier file note", `Subject: ${view.subject}`, "", "Documents read"];
  lines.push(...((view.coverage && view.coverage.lines) || []));
  const totals = totalsText(view);
  if (totals) lines.push(totals);
  lines.push("", "Timeline");
  const entries = view.timeline || [];
  if (!entries.length) lines.push("No dated entries.");
  entries.forEach((e, i) => {
    const [first, ...rest] = entryLines(e);
    lines.push(`${i + 1}. ${first}`, ...rest.map((line) => `   ${line}`));
  });
  lines.push("", "Possible date conflicts for analyst review");
  const conflicts = view.conflicts || [];
  if (!conflicts.length) lines.push("None found between these documents.");
  conflicts.forEach((c) => {
    lines.push(`- ${c.plain}`);
    for (const e of [c.a, c.b]) lines.push(`   ${e.doc_label}: "${e.quote || "no quoted sentence"}" (${e.quote_verified ? "found word for word in the source" : "not found in the source"})`);
  });
  const block = view.as_of;
  lines.push("", block ? `Held on ${block.date}` : "Held on the as-of date");
  if (!block) lines.push("No date was set.");
  else {
    const byId = new Map(entries.map((e) => [e.entry_id, e]));
    lines.push(block.headline);
    for (const g of asOfGroups(block, byId)) {
      lines.push(`${g.title}:`);
      g.entries.forEach((e) => {
        const [first, ...rest] = entryLines(e);
        lines.push(`- ${first}`, ...rest.map((line) => `   ${line}`));
      });
    }
  }
  lines.push("", "Not searched", (view.coverage && view.coverage.limits) || "", "", FILE_DISCLAIMER, `Generated: ${stamp(new Date().toISOString())}`);
  return lines.join("\n");
}

function renderNote() {
  const view = fileState.view;
  if (view) $("#case-note").textContent = fileNote(view);
}

function renderCase() {
  const view = fileState.view;
  const section = $("#case-result");
  section.hidden = !view;
  renderDocs();
  if (!view) return;
  const entries = view.timeline || [];
  const conflicts = view.conflicts || [];
  const coverage = view.coverage || {};
  const dated = entries.filter(isDated).length;
  $("#case-title").textContent = view.subject;
  $("#case-sub").textContent = "For analyst review. Documents are read as provided.";
  $("#case-chip").hidden = !fileState.sample;
  $("#case-headline").textContent = `${plural(dated, "dated entry", "dated entries")} from ${plural((view.documents || []).length, "document", "documents")}`;
  const totals = totalsText(view);
  $("#case-totals").textContent = totals;
  $("#case-totals").hidden = !totals;
  const disagree = $("#case-disagree");
  disagree.textContent = conflicts.length ? `${plural(conflicts.length, "possible date conflict", "possible date conflicts")} between documents, for analyst review.` : "";
  disagree.hidden = !conflicts.length;
  $("#coverage-limits").textContent = coverage.limits || "";
  $("#coverage-lines").replaceChildren(...(coverage.lines || []).map((line) => h("li", { text: line })));
  const docCount = (view.documents || []).length;
  $("#conflicts-sec").hidden = !conflicts.length && docCount < 2;
  $("#conflicts-count").textContent = String(conflicts.length);
  $("#conflicts").replaceChildren(
    ...(conflicts.length ? conflicts.map(conflictItem) : [h("li", { class: "muted", text: "No date conflicts found between these documents." })])
  );
  $("#case-timeline").replaceChildren(timelineTable(entries));
  renderAsOf();
  renderNote();
  renderSources();
}

function updateDocCount() {
  const text = $("#doc-text");
  const count = $("#doc-count");
  count.textContent = `${text.value.length.toLocaleString("en-US")} / ${SOURCE_MAX.toLocaleString("en-US")}`;
  count.classList.toggle("is-full", text.value.length >= SOURCE_MAX);
}

function setDocSource(kind) {
  document.querySelectorAll("[data-src]").forEach((el) => {
    el.hidden = el.dataset.src !== kind;
  });
  showCaseError("");
}

function bindCase() {
  $("#case-as-of").value = new Date().toISOString().slice(0, 10);
  $("#doc-text").maxLength = SOURCE_MAX;
  $("#doc-text").addEventListener("input", () => {
    updateDocCount();
    showCaseError("");
  });
  $("#case-subject").addEventListener("input", () => showCaseError(""));
  document.querySelectorAll('input[name="doc-source"]').forEach((input) => input.addEventListener("change", () => setDocSource(input.value)));
  $("#case-sample").addEventListener("click", loadSample);
  $("#doc-form").addEventListener("submit", onDocSubmit);
  $("#case-delete").addEventListener("click", deleteCase);
  $("#case-as-of").addEventListener("change", loadAsOf);
  $("#case-copy").addEventListener("click", (event) => copyText(event.currentTarget, $("#case-note").textContent, "dossier-file-note.txt", "Copy file note"));
  $("#case-tools-toggle").addEventListener("click", () => {
    fileState.tools = !fileState.tools;
    syncFileControls();
    if (fileState.tools) $("#doc-label").focus();
  });
  updateDocCount();
  syncFileControls();
  loadProviders();
  boot();
}

function pctText(value) {
  return `${Math.round(value * 100)}`;
}

const REFERENCE_KEYS = new Set(["C", "E"]);

function pValue(p) {
  return p < 0.001 ? "under 0.001" : p.toFixed(3);
}

const costCell = (arm) => h("td", { class: "num", "data-label": "Cost per question", text: money(arm.cost_per_q) });

function armRow(arm, bench, headlineKey) {
  const total = arm.n || bench.n;
  const correct = arm.correct != null ? arm.correct : Math.round(arm.accuracy * total);
  const ref = REFERENCE_KEYS.has(arm.key);
  const ours = !ref && (arm.key === headlineKey || (!headlineKey && /dossier/i.test(arm.arm)));
  return h(
    "tr",
    { class: ours ? "is-ours" : ref ? "is-ref" : null },
    h("th", { scope: "row", "data-label": "Method", text: arm.arm }),
    h(
      "td",
      { "data-label": "Accuracy, 95% range" },
      h(
        "div",
        { class: "score" },
        h("span", { class: "score-big", text: `${pctText(arm.accuracy)}%` }),
        h(
          "span",
          { class: "range", role: "img", "aria-label": `${pctText(arm.accuracy)} percent, range ${pctText(arm.ci_low)} to ${pctText(arm.ci_high)}` },
          h("i", { style: `left:${arm.ci_low * 100}%;width:${(arm.ci_high - arm.ci_low) * 100}%` }),
          h("b", { style: `left:${arm.accuracy * 100}%` })
        ),
        h("span", { class: "score-sub", text: `${pctText(arm.ci_low)} to ${pctText(arm.ci_high)}, ${correct.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}` })
      )
    ),
    h("td", { class: "num", "data-label": "Context tokens", text: Number(arm.ctx_tokens).toLocaleString("en-US") }),
    costCell(arm),
    h("td", { class: "num", "data-label": "Median time", text: duration(arm.latency_p50_ms) })
  );
}

function buildFootnote(bench) {
  const arms = bench.arms.filter((arm) => arm.cost_per_q_with_ingest != null && arm.cost_per_q_with_ingest > arm.cost_per_q);
  if (!arms.length) return null;
  return h("p", { class: "help", text: `Cost per question once the graph build is counted: ${arms.map((arm) => `${arm.arm} ${money(arm.cost_per_q_with_ingest)}`).join("; ")}.` });
}

function testLines(bench, headlineKey) {
  const names = Object.fromEntries(bench.arms.map((arm) => [arm.key, arm.arm]));
  const lines = (bench.tests || []).map((t) =>
    h("li", { text: `Against ${names[t.vs] || t.vs}: Dossier alone was right on ${t.only_graph} questions, the other alone on ${t.only_baseline} (p ${t.p < 0.001 ? "" : "= "}${pValue(t.p)}).` })
  );
  return lines.length ? h("details", { class: "bench-tests more" }, h("summary", { text: "Paired significance tests (McNemar)" }), h("ul", null, lines)) : null;
}

function screeningTable(bench, headlineKey) {
  const rows = (bench.screening || []).filter((v) => !REFERENCE_KEYS.has(v.key));
  if (!rows.length) return null;
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  return h(
    "div",
    { class: "bench-tests" },
    h("p", { class: "label", text: "How often each method missed a dated record the question needed. Lower is better." }),
    h("p", { class: "help", text: `${rows[0].answerable.toLocaleString("en-US")} answerable questions.` }),
    h(
      "div",
      { class: "bench-wrap" },
      h(
        "table",
        null,
        h("thead", null, h("tr", null, h("th", { text: "Method" }), h("th", { class: "num", text: "Missed a record" }), h("th", { class: "num", text: "Right on one-date questions" }))),
        h(
          "tbody",
          null,
          rows.map((v) =>
            h(
              "tr",
              { class: v.key === headlineKey ? "is-ours" : null },
              h("th", { scope: "row", "data-label": "Method", text: v.arm }),
              h("td", { class: "num", "data-label": "Missed a record", text: `${pct(v.missed)} (${pct(v.missed_low)} to ${pct(v.missed_high)})` }),
              h("td", { class: "num", "data-label": "Right on one-date questions", text: `${pct(v.one_date_em)} of ${v.one_date.toLocaleString("en-US")}` })
            )
          )
        )
      )
    )
  );
}

function renderStats(data) {
  const box = $("#bench");
  box.replaceChildren(
    ...data.benchmarks.map((bench) => {
      const keys = bench.arms.map((arm) => arm.key);
      const headlineKey = keys.includes("Dx") ? "Dx" : keys.includes("D") ? "D" : null;
      const head = h(
        "div",
        { class: "bench-head" },
        h("h3", { text: `${bench.name}, ${bench.split}` }),
        h("p", { class: "label", text: bench.metric || `${bench.n} questions` }),
        bench.status === "pilot" ? h("span", { class: "pilot", text: "Pilot, not final" }) : null
      );
      const table = h(
        "table",
        null,
        h(
          "thead",
          null,
          h("tr", null, h("th", { text: "Method" }), h("th", { text: "Accuracy, 95% range" }), h("th", { class: "num", text: "Context tokens" }), h("th", { class: "num", text: "Cost per question" }), h("th", { class: "num", text: "Median time" }))
        ),
        h("tbody", null, bench.arms.map((arm) => armRow(arm, bench, headlineKey)))
      );
      return h("article", { class: "panel bench-card" }, head, h("div", { class: "bench-wrap" }, table), buildFootnote(bench), testLines(bench, headlineKey), screeningTable(bench, headlineKey));
    })
  );
}

async function loadStats() {
  try {
    renderStats(await api("/api/stats"));
  } catch {
    $("#bench").replaceChildren(h("p", { class: "muted", text: "The numbers could not load. Try again in a moment." }));
  }
}

function bindCopy() {
  const url = `${location.origin}/mcp`;
  $("#mcp-url").textContent = url;
  const button = $("#copy-mcp");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(url);
      flash(button, "Copied", "Copy the address");
    } catch {
      flash(button, "Select and copy it", "Copy the address");
    }
  });
}

function bindCardDate() {
  $("#card-as-of").addEventListener("change", (event) => {
    state.asOf = event.target.value || null;
    ask(false);
  });
  $("#clear-as-of").addEventListener("click", () => {
    state.asOf = null;
    ask(false);
  });
}

document.querySelectorAll('input[name="kind"]').forEach((input) => input.addEventListener("change", () => setKind(input.value)));
$("#ask").addEventListener("submit", onSubmit);
$("#question").addEventListener("input", () => $("#kind-hint").classList.remove("is-error"));
$("#copy-case").addEventListener("click", copyCase);
bindCardDate();
bindScreen();
bindCase();
bindCopy();
bindSource();
setKind("role");
loadStats();
api("/api/examples?kind=media").then((list) => {
  if (!list.length) $("#kind").hidden = true;
}, () => {
  $("#kind").hidden = true;
});
