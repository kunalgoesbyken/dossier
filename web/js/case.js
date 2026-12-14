import { h, clear, setBusy, announce, showError, reveal, todayLocal, fmt, copyText, table } from "./dom.js";
import { api, LIMITS, withRetry, friendly } from "./api.js";
import { createTimeline, entryPeriod, endNote, isDated, relationWord } from "./timeline.js";

const CASE_KEY = "dossier.case";
const SAMPLE_AS_OF = "2024-03-01";
const KINDS = [
  ["cv", "CV"],
  ["employer_letter", "Employer letter"],
  ["registry_extract", "Registry extract"],
  ["annual_report", "Annual report"],
  ["news", "News article"],
  ["other", "Other"],
];
const SOURCES = [
  ["file", "File"],
  ["paste", "Paste text"],
  ["url", "Web page"],
];
const MODES = [
  ["organisation", "By organisation"],
  ["document", "By document"],
];
const SHOW_AFTER_MS = 300;
const HOLD_MS = 400;
const AS_OF_DEBOUNCE_MS = 300;
const COPIED_MS = 1800;
const FIRST_ROWS = 8;
const CHANGE_GROUPS = [
  ["added", "Added"],
  ["revised", "Revised"],
  ["retired", "Retired"],
];
const NO_TEXT = "No readable text was found.";
const SCAN_MESSAGE = "This PDF is a scan; paste the text instead.";
const NO_ROLES = "Read, but no role with a date was found.";
const PUBLIC_TIP = "Flagged by an AI model. Check the source.";
const NOTE_FLAG = "flagged by an AI model, check the source";
const DISCLAIMER = "This note assists analyst review. Documents are read as provided.";

const plural = (n, one, many) => `${fmt.int(n)} ${n === 1 ? one : many}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isAbort = (error) => error?.name === "AbortError";
const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
const kindLabel = (kind) => Object.fromEntries(KINDS)[kind] || "Other";

function readSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(CASE_KEY));
    return saved && typeof saved.id === "string" ? saved : null;
  } catch {
    return null;
  }
}

function writeSaved(saved) {
  try {
    if (saved) localStorage.setItem(CASE_KEY, JSON.stringify(saved));
    else localStorage.removeItem(CASE_KEY);
  } catch {
    return;
  }
}

const quoteFound = (entry) => (entry.quote_verified ? "Quote found in source" : "Quote not found in source");

function quoteBlock(entry) {
  return entry.quote ? h("blockquote", { class: "quote" }, h("mark", { text: entry.quote })) : h("p", { class: "muted", text: "No quoted sentence." });
}

function quoteStatus(entry) {
  if (!entry.quote) return null;
  return h("p", { class: entry.quote_verified ? "quote-state muted" : "quote-state", text: entry.quote_verified ? quoteFound(entry) : "" }, entry.quote_verified ? null : h("span", { class: "tag", text: quoteFound(entry) }));
}

const docLine = (entry) => {
  const kind = kindLabel(entry.doc_kind);
  return kind === entry.doc_label ? kind : `${entry.doc_label}, ${kind}`;
};

const publicTag = () => h("span", { class: "tag", text: "may be public office" });

const roleName = (entry) => {
  const word = relationWord(entry);
  return word ? `${word}: ${entry.object}` : entry.object;
};

function noteEntryLines(entry, isPublic) {
  const flags = [endNote(entry), isPublic ? `may be public office (${NOTE_FLAG})` : ""].filter(Boolean);
  const head = [roleName(entry), entry.organisation, entryPeriod(entry), ...flags].filter(Boolean).join(", ");
  const lines = [head, `Document: ${entry.doc_label}`];
  if (entry.quote) lines.push(`Quote: "${entry.quote}" (${entry.quote_verified ? "found word for word in the source" : "not found in the source"})`);
  return lines;
}

function indented(lines, prefix) {
  const [first, ...rest] = lines;
  return [`${prefix}${first}`, ...rest.map((line) => `   ${line}`)];
}

function asOfGroups(block, byId) {
  const pick = (ids) => (ids || []).map((id) => byId.get(id)).filter(Boolean);
  return [
    { key: "held", title: "Held on this date", entries: pick(block.held) },
    { key: "unknown", title: "End not stated", help: "These started before this date and no document says they ended. They are not counted as held.", entries: pick(block.unknown_end) },
    { key: "recent", title: `Possible public-office roles that ended in the ${block.lookback_months} months before this date`, help: block.ended_recently_note, entries: pick(block.ended_recently) },
  ].filter((group) => group.entries.length);
}

function totalsText(view) {
  const totals = view.totals || {};
  const docs = totals.documents ?? (view.documents || []).length;
  if (!docs) return "";
  const seconds = totals.seconds != null ? ` in ${Math.round(totals.seconds)} s` : "";
  const cost = totals.cost_usd != null ? ` for ${fmt.usd(totals.cost_usd)}` : "";
  return `${plural(docs, "document", "documents")} read${seconds}${cost}`;
}

function fileNote(view) {
  const entries = view.timeline || [];
  const publicIds = new Set(view.public_roles || []);
  const lines = ["Dossier file note", `Subject: ${view.subject}`, "", "Documents read", ...((view.coverage && view.coverage.lines) || [])];
  const totals = totalsText(view);
  if (totals) lines.push(totals);
  lines.push("", "Timeline");
  if (!entries.length) lines.push("No dated entries.");
  entries.forEach((entry, index) => lines.push(...indented(noteEntryLines(entry, publicIds.has(entry.entry_id)), `${index + 1}. `)));
  lines.push("", "Possible date conflicts for analyst review");
  const conflicts = view.conflicts || [];
  if (!conflicts.length) lines.push("None found between these documents.");
  conflicts.forEach((conflict) => {
    lines.push(`- ${conflict.object}: ${conflict.plain}`);
    [conflict.a, conflict.b].forEach((entry) => lines.push(`   ${entry.doc_label}: "${entry.quote || "no quoted sentence"}" (${entry.quote_verified ? "found word for word in the source" : "not found in the source"})`));
  });
  const block = view.as_of;
  lines.push("", block ? `Held on ${block.date}` : "Held on the as-of date");
  if (!block) lines.push("No date was set.");
  else {
    const byId = new Map(entries.map((entry) => [entry.entry_id, entry]));
    lines.push(block.headline);
    asOfGroups(block, byId).forEach((group) => {
      lines.push(`${group.title}:`);
      group.entries.forEach((entry) => lines.push(...indented(noteEntryLines(entry, publicIds.has(entry.entry_id)), "- ")));
    });
  }
  lines.push("", "Not searched", (view.coverage && view.coverage.limits) || "", "", DISCLAIMER, `Generated: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`);
  return lines.join("\n");
}

export function mountCase(container) {
  const state = {
    id: null,
    view: null,
    subject: "",
    sample: false,
    pending: [],
    run: null,
    starting: false,
    mode: "organisation",
    asOf: todayLocal(),
    selectedId: null,
    opener: null,
    providers: [],
    openConflicts: new Set(),
    tableAll: false,
    noteOpen: false,
    confirmDelete: false,
    asOfController: null,
    asOfTimer: null,
    asOfError: "",
    asOfLoading: false,
    seen: new Set(),
    history: [],
    changes: { key: null, byDoc: {} },
    stepIndex: null,
    itemCount: 0,
    spoken: "",
  };

  const timeline = createTimeline({ onSelect: selectEntry, onAsOf: handleCursor, onConflict: openConflict });
  const isBusy = () => Boolean(state.run || state.starting);

  const title = h("h2", { class: "case-title", tabindex: "-1" });
  const subtitle = h("p", { class: "case-sub muted" });
  const copyButton = h("button", { class: "btn btn--primary", type: "button", text: "Copy file note", onclick: copyNote });
  const addButton = h("button", { class: "btn", type: "button", text: "Add document", onclick: focusAdder });
  const deleteSlot = h("span", { class: "case-delete" });
  const actions = h("div", { class: "case-actions" }, copyButton, addButton, deleteSlot);
  const head = h("header", { class: "case-head" }, h("div", { class: "case-heading" }, title, subtitle), actions);

  const docList = h("ul", { class: "doc-list rule-list" });
  const docScroll = h("div", { class: "doc-scroll", role: "region", "aria-label": "Documents" }, docList);
  const providerList = h("div", { class: "provider-list" });
  const railHeading = h("h3", { class: "rail-heading", text: "Documents" });
  const adder = buildAdder();
  const rail = h("aside", { class: "case-rail", "aria-label": "Documents" }, railHeading, docScroll, providerList, adder.root);

  const errorBox = h("div", { class: "notice case-error", hidden: true });
  const summary = h("p", { class: "case-summary" });
  const scope = h("div", { class: "case-scope" });
  const modeControl = h(
    "div",
    { class: "seg", role: "radiogroup", "aria-label": "Group the timeline" },
    MODES.map(([value, label], index) => h("label", null, h("input", { type: "radio", name: "tl-mode", value, checked: index === 0, onchange: () => setMode(value) }), label))
  );
  const asOfInput = h("input", { class: "field", type: "date", id: "case-as-of", value: state.asOf, "aria-label": "As of date", onchange: onAsOfInput });
  const todayButton = h("button", { class: "btn", type: "button", text: "Today", onclick: () => setAsOf(todayLocal(), true) });
  const toolbar = h("div", { class: "tl-toolbar" }, modeControl, h("div", { class: "tl-asof" }, h("label", { for: "case-as-of", text: "As of" }), h("span", { class: "field-row" }, asOfInput, todayButton)));
  const emptyBox = h(
    "div",
    { class: "case-empty" },
    h("p", { class: "case-empty-text", text: "Start with the sample case, a synthetic customer with a few documents. Or add your own on the left." }),
    h("button", { class: "btn", type: "button", text: "Build the sample timeline", onclick: () => loadSample(true) })
  );
  const historySection = h("section", { class: "case-section case-history", "aria-labelledby": "history-title" });
  const answer = h("section", { class: "case-answer", "aria-label": "What the documents say on this date" });
  const conflicts = h("section", { class: "case-section", "aria-labelledby": "conflicts-title" });
  const entriesSection = h("section", { class: "case-section", "aria-labelledby": "entries-title" });
  const noteSection = h("section", { class: "case-section", "aria-labelledby": "note-title" });
  const askInput = h("input", { class: "field", type: "text", id: "case-ask-q", maxlength: "300", placeholder: "Which roles were held in March 2016?", autocomplete: "off" });
  const askButton = h("button", { class: "btn", type: "submit", text: "Ask" });
  const askResult = h("div", { class: "case-ask-result", "aria-live": "polite" });
  const askSection = h(
    "section",
    { class: "case-section case-ask", "aria-labelledby": "case-ask-title" },
    h("h3", { id: "case-ask-title", text: "Ask this file" }),
    h("p", { class: "muted", text: "Answers come only from this file's dated entries. If the file does not mention what you ask about, it says so without calling a model." }),
    h("form", { class: "field-row", onsubmit: (event) => { event.preventDefault(); askFile(); } }, h("label", { for: "case-ask-q", class: "sr-only", text: "Question about this file" }), askInput, askButton),
    askResult
  );
  const main = h("div", { class: "case-main" }, errorBox, emptyBox, summary, historySection, scope, toolbar, timeline.el, answer, askSection, conflicts, entriesSection, noteSection);

  function askRecord(entry) {
    return h("li", null, h("p", null, h("span", { class: "num", text: `[${entry.n}] ` }), `${roleName(entry)}${entry.organisation ? `, ${entry.organisation}` : ""}, ${entryPeriod(entry)}`, h("span", { class: "muted", text: ` (${entry.doc_label})` })), quoteBlock(entry));
  }

  function askView(res) {
    if (res.cannot_answer) {
      const missing = (res.missing_terms || []).filter(Boolean);
      return [h("p", { class: "answer-line", text: "This file cannot answer that." }), h("p", { class: "muted", text: missing.length ? `Not found in any document in this file: ${missing.join(", ")}. No model was called.` : "No model was called." })];
    }
    const records = res.records || [];
    const cited = new Set([...String(res.answer || "").matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
    const shown = cited.size ? records.filter((entry) => cited.has(entry.n)) : records;
    return [h("p", { class: "answer-line", text: res.answer }), shown.length ? h("ol", { class: "rule-list" }, shown.map(askRecord)) : null];
  }

  async function askFile() {
    const question = askInput.value.trim();
    if (!state.id || question.length < 3) return;
    askButton.disabled = true;
    clear(askResult);
    askResult.append(h("p", { class: "muted", text: "Reading the file." }));
    try {
      const res = await api(`/api/case/${encodeURIComponent(state.id)}/ask`, { method: "POST", body: { question } });
      clear(askResult);
      askResult.append(...askView(res).filter(Boolean));
    } catch (error) {
      clear(askResult);
      const box = h("div", { class: "notice" });
      showError(box, friendly(error), askFile);
      askResult.append(box);
    } finally {
      askButton.disabled = false;
    }
  }

  function renderAsk() {
    askSection.hidden = !state.view || Boolean(state.run);
    if (askSection.dataset.case !== String(state.id)) {
      askSection.dataset.case = String(state.id);
      clear(askResult);
    }
  }

  const drawerTitle = h("h3", { class: "drawer-title", tabindex: "-1" });
  const drawerBody = h("div", { class: "drawer-body" });
  const drawer = h(
    "aside",
    { class: "drawer", "aria-label": "Evidence for the selected entry", inert: true },
    h("div", { class: "drawer-head" }, drawerTitle, h("button", { class: "btn btn--sm", type: "button", text: "Close", onclick: closeDrawer })),
    drawerBody
  );

  const root = h("div", { class: "case" }, head, rail, main, drawer);
  container.replaceChildren(root);
  container.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.selectedId) closeDrawer();
  });
  watchDocScroll();
  renderAll();
  boot();
  document.addEventListener("dossier:sample", () => (state.id ? reveal(title) : loadSample(true)));
  document.addEventListener("dossier:add", focusAdder);

  function watchDocScroll() {
    const query = matchMedia("(max-width: 60rem)");
    const sync = () => (query.matches ? docScroll.setAttribute("tabindex", "0") : docScroll.removeAttribute("tabindex"));
    query.addEventListener("change", sync);
    sync();
  }

  function entries() {
    return state.view ? state.view.timeline || [] : [];
  }

  function publicKey() {
    return [...publicIds()].sort().join("|");
  }

  function publicIds() {
    return new Set(state.view ? state.view.public_roles || [] : []);
  }

  function newItem(label, kind, isPdf = false) {
    state.itemCount += 1;
    return { key: state.itemCount, label, kind, isPdf, status: "waiting", error: "", wait: "", shownAt: 0, retry: null };
  }

  function caseFields(extra) {
    return { case_id: state.id, subject: state.subject, ...extra };
  }

  function textJob(item, text) {
    return { item, call: (signal) => api("/api/case/document", { method: "POST", body: caseFields({ label: item.label, kind: item.kind, text }), signal }) };
  }

  function urlJob(item, url) {
    return { item, call: (signal) => api("/api/case/document/url", { method: "POST", body: caseFields({ label: item.label, kind: item.kind, url }), signal }) };
  }

  function fileJob(item, file) {
    return {
      item,
      call: (signal) => {
        const form = new FormData();
        if (state.id) form.set("case_id", state.id);
        form.set("subject", state.subject);
        form.set("label", item.label);
        form.set("kind", item.kind);
        form.set("file", file);
        return api("/api/case/document/file", { method: "POST", body: form, signal });
      },
    };
  }

  function providerJob(provider) {
    const item = newItem(provider.label, "other");
    return { item, isProvider: true, call: (signal) => api("/api/case/provider", { method: "POST", body: { case_id: state.id, provider: provider.name }, signal }) };
  }

  function setSavedState() {
    writeSaved(state.id ? { id: state.id, sample: state.sample } : null);
  }

  function adopt(view) {
    state.history = view.history || [];
    state.stepIndex = null;
    state.id = view.case_id;
    state.view = { ...view, as_of: null };
    state.subject = view.subject;
    setSavedState();
  }

  function resetCase() {
    state.id = null;
    state.view = null;
    state.sample = false;
    state.subject = "";
    state.pending = [];
    state.selectedId = null;
    state.openConflicts = new Set();
    state.seen = new Set();
    state.history = [];
    state.stepIndex = null;
    state.tableAll = false;
    state.confirmDelete = false;
    state.asOf = todayLocal();
    state.asOfController?.abort();
    clearTimeout(state.asOfTimer);
    writeSaved(null);
    syncAsOfInput();
  }

  async function caseIsGone() {
    try {
      await api(`/api/case/${encodeURIComponent(state.id)}`);
      return false;
    } catch (error) {
      return error.status === 404;
    }
  }

  async function handleLost(message) {
    resetCase();
    renderAll();
    await loadSample(false, message);
  }

  function failureText(item, error) {
    if (item.isPdf && error.status === 422 && error.message === NO_TEXT) return SCAN_MESSAGE;
    if (error.status === 422) return `${item.label} could not be read. ${error.message}`;
    if (error.status === 404 && error.message) return error.message;
    return friendly(error);
  }

  function beginRun(total) {
    const run = { total, index: 0, shown: false };
    run.timer = setTimeout(() => {
      run.shown = true;
      markShown(state.pending.find((item) => item.status === "reading"));
      renderBusy();
    }, SHOW_AFTER_MS);
    state.run = run;
    renderBusy();
    return run;
  }

  function endRun(run) {
    clearTimeout(run.timer);
    state.run = null;
  }

  function markShown(item) {
    if (item && state.run?.shown && !item.shownAt) item.shownAt = Date.now();
  }

  async function holdReading(item) {
    if (item.shownAt) await sleep(Math.max(0, HOLD_MS - (Date.now() - item.shownAt)));
  }

  function startJob(job, run, index) {
    run.index = index;
    job.item.status = "reading";
    job.item.error = "";
    job.item.shownAt = 0;
    markShown(job.item);
    renderBusy();
  }

  async function attempt(job) {
    const onWait = (seconds) => {
      job.item.wait = `Another document is being read. Trying again in ${seconds} s.`;
      renderRail();
    };
    const view = await withRetry(() => job.call(), { onWait });
    job.item.wait = "";
    return view;
  }

  function finishJob(job, view) {
    state.pending = state.pending.filter((item) => item !== job.item);
    adopt(view);
    renderAll();
  }

  function failJob(jobs, index, error) {
    const item = jobs[index].item;
    item.status = "failed";
    item.wait = "";
    item.error = failureText(item, error);
    const rest = jobs.slice(index);
    jobs.slice(index + 1).forEach((job) => (job.item.status = "skipped"));
    item.retry = () => {
      rest.forEach((job) => (job.item.status = "waiting"));
      return runJobs(rest);
    };
  }

  async function runJobs(jobs) {
    const queued = jobs.filter((job) => !state.pending.includes(job.item));
    state.pending.push(...queued.map((job) => job.item));
    jobs.forEach((job) => (job.item.status = "waiting"));
    const run = beginRun(jobs.length);
    let failed = -1;
    let failure = null;
    try {
      for (const [index, job] of jobs.entries()) {
        startJob(job, run, index);
        failed = index;
        const view = await attempt(job);
        await holdReading(job.item);
        finishJob(job, view);
        failed = -1;
      }
    } catch (error) {
      failure = error;
    }
    endRun(run);
    if (failure) return settleFailure(jobs, failed, failure);
    renderAll();
    await loadAsOf();
    return true;
  }

  async function settleFailure(jobs, index, error) {
    if (!isAbort(error) && error.status === 404 && state.id && (await caseIsGone())) {
      await handleLost("The server restarted and your earlier file is gone. The sample file is shown instead.");
      return false;
    }
    failJob(jobs, index, error);
    renderAll();
    return false;
  }

  async function loadSample(byClick, notice = "") {
    if (isBusy()) return;
    state.starting = true;
    showError(errorBox, notice);
    renderControls();
    let sample;
    try {
      sample = await api("/api/case/sample");
    } catch (error) {
      state.starting = false;
      renderControls();
      showError(errorBox, friendly(error), () => loadSample(byClick));
      return;
    }
    state.starting = false;
    state.subject = sample.subject;
    state.sample = true;
    setAsOf(SAMPLE_AS_OF, false);
    const jobs = sample.documents.map((doc) => textJob(newItem(doc.label, doc.kind), doc.text));
    const ok = await runJobs(jobs);
    if (ok && byClick) reveal(title);
    if (!state.id) state.sample = false;
  }

  async function restoreCase(saved) {
    state.starting = true;
    renderControls();
    state.sample = Boolean(saved.sample);
    if (state.sample) setAsOf(SAMPLE_AS_OF, false);
    try {
      const view = await api(`/api/case/${encodeURIComponent(saved.id)}?as_of=${state.asOf}`);
      state.starting = false;
      state.id = view.case_id;
      state.view = view;
      state.history = view.history || [];
      state.stepIndex = null;
      state.subject = view.subject;
      renderAll();
      return true;
    } catch (error) {
      state.starting = false;
      if (error.status !== 404) showError(errorBox, friendly(error), () => restoreCase(saved));
      else writeSaved(null);
      renderControls();
      return error.status !== 404;
    }
  }

  async function boot() {
    const saved = readSaved();
    if (!saved || (await restoreCase(saved))) return;
    await loadSample(false, "The server restarted and your earlier file is gone. The sample file is shown instead.");
  }

  async function deleteCase() {
    if (!state.id || isBusy()) return;
    state.starting = true;
    state.confirmDelete = false;
    renderControls();
    try {
      await withRetry(() => api(`/api/case/${encodeURIComponent(state.id)}`, { method: "DELETE" }));
    } catch (error) {
      if (error.status !== 404) {
        state.starting = false;
        renderAll();
        showError(errorBox, friendly(error), deleteCase);
        return;
      }
    }
    state.starting = false;
    showError(errorBox, "");
    resetCase();
    closeDrawer(false);
    renderAll();
    announce("The file was deleted.");
    adder.focusStart();
  }

  function knownAtParam() {
    const step = state.stepIndex == null ? null : state.history[state.stepIndex];
    return step?.known_at ? `&known_at=${encodeURIComponent(step.known_at)}` : "";
  }

  function caseUrl() {
    return `/api/case/${encodeURIComponent(state.id)}?as_of=${encodeURIComponent(state.asOf)}${knownAtParam()}`;
  }

  async function goToStep(index) {
    if (isBusy() || !state.id) return;
    const previous = state.stepIndex;
    state.stepIndex = index === state.history.length - 1 ? null : index;
    state.asOfController?.abort();
    state.starting = true;
    showError(errorBox, "");
    renderControls();
    try {
      const view = await api(caseUrl());
      state.starting = false;
      state.view = view;
      renderAll();
    } catch (error) {
      state.starting = false;
      state.stepIndex = previous;
      renderControls();
      showError(errorBox, friendly(error), () => goToStep(index));
    }
  }

  async function loadAsOf() {
    if (!state.id || !state.view || isBusy() || !validDate(state.asOf)) return;
    state.asOfController?.abort();
    const controller = new AbortController();
    state.asOfController = controller;
    state.asOfError = "";
    state.asOfLoading = true;
    renderAnswer();
    try {
      const view = await api(caseUrl(), { signal: controller.signal });
      const before = publicKey();
      state.view = { ...state.view, as_of: view.as_of, public_roles: view.public_roles || state.view.public_roles };
      state.asOfLoading = false;
      renderAnswer();
      renderNote();
      if (publicKey() !== before) {
        renderEntries();
        renderChart();
      }
    } catch (error) {
      if (isAbort(error)) return;
      state.asOfLoading = false;
      if (error.status === 404) {
        await handleLost("The server restarted and your earlier file is gone. The sample file is shown instead.");
        return;
      }
      state.asOfError = friendly(error);
      renderAnswer();
    }
  }

  function scheduleAsOf() {
    clearTimeout(state.asOfTimer);
    state.asOfTimer = setTimeout(loadAsOf, AS_OF_DEBOUNCE_MS);
  }

  function syncAsOfInput() {
    asOfInput.value = state.asOf;
  }

  function setAsOf(iso, fetchNow) {
    state.asOf = iso;
    syncAsOfInput();
    timeline.setAsOf(iso);
    if (fetchNow) scheduleAsOf();
  }

  function handleCursor(iso, final) {
    state.asOf = iso;
    syncAsOfInput();
    if (final) scheduleAsOf();
  }

  function onAsOfInput() {
    if (!validDate(asOfInput.value)) {
      syncAsOfInput();
      return;
    }
    setAsOf(asOfInput.value, true);
  }

  function setMode(mode) {
    state.mode = mode;
    renderChart();
  }

  function selectEntry(entry) {
    const node = document.activeElement;
    state.opener = { node, id: entry.entry_id, inChart: Boolean(node.closest?.(".tl")) };
    state.selectedId = entry.entry_id;
    timeline.select(entry.entry_id);
    paintRows();
    renderDrawer();
    drawerTitle.focus({ preventScroll: true });
  }

  function closeDrawer(restore = true) {
    const opener = state.opener;
    state.selectedId = null;
    state.opener = null;
    timeline.select(null);
    paintRows();
    renderDrawer();
    if (restore && opener) restoreFocus(opener);
  }

  function restoreFocus(opener) {
    if (opener.node?.isConnected && opener.node !== document.body) opener.node.focus();
    else if (opener.inChart) timeline.focusBar(opener.id);
    else entriesSection.querySelector(`tr[data-id="${CSS.escape(opener.id)}"] .link-button`)?.focus();
  }

  function paintRows() {
    entriesSection.querySelectorAll("tbody tr").forEach((row) => row.classList.toggle("is-selected", row.dataset.id === state.selectedId));
  }

  function openConflict(index) {
    const conflict = (state.view?.conflicts || [])[index];
    if (!conflict) return;
    state.openConflicts.add(conflict.conflict_id);
    renderConflicts();
    const item = document.getElementById(`conflict-${conflict.conflict_id}`);
    item?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    item?.querySelector("button")?.focus({ preventScroll: true });
  }

  async function copyNote() {
    if (!state.view) return;
    const done = await copyText(fileNote(state.view));
    const text = done ? "Copied" : "Copy failed";
    copyButton.textContent = text;
    announce(text);
    setTimeout(() => (copyButton.textContent = "Copy file note"), COPIED_MS);
  }

  function focusAdder() {
    adder.root.dataset.open = "true";
    adder.focusStart();
  }

  function renderAll() {
    renderControls();
    renderHead();
    renderRail();
    renderSummary();
    renderHistory();
    renderScope();
    renderChart();
    renderAnswer();
    renderAsk();
    renderConflicts();
    renderEntries();
    renderNote();
    renderDrawer();
  }

  function renderBusy() {
    renderControls();
    renderRail();
    renderSummary();
    renderHistory();
    renderAnswer();
  }

  function renderControls() {
    const has = Boolean(state.id);
    const busy = isBusy();
    actions.hidden = !has;
    copyButton.disabled = !state.view || busy;
    addButton.disabled = busy;
    emptyBox.hidden = has || Boolean(state.pending.length) || state.starting;
    toolbar.hidden = !emptyBox.hidden;
    timeline.el.hidden = !emptyBox.hidden;
    emptyBox.querySelector("button").disabled = busy;
    adder.syncCase({ has, subjectKnown: has || Boolean(state.pending.length), busy, docs: state.view ? state.view.documents.length : 0 });
    renderDeleteSlot(busy);
    container.setAttribute("aria-busy", String(busy));
  }

  function renderDeleteSlot(busy) {
    clear(deleteSlot);
    if (!state.confirmDelete) {
      deleteSlot.append(h("button", { class: "btn btn--quiet", type: "button", text: "Delete this file", disabled: busy, onclick: askDelete }));
      return;
    }
    const keep = h("button", { class: "btn btn--sm", type: "button", text: "Keep it", onclick: () => cancelDelete(true) });
    deleteSlot.append(h("span", { class: "case-confirm", text: "Delete this file and its documents from the server?" }), h("button", { class: "btn btn--sm", type: "button", text: "Delete", onclick: deleteCase }), keep);
  }

  function askDelete() {
    state.confirmDelete = true;
    renderDeleteSlot(isBusy());
    deleteSlot.querySelector(".btn--sm:last-child")?.focus();
  }

  function cancelDelete(refocus) {
    state.confirmDelete = false;
    renderDeleteSlot(isBusy());
    if (refocus) deleteSlot.querySelector("button")?.focus();
  }

  function renderHead() {
    const name = state.view ? state.view.subject : state.subject;
    title.textContent = name || "Case file";
    subtitle.textContent = state.sample ? "Synthetic sample" : state.id ? "Your file" : "";
    subtitle.hidden = !subtitle.textContent;
  }

  function docMeta(doc) {
    if (!doc.dated) return NO_ROLES;
    const counts = `${plural(doc.dated, "dated role", "dated roles")}, ${plural(doc.quotes_verified, "quote", "quotes")} found word for word`;
    return doc.truncated ? `${counts}. First ${fmt.int(LIMITS.text)} characters read.` : counts;
  }

  function doneRow(doc) {
    return h("li", { class: "doc" }, h("p", { class: "doc-name", text: doc.label }), h("p", { class: "doc-meta muted", text: docMeta(doc) }));
  }

  function pendingMeta(item) {
    const shown = state.run?.shown || item.status === "failed" || item.status === "skipped";
    if (!shown) return null;
    if (item.status === "reading") return h("p", { class: "doc-meta", text: item.wait || "Reading" });
    if (item.status === "waiting") return h("p", { class: "doc-meta muted", text: "Waiting" });
    if (item.status === "skipped") return h("p", { class: "doc-meta muted", text: "Not read" });
    return null;
  }

  function pendingRow(item) {
    const box = h("div", { class: "notice doc-error", hidden: true });
    if (item.status === "failed") showError(box, item.error, item.retry);
    const reading = item.status === "reading" && state.run?.shown;
    return h("li", { class: "doc", "data-status": item.status }, h("p", { class: "doc-name", text: item.label }), pendingMeta(item), reading ? h("div", { class: "sweep" }) : null, box);
  }

  function renderRail() {
    const docs = state.view ? state.view.documents || [] : [];
    const rows = [...docs.map(doneRow), ...state.pending.map(pendingRow)];
    clear(docList).append(...rows);
    railHeading.textContent = docs.length ? `Documents (${docs.length} of ${LIMITS.docs})` : "Documents";
    docScroll.hidden = !rows.length;
    renderProviders();
  }

  function renderProviders() {
    const usable = state.providers.filter((provider) => provider.configured);
    clear(providerList);
    providerList.hidden = !state.id || !usable.length;
    usable.forEach((provider) => {
      const added = provider.name === "wikipedia" && state.view?.coverage?.wikipedia === "added";
      providerList.append(h("button", { class: "btn btn--sm", type: "button", disabled: isBusy() || added, text: added ? `${provider.label} added` : `Add from ${provider.label}`, onclick: () => addFromProvider(provider) }));
    });
  }

  async function addFromProvider(provider) {
    if (isBusy() || !state.id) return;
    await runJobs([providerJob(provider)]);
  }

  function summaryText() {
    const run = state.run;
    if (run?.shown) return run.total > 1 ? `Reading ${run.index + 1} of ${run.total} documents.` : "Reading the document.";
    const view = state.view;
    if (!view) return "";
    const docs = view.documents || [];
    const dated = entries().filter(isDated).length;
    const found = view.conflicts || [];
    const base = `${plural(dated, "dated entry", "dated entries")} from ${plural(docs.length, "document", "documents")}.`;
    if (found.length) return `${base} ${plural(found.length, "possible date conflict", "possible date conflicts")} for analyst review.`;
    return docs.length > 1 ? `${base} No date conflicts found between these documents.` : base;
  }

  function changeText(item) {
    if (typeof item === "string") return item;
    if (!item?.object) return "";
    const word = relationWord(item);
    const what = item.organisation && item.organisation !== item.object ? `${item.object}, ${item.organisation}` : word ? `${word}: ${item.object}` : item.object;
    return `${what}, ${isDated(item) ? entryPeriod(item) : "no date given"}`;
  }

  async function loadChanges() {
    const key = `${state.id}:${state.history.length}`;
    if (!state.id || state.changes.key === key) return;
    state.changes = { key, byDoc: {} };
    try {
      const data = await api(`/api/case/${encodeURIComponent(state.id)}/changes`);
      if (state.changes.key !== key) return;
      state.changes = { key, byDoc: Object.fromEntries((data.history || []).map((step) => [step.doc_id, step.changes])) };
      renderHistory();
    } catch {
      return;
    }
  }

  function changeItems(changes, key) {
    const text = changeText;
    return (Array.isArray(changes?.[key]) ? changes[key] : []).map(text).filter(Boolean);
  }

  function changesBlock(step) {
    const doc = (state.view?.documents || []).find((item) => item.doc_id === step.doc_id);
    const changes = step.changes || doc?.changes || state.changes.byDoc[step.doc_id];
    const groups = CHANGE_GROUPS.map(([key, label]) => [label, changeItems(changes, key)]).filter(([, items]) => items.length);
    if (!groups.length) return null;
    return h(
      "div",
      { class: "changes" },
      h("h4", { text: `What ${step.label} changed` }),
      h("dl", { class: "change-list" }, groups.map(([label, items]) => h("div", null, h("dt", { text: label }), h("dd", null, h("ul", { class: "rule-list" }, items.map((item) => h("li", { text: item })))))))
    );
  }

  function stepButton(step, index, active) {
    return h(
      "li",
      null,
      h(
        "button",
        { class: "step-btn", type: "button", "aria-pressed": String(active), disabled: isBusy(), onclick: () => goToStep(index) },
        h("span", { class: "step-no num", text: String(index + 1) }),
        h("span", { class: "step-label", text: step.label }),
        step.known_at ? h("span", { class: "muted num", text: fmt.date(String(step.known_at).slice(0, 10)) }) : null
      )
    );
  }

  function renderHistory() {
    clear(historySection);
    const steps = state.history;
    historySection.hidden = steps.length < 2 || !state.view;
    if (historySection.hidden) return;
    loadChanges();
    const active = state.stepIndex == null ? steps.length - 1 : state.stepIndex;
    const earlier = state.stepIndex != null;
    historySection.append(
      h("h3", { id: "history-title", text: "What the file knew, one document at a time" }),
      h("p", { class: "muted", text: earlier ? `Showing the file as it stood after ${steps[active].label}. Later documents are not included.` : "Pick a document to see the file as it stood right after it was added." }),
      h("ol", { class: "step-list" }, steps.map((step, index) => stepButton(step, index, index === active))),
      changesBlock(steps[active])
    );
  }

  function renderSummary() {
    summary.textContent = summaryText();
    summary.hidden = !summary.textContent;
    if (!state.run && state.view && state.spoken !== summary.textContent) announce(summary.textContent);
    state.spoken = summary.textContent;
  }

  function renderScope() {
    clear(scope);
    const coverage = state.view?.coverage;
    scope.hidden = !coverage;
    if (!coverage) return;
    scope.append(h("details", null, h("summary", { text: "What was read and what was not searched" }), h("p", { class: "scope-text", text: coverage.limits }), h("ul", { class: "scope-lines" }, (coverage.lines || []).map((line) => h("li", { text: line })))));
  }

  function renderChart() {
    const list = entries();
    const fresh = new Set(list.map((entry) => entry.entry_id).filter((id) => !state.seen.has(id)));
    list.forEach((entry) => state.seen.add(entry.entry_id));
    timeline.render({ entries: list, conflicts: state.view?.conflicts || [], docs: state.view?.documents || [], mode: state.mode, asOf: state.asOf, selectedId: state.selectedId, publicIds: publicIds(), fresh });
  }

  function entryButton(entry, { showDocument = true } = {}) {
    const isPublic = publicIds().has(entry.entry_id);
    return h(
      "button",
      { class: "entry-row", type: "button", onclick: () => selectEntry(entry) },
      h("span", { class: "entry-role" }, h("span", { class: "entry-name", text: roleName(entry) }), entry.organisation ? h("span", { class: "muted", text: entry.organisation }) : null, isPublic ? publicTag() : null),
      h("span", { class: "entry-dates num", text: entryPeriod(entry) }),
      showDocument ? h("span", { class: "entry-doc muted", text: entry.doc_label }) : null
    );
  }

  function answerGroup(group) {
    return h("section", { class: "answer-group" }, h("h4", { text: group.title }), group.help ? h("p", { class: "muted answer-help", text: group.help }) : null, h("ul", { class: "rule-list" }, group.entries.map((entry) => h("li", null, entryButton(entry)))));
  }

  function renderAnswer() {
    clear(answer);
    answer.hidden = !state.view || Boolean(state.run);
    answer.setAttribute("aria-busy", String(state.asOfLoading));
    if (!state.view) return;
    const block = state.view.as_of;
    if (state.asOfError) {
      const box = h("div", { class: "notice" });
      showError(box, state.asOfError, loadAsOf);
      answer.append(box);
      return;
    }
    if (!block) {
      answer.append(h("p", { class: "muted", text: state.asOfLoading ? "Checking the date." : "Pick a date to see which roles the documents say were held that day." }));
      return;
    }
    const byId = new Map(entries().map((entry) => [entry.entry_id, entry]));
    answer.append(h("p", { class: "answer-line", text: block.headline }), ...asOfGroups(block, byId).map(answerGroup));
  }

  function conflictSide(entry) {
    return h("div", { class: "conflict-side" }, h("p", { class: "conflict-doc", text: entry.doc_label }), h("p", { class: "muted num", text: entryPeriod(entry) }), quoteBlock(entry), quoteStatus(entry));
  }

  function conflictItem(conflict, index) {
    const open = state.openConflicts.has(conflict.conflict_id);
    const panelId = `conflict-pair-${conflict.conflict_id}`;
    const toggle = h("button", { class: "btn btn--sm", type: "button", "aria-expanded": String(open), "aria-controls": panelId, text: open ? "Hide the two quotes" : "Show the two quotes", onclick: () => toggleConflict(conflict.conflict_id) });
    return h(
      "li",
      { class: "conflict", id: `conflict-${conflict.conflict_id}` },
      h("span", { class: "conflict-no num", "aria-hidden": "true", text: String(index + 1) }),
      h("div", { class: "conflict-body" }, h("p", { class: "conflict-text" }, h("span", { class: "sr-only", text: `Conflict ${index + 1}. ` }), `${conflict.object}: ${conflict.plain}`), toggle, h("div", { class: "conflict-pair", id: panelId, hidden: !open }, conflictSide(conflict.a), conflictSide(conflict.b)))
    );
  }

  function toggleConflict(id) {
    if (state.openConflicts.has(id)) state.openConflicts.delete(id);
    else state.openConflicts.add(id);
    renderConflicts();
    document.getElementById(`conflict-${id}`)?.querySelector("button")?.focus({ preventScroll: true });
  }

  function renderConflicts() {
    clear(conflicts);
    const found = state.view ? state.view.conflicts || [] : [];
    const docs = state.view ? (state.view.documents || []).length : 0;
    conflicts.hidden = !found.length && docs < 2;
    if (conflicts.hidden) return;
    conflicts.append(h("h3", { id: "conflicts-title", text: "Possible date conflicts, for analyst review" }), found.length ? h("ol", { class: "conflict-list rule-list" }, found.map(conflictItem)) : h("p", { class: "muted", text: "No date conflicts found between these documents." }));
  }

  function quoteCell(entry) {
    if (!entry.quote) return h("span", { class: "muted", text: "No quoted sentence." });
    return h("div", { class: "quote-cell" }, h("p", { class: "quote-clamp", text: entry.quote }), quoteStatus(entry));
  }

  function roleCell(entry) {
    const word = relationWord(entry);
    return h("button", { class: "link-button", type: "button", onclick: () => selectEntry(entry) }, h("span", { text: entry.object }), word ? h("span", { class: "muted", text: word }) : null, publicIds().has(entry.entry_id) ? publicTag() : null);
  }

  function datesCell(entry) {
    return h("span", { class: "dates-cell" }, entryPeriod(entry), endNote(entry) ? h("span", { class: "muted entry-note", text: endNote(entry) }) : null);
  }

  function renderEntries() {
    clear(entriesSection);
    const dated = entries().filter(isDated);
    entriesSection.hidden = !dated.length;
    if (!dated.length) return;
    const shown = state.tableAll ? dated : dated.slice(0, FIRST_ROWS);
    const grid = table({ heads: ["Role", "Organisation", "Dates", "Document", "Quote"], rows: shown.map((entry) => [roleCell(entry), entry.organisation || "", datesCell(entry), entry.doc_label, quoteCell(entry)]), className: "entries-table" });
    [...grid.tBodies[0].rows].forEach((row, index) => {
      row.dataset.id = shown[index].entry_id;
      row.addEventListener("click", (event) => !event.target.closest("button") && selectEntry(shown[index]));
    });
    const more = dated.length > FIRST_ROWS ? h("button", { class: "btn btn--sm", type: "button", text: state.tableAll ? "Show fewer" : `Show all ${dated.length}`, onclick: toggleTable }) : null;
    entriesSection.append(...[h("h3", { id: "entries-title", text: "Dated entries" }), grid, more].filter(Boolean));
    paintRows();
  }

  function toggleTable() {
    state.tableAll = !state.tableAll;
    renderEntries();
    entriesSection.querySelector(".btn")?.focus({ preventScroll: true });
  }

  function renderNote() {
    clear(noteSection);
    noteSection.hidden = !state.view;
    if (!state.view) return;
    const text = fileNote(state.view);
    const note = h("pre", { class: state.noteOpen ? "note is-open" : "note", id: "case-note", tabindex: state.noteOpen ? "0" : null, text });
    const toggle = h("button", { class: "btn btn--sm", type: "button", "aria-expanded": String(state.noteOpen), "aria-controls": "case-note", text: state.noteOpen ? "Hide full note" : "Show full note", onclick: toggleNote });
    const copy = h("button", { class: "btn btn--sm", type: "button", text: "Copy", onclick: async (event) => flashCopy(event.currentTarget, text) });
    noteSection.append(h("h3", { id: "note-title", text: "File note" }), note, h("div", { class: "note-actions" }, toggle, copy));
  }

  async function flashCopy(button, text) {
    const done = await copyText(text);
    button.textContent = done ? "Copied" : "Copy failed";
    announce(button.textContent);
    setTimeout(() => (button.textContent = "Copy"), COPIED_MS);
  }

  function toggleNote() {
    state.noteOpen = !state.noteOpen;
    renderNote();
    noteSection.querySelector(".btn")?.focus({ preventScroll: true });
  }

  function conflictNumbers(entry) {
    return (state.view?.conflicts || []).map((conflict, index) => ({ conflict, number: index + 1 })).filter(({ conflict }) => conflict.a.entry_id === entry.entry_id || conflict.b.entry_id === entry.entry_id);
  }

  function renderDrawer() {
    const entry = entries().find((item) => item.entry_id === state.selectedId);
    drawer.classList.toggle("is-open", Boolean(entry));
    drawer.inert = !entry;
    clear(drawerBody);
    if (!entry) return;
    const isPublic = publicIds().has(entry.entry_id);
    drawerTitle.textContent = entry.object;
    const verdict = entry.quote_verified ? `This sentence appears word for word in ${entry.doc_label}.` : `This sentence was not found in ${entry.doc_label}. Check the document before relying on this entry.`;
    const children = [
      entry.organisation ? h("p", { class: "drawer-org", text: entry.organisation }) : null,
      h("p", { class: "drawer-dates" }, entryPeriod(entry), endNote(entry) ? h("span", { class: "muted", text: `, ${endNote(entry)}` }) : null),
      relationWord(entry) ? h("p", { class: "muted", text: relationWord(entry) }) : null,
      isPublic ? h("p", null, publicTag(), h("span", { class: "muted drawer-tip", text: ` ${PUBLIC_TIP}` })) : null,
      h("h4", { text: "Sentence in the document" }),
      quoteBlock(entry),
      entry.quote ? h("p", { class: "drawer-state" }, h("strong", { text: quoteFound(entry) }), h("span", { class: "muted", text: `. ${verdict}` })) : null,
      h("h4", { text: "Document" }),
      h("p", { text: docLine(entry) }),
      ...conflictNumbers(entry).map(({ conflict, number }) => h("p", { class: "drawer-conflict" }, h("span", { class: "conflict-no", "aria-hidden": "true", text: String(number) }), h("span", { text: `Possible date conflict for analyst review. ${conflict.plain}.` }))),
    ];
    drawerBody.append(...children.filter(Boolean));
  }

  function buildAdder() {
    const local = { source: "file", file: null };
    const nameInput = h("input", { class: "field", type: "text", id: "case-name", name: "subject", maxlength: String(LIMITS.name), autocomplete: "off", "data-first-focus": "", oninput: () => showError(formError, "") });
    const nameField = h("div", { class: "adder-field" }, h("label", { for: "case-name", text: "Customer name" }), nameInput);
    const fileInput = h("input", { type: "file", id: "case-file", class: "sr-only", tabindex: "-1", accept: ".txt,.pdf,text/plain,application/pdf", onchange: () => pickFile(fileInput.files[0]) });
    const fileName = h("p", { class: "muted drop-name", text: "No file chosen" });
    const chooseButton = h("button", { class: "btn btn--sm", type: "button", text: "Choose file", onclick: () => fileInput.click() });
    const drop = h(
      "div",
      { class: "drop", ondragenter: dragOn, ondragover: dragOn, ondragleave: () => drop.classList.remove("is-over"), ondrop: onDrop, onpaste: onPasteInDrop },
      h("p", { text: "Drop a .txt or .pdf here" }),
      chooseButton,
      fileName,
      fileInput
    );
    const pasteArea = h("textarea", { class: "field", id: "case-paste", rows: "5", maxlength: String(LIMITS.text), "aria-label": "Paste the document text", "aria-describedby": "case-count", placeholder: "Paste the document text", oninput: onPasteInput });
    const counter = h("p", { class: "muted adder-count num", id: "case-count" });
    const pastePanel = h("div", { class: "adder-panel", hidden: true }, pasteArea, counter);
    const urlInput = h("input", { class: "field", type: "url", id: "case-url", "aria-label": "Web page address", placeholder: "https://", autocomplete: "off", oninput: () => showError(formError, "") });
    const urlPanel = h("div", { class: "adder-panel", hidden: true }, urlInput);
    const filePanel = h("div", { class: "adder-panel" }, drop);
    const panels = { file: filePanel, paste: pastePanel, url: urlPanel };
    const sourceControl = h("div", { class: "seg", role: "radiogroup", "aria-label": "Where the document comes from" }, SOURCES.map(([value, label], index) => h("label", null, h("input", { type: "radio", name: "doc-source", value, checked: index === 0, onchange: () => setSource(value) }), label)));
    const kindSelect = h("select", { class: "field", id: "case-kind", "aria-label": "Document kind" }, KINDS.map(([value, label]) => h("option", { value, text: label })));
    const labelInput = h("input", { class: "field", type: "text", id: "case-label", "aria-label": "Document name, optional", placeholder: "Document name (optional)", maxlength: "80", autocomplete: "off" });
    const submit = h("button", { class: "btn", type: "submit", text: "Add document" });
    const formError = h("div", { class: "notice", hidden: true });
    const form = h(
      "form",
      { class: "adder-form", novalidate: true, onsubmit: onSubmit },
      nameField,
      sourceControl,
      filePanel,
      pastePanel,
      urlPanel,
      kindSelect,
      labelInput,
      formError,
      submit,
      h("p", { class: "muted adder-note", text: `Up to ${LIMITS.docs} documents, ${fmt.int(LIMITS.text)} characters each, files up to ${LIMITS.fileBytes / (1024 * 1024)} MB.` }),
      h("p", { class: "muted adder-note", text: "Demo: do not upload real customer documents. Files stay in server memory and are deleted on restart." })
    );
    const rootNode = h("div", { class: "adder" }, h("h3", { class: "rail-heading", text: "Add a document" }), form);
    let has = false;
    let subjectKnown = false;
    let hadCase = false;
    let docs = 0;
    updateCount();

    function dragOn(event) {
      event.preventDefault();
      drop.classList.add("is-over");
    }

    function onDrop(event) {
      event.preventDefault();
      drop.classList.remove("is-over");
      pickFile(event.dataTransfer.files[0]);
    }

    function onPasteInDrop(event) {
      const file = event.clipboardData.files[0];
      const text = event.clipboardData.getData("text");
      if (file) pickFile(file);
      else if (text) {
        event.preventDefault();
        setSource("paste");
        pasteArea.value = text.slice(0, LIMITS.text);
        updateCount();
        pasteArea.focus();
      }
    }

    function pickFile(file) {
      showError(formError, "");
      if (!file) return;
      if (!/\.(txt|pdf)$/i.test(file.name)) {
        showError(formError, "Only .txt and .pdf files can be read.");
        return;
      }
      if (file.size > LIMITS.fileBytes) {
        showError(formError, `That file is over ${LIMITS.fileBytes / (1024 * 1024)} MB. Use a smaller one.`);
        return;
      }
      local.file = file;
      fileName.textContent = file.name;
    }

    function onPasteInput() {
      updateCount();
      showError(formError, "");
    }

    function updateCount() {
      counter.textContent = `${fmt.int(pasteArea.value.length)} of ${fmt.int(LIMITS.text)} characters`;
    }

    function setSource(value) {
      local.source = value;
      Object.entries(panels).forEach(([name, panel]) => (panel.hidden = name !== value));
      sourceControl.querySelector(`input[value="${value}"]`).checked = true;
      showError(formError, "");
    }

    function clearInputs() {
      pasteArea.value = "";
      urlInput.value = "";
      labelInput.value = "";
      fileInput.value = "";
      local.file = null;
      fileName.textContent = "No file chosen";
      updateCount();
    }

    function fail(message, control) {
      showError(formError, message);
      control.focus();
    }

    function pickJob() {
      const kind = kindSelect.value;
      const label = labelInput.value.trim();
      if (local.source === "paste") {
        const text = pasteArea.value.trim();
        if (!text) return fail("Paste the text first.", pasteArea);
        return { make: () => textJob(newItem(label || "Pasted text", kind), text) };
      }
      if (local.source === "file") {
        if (!local.file) return fail("Choose a .txt or .pdf file first.", chooseButton);
        const file = local.file;
        return { make: () => fileJob(newItem(label || file.name, kind, /\.pdf$/i.test(file.name)), file) };
      }
      const url = urlInput.value.trim();
      if (!url) return fail("Type the web page address first.", urlInput);
      return { make: () => urlJob(newItem(label || hostOf(url), kind), url) };
    }

    function hostOf(url) {
      try {
        return new URL(url).hostname;
      } catch {
        return "Web page";
      }
    }

    async function onSubmit(event) {
      event.preventDefault();
      if (isBusy()) return;
      if (!subjectKnown) {
        const name = nameInput.value.trim();
        if (!name) return fail("Type the customer’s name first.", nameInput);
        state.subject = name;
      }
      if (docs >= LIMITS.docs) return fail(`A file holds at most ${LIMITS.docs} documents.`, submit);
      const picked = pickJob();
      if (!picked) return;
      showError(formError, "");
      const ok = await runJobs([picked.make()]);
      if (ok) {
        clearInputs();
        delete rootNode.dataset.open;
        reveal(title);
      }
    }

    return {
      root: rootNode,
      focusStart() {
        const target = has ? chooseButton : nameInput;
        rootNode.scrollIntoView({ block: "nearest" });
        target.focus();
      },
      syncCase(next) {
        has = next.has;
        docs = next.docs;
        subjectKnown = next.subjectKnown;
        nameField.hidden = subjectKnown || next.busy;
        if (!has) rootNode.dataset.open = "true";
        else if (!hadCase) delete rootNode.dataset.open;
        hadCase = has;
        setBusy(form, next.busy);
        submit.setAttribute("aria-busy", String(next.busy));
      },
    };
  }

  async function loadProviders() {
    try {
      state.providers = await api("/api/providers");
    } catch {
      state.providers = [];
    }
    renderProviders();
  }

  loadProviders();
}
