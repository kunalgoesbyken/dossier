const DAY = 864e5;
const MAX_CHAINS = 4;

const KINDS = {
  role: {
    label: "Role on a date",
    placeholder: "What position did John Bruton hold in Oct 1996?",
    hint: "Name a person and a date. Roles, teams, employers and spouses from 749 Wikipedia pages.",
  },
  media: {
    label: "Adverse media",
    placeholder: "Did TechCrunch report on a product before The Verge reported on it?",
    hint: "Questions that need several of 609 news articles from late 2023.",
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
const BAD_INPUT = "That input was not accepted. Check its length and try again.";
const OFFLINE = "Could not reach the server. Check your connection and try again.";

const state = { kind: "role", question: "", asOf: null, token: 0, entityKey: null, tl: null, result: null, checkedAt: null, cover: null, source: null, sourceTimer: null, changesToken: 0, opener: null };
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
  if (STATUS_TEXT[res.status]) return STATUS_TEXT[res.status];
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (typeof (body && body.detail) === "string") return body.detail;
  if (res.status === 422) return "Check the question and the date, then try again.";
  if (res.status === 400) return BAD_INPUT;
  return "Something went wrong. Try again.";
}

async function api(path, options) {
  let res;
  try {
    res = await fetch(path, { headers: { "content-type": "application/json" }, ...options });
  } catch {
    throw new Error(OFFLINE);
  }
  if (!res.ok) throw new Error(await failure(res));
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

function recordItem(rec, withCover = true) {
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
      verifiedChip(rec, "Quote found in source", "Paraphrased"),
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

function caseNote(res) {
  const parse = res.parse || {};
  const asked = [parse.from, parse.to].filter(Boolean).join(" to ");
  const rec = res.abstained ? null : proofRecord(res);
  const lines = [
    "Dossier screening note",
    `Checked: ${stamp(state.checkedAt)}`,
    `Check: ${KINDS[state.kind].label}`,
    `Subject: ${subjectOf(res) || "not found in the graph"}`,
    `Question: ${state.question}`,
    `As of: ${state.asOf || asked || "not stated"}`,
    `Result: ${res.abstained ? `no answer. ${res.answer}` : res.answer}`,
  ];
  if (rec) {
    lines.push(
      `Record: ${rec.text}, ${rangeText(rec)}`,
      `Evidence: "${rec.quote}" (${rec.quote_verified ? "found word for word in the source" : "paraphrased"})`,
      `Source: ${rec.source_title}${rec.source_url ? `, ${rec.source_url}` : ", added by hand in this demo"}`
    );
  }
  lines.push(`Model: ${res.model}, ${money(res.cost_usd)}, ${duration(res.latency_ms)}`, "This note is evidence for an analyst to review, not a decision.");
  return lines.join("\n");
}

function flash(button, text, rest) {
  button.textContent = text;
  setTimeout(() => {
    button.textContent = rest;
  }, 1800);
}

function saveFile(name, text) {
  const link = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function copyCase(event) {
  const button = event.currentTarget;
  const text = caseNote(state.result);
  try {
    await navigator.clipboard.writeText(text);
    flash(button, "Copied", "Copy case note");
  } catch {
    saveFile("dossier-case-note.txt", text);
    flash(button, "Saved as a file", "Copy case note");
  }
}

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
  $("#source-stamp").textContent = `Screened ${stamp(data.screened_at)}`;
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
    $("#source-ask").textContent = `Ask about ${subject}`;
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

function askAbout(subject) {
  $("#kind-role").checked = true;
  setKind("role");
  $("#question").value = `What position does ${subject} hold?`;
  $("#ask").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
  $("#question").focus({ preventScroll: true });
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
  $("#source-ask").addEventListener("click", (event) => askAbout(event.currentTarget.dataset.subject));
  $("#source-changes").addEventListener("click", (event) => state.source && openChanges(state.source.subject, state.source.since, event.currentTarget));
  $("#changes-close").addEventListener("click", closeChanges);
  $("#source-sample").addEventListener("click", () => {
    $("#source-title").value = SAMPLE.title;
    text.value = SAMPLE.text;
    update();
    $("#source-submit").focus();
  });
}

function pctText(value) {
  return `${Math.round(value * 100)}`;
}

const REFERENCE_KEYS = new Set(["C", "E"]);

function pValue(p) {
  return p < 0.001 ? "under 0.001" : p.toFixed(3);
}

function costCell(arm) {
  const build = arm.cost_per_q_with_ingest;
  const extra = build != null && build > arm.cost_per_q ? h("span", { class: "sub", text: `${money(build)} with graph build` }) : null;
  return h("td", { class: "num", "data-label": "Cost per question" }, h("span", { text: money(arm.cost_per_q) }), extra);
}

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
        h("span", { class: "score-text" }, `${correct}/${total}, ${pctText(arm.accuracy)}% `, h("span", { text: `(${pctText(arm.ci_low)} to ${pctText(arm.ci_high)})` })),
        h(
          "span",
          { class: "range", role: "img", "aria-label": `${pctText(arm.accuracy)} percent, range ${pctText(arm.ci_low)} to ${pctText(arm.ci_high)}` },
          h("i", { style: `left:${arm.ci_low * 100}%;width:${(arm.ci_high - arm.ci_low) * 100}%` }),
          h("b", { style: `left:${arm.accuracy * 100}%` })
        )
      )
    ),
    h("td", { class: "num", "data-label": "Context tokens", text: Number(arm.ctx_tokens).toLocaleString("en-US") }),
    costCell(arm),
    h("td", { class: "num", "data-label": "Median time", text: duration(arm.latency_p50_ms) })
  );
}

function testLines(bench, headlineKey) {
  const names = Object.fromEntries(bench.arms.map((arm) => [arm.key, arm.arm]));
  const lines = (bench.tests || []).map((t) =>
    h("li", { text: `Against ${names[t.vs] || t.vs}: Dossier alone was right on ${t.only_graph} questions, the other alone on ${t.only_baseline} (p ${t.p < 0.001 ? "" : "= "}${pValue(t.p)}).` })
  );
  return lines.length ? h("div", { class: "bench-tests" }, h("p", { class: "label", text: "Paired tests on the same questions" }), h("ul", null, lines)) : null;
}

function screeningTable(bench, headlineKey) {
  const rows = (bench.screening || []).filter((v) => !REFERENCE_KEYS.has(v.key));
  if (!rows.length) return null;
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  return h(
    "div",
    { class: "bench-tests" },
    h("p", { class: "label", text: `Screening view: a missed record is a person with a role the method said it could not find (${rows[0].answerable.toLocaleString("en-US")} answerable questions)` }),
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
      return h("article", { class: "panel bench-card" }, head, h("div", { class: "bench-wrap" }, table), testLines(bench, headlineKey), screeningTable(bench, headlineKey));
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
bindCopy();
bindSource();
setKind("role");
loadStats();
api("/api/examples?kind=media").then((list) => {
  if (!list.length) $("#kind").hidden = true;
}, () => {
  $("#kind").hidden = true;
});
