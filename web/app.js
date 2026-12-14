const DAY = 864e5;
const MAX_CHAINS = 4;
const CHIP_CHARS = 60;

const KINDS = {
  role: {
    label: "Role check",
    placeholder: "What position did a person hold in Mar 2009?",
    hint: "Roles, teams, employers and owners, read from Wikipedia pages.",
  },
  media: {
    label: "Adverse media",
    placeholder: "Did TechCrunch report on a product before The Verge reported on it?",
    hint: "Questions that need several of 609 news articles from late 2023.",
  },
};

const state = { kind: "role", question: "", asOf: null, token: 0, entityKey: null, tl: null, result: null };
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

async function api(path, options) {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...options });
  if (!res.ok) {
    let detail = "Something went wrong. Try again.";
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
      else if (res.status === 422) detail = "Check the question and the date, then try again.";
    } catch {}
    throw new Error(detail);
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

function covers(rec, day) {
  if (day == null) return false;
  if (rec.published_at) return dayOf(rec.published_at) <= day;
  const start = dayOf(rec.start);
  if (start == null || start > day) return false;
  const end = dayOf(rec.end, "end");
  return end == null || end >= day;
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

function chipLabel(ex) {
  if (ex.label) return ex.label;
  return ex.question.length > CHIP_CHARS ? `${ex.question.slice(0, CHIP_CHARS).trimEnd()}…` : ex.question;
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
    ...examplesCache[kind].slice(0, 4).map((ex) =>
      h("li", null, h("button", { class: "try", type: "button", title: ex.question, text: chipLabel(ex), onclick: () => runExample(ex) }))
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
  syncDates();
  if (!state.result) renderPending();
  try {
    const res = await api("/api/ask", { method: "POST", body: JSON.stringify({ question: state.question, kind: state.kind, as_of: state.asOf }) });
    if (mine !== state.token) return;
    state.result = res;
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
  $("#records").replaceChildren();
  $("#meter").replaceChildren();
  $("#timeline").hidden = true;
}

function node(item) {
  return h("span", { class: `node${item.type === "person" ? " node--person" : ""}` }, h("b", { text: item.name }), h("span", { text: item.type }));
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

function renderRecords(records) {
  const day = state.asOf ? dayOf(state.asOf) : null;
  const list = $("#records");
  if (!records.length) {
    list.replaceChildren(h("li", { class: "muted", text: "No records to show." }));
    return;
  }
  list.replaceChildren(
    ...records.map((rec) => {
      const source = rec.source_url
        ? h("a", { href: rec.source_url, target: "_blank", rel: "noopener noreferrer", text: rec.source_title })
        : h("span", { text: rec.source_title });
      return h(
        "li",
        { class: "rec" },
        h(
          "div",
          { class: "rec-head" },
          h("span", { class: "rec-text", text: rec.text }),
          h("span", { class: "rec-dates", text: rangeText(rec) })
        ),
        day != null && state.kind === "role" && covers(rec, day) ? h("span", { class: "chip chip--ok", text: "Covers this date" }) : null,
        rec.quote ? h("p", { class: "quote" }, h("mark", { text: rec.quote })) : h("p", { class: "quote quote--none", text: "This record has no quoted sentence." }),
        h(
          "p",
          { class: "source" },
          source,
          rec.published_at ? h("span", { class: "measured", text: `published ${rec.published_at}` }) : null,
          h("span", { class: "measured", text: rec.source_id })
        )
      );
    })
  );
}

function renderMeter(res) {
  const items = [
    ["Time", duration(res.latency_ms)],
    ["Tokens in", Number(res.tokens_in).toLocaleString("en-US")],
    ["Tokens out", Number(res.tokens_out).toLocaleString("en-US")],
    ["Cost", money(res.cost_usd)],
    ["Model", res.model],
  ];
  $("#meter").replaceChildren(
    ...items.map(([label, value]) => h("div", { class: "meter-item" }, h("p", { class: "label", text: label }), h("p", { class: "measured", text: value })))
  );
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
  renderChains(res.path || []);
  renderRecords(res.records || []);
  renderMeter(res);
  syncDates();
}

function hideTimeline() {
  $("#timeline").hidden = true;
  state.tl = null;
}

async function loadTimeline(res, mine) {
  const name = (res.path && res.path[0] && res.path[0].from.name) || (state.tl && state.tl.name);
  if (!name) {
    hideTimeline();
    return;
  }
  const key = `${state.kind}:${name}`;
  if (key === state.entityKey && state.tl) {
    applyAsOf();
    return;
  }
  try {
    const data = await api(`/api/entity?name=${encodeURIComponent(name)}&kind=${state.kind}`);
    if (mine !== state.token) return;
    state.entityKey = key;
    buildTimeline(name, data.records || [], res);
  } catch {
    state.entityKey = null;
    hideTimeline();
  }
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
      h("span", { class: "tl-label", title: `${r.rec.text} (${rangeText(r.rec)})`, text: r.rec.text }),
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
  applyAsOf();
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
  for (const item of tl.items) item.li.classList.toggle("is-active", set && covers(item.rec, day));
  $("#timeline-help").textContent = set
    ? `Bars lit in amber cover ${state.asOf}. Drag the line to ask as of another day.`
    : "Drag the line, or use the arrow keys, to ask as of another day.";
}

function moveTo(day, commit) {
  const tl = state.tl;
  if (!tl) return;
  const clamped = Math.min(tl.max, Math.max(tl.min, day));
  state.asOf = isoOf(clamped);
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
      return h("article", { class: "panel bench-card" }, head, h("div", { class: "bench-wrap" }, table), testLines(bench, headlineKey));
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
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select and copy it";
    }
    setTimeout(() => {
      button.textContent = "Copy the address";
    }, 1800);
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
bindCardDate();
bindCopy();
setKind("role");
loadStats();
