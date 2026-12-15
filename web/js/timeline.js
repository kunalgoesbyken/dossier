import { h, svg, fmt, todayLocal } from "./dom.js";

const DAY = 864e5;
const ROW = 28;
const BAR = 18;
const AXIS = 32;
const LANE_GAP = 14;
const PAD_RIGHT = 60;
const MIN_WIDTH = 640;
const NARROW = 720;
const GUTTER_WIDE = 184;
const GUTTER_NARROW = 124;
const MIN_BAR = 6;
const FADE_STEPS = 4;
const FADE_STEP = 8;
const STUB = 28;
const DASH = 40;
const LABEL_SIZE = 13;
const LABEL_LINE = 15;
const LABEL_PAD = 14;
const FLAG_ROOM = 16;
const HANDLE_H = 22;
const BADGE = 18;
const TICK_MIN_PX = 72;
const TICK_STEPS = [1, 2, 5, 10, 20, 50];
const DEFAULT_YEARS = 10;
const PACK_GAP = 10;
const OTHER_KEY = "other dated facts";
const OTHER_LABEL = "Education and other dated facts";

export const HELD_RELATIONS = new Set(["position held", "employer", "head of", "chief executive officer", "office holder", "member of political party", "member of organization"]);

const RELATION_WORDS = {
  "educated at": "Education",
  "award or title received": "Award",
  residence: "Residence",
  citizenship: "Citizenship",
  occupation: "Occupation",
  "member of political party": "Party",
  "member of organization": "Member of",
  "head of": "Head of",
  "office holder": "Office",
  "chief executive officer": "Chief executive",
  employer: "Employer",
};

export const relationWord = (entry) => (entry.relation === "position held" ? "" : RELATION_WORDS[entry.relation] || entry.relation);

export const isDated = (entry) => Boolean(entry.start || entry.end);

export function dayOf(text, edge) {
  if (!text) return null;
  const parts = String(text).split("-").map(Number);
  if (parts.some(Number.isNaN)) return null;
  const [year, month, day] = parts;
  if (edge === "end") {
    if (parts.length === 1) return Date.UTC(year, 11, 31) / DAY;
    if (parts.length === 2) return Date.UTC(year, month, 0) / DAY;
    return Date.UTC(year, month - 1, day) / DAY;
  }
  return Date.UTC(year, (month || 1) - 1, day || 1) / DAY;
}

export const isoOf = (day) => new Date(Math.round(day) * DAY).toISOString().slice(0, 10);

export function shiftMonths(iso, months) {
  const [year, month, day] = iso.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

export function entryPeriod(entry) {
  if (entry.start && entry.end_state === "present") return `${fmt.date(entry.start)} to present`;
  if (entry.start && entry.end) return `${fmt.date(entry.start)} to ${fmt.date(entry.end)}`;
  if (entry.start) return `from ${fmt.date(entry.start)}`;
  if (entry.end) return `until ${fmt.date(entry.end)}`;
  return "No date";
}

export const endNote = (entry) => (entry.start && entry.end_state === "unknown" && !entry.end ? "end not stated" : "");

export function isHeld(entry, asOf) {
  if (!HELD_RELATIONS.has(entry.relation) || !asOf) return false;
  const day = dayOf(asOf, "start");
  const start = dayOf(entry.start, "start");
  if (start == null || start > day) return false;
  if (entry.end_state === "present") return true;
  const end = dayOf(entry.end, "end");
  return end != null && end >= day;
}

const docNumber = (entry) => Number(String(entry.doc_id).slice(1)) || 0;

const lowerKey = (entry) => (HELD_RELATIONS.has(entry.relation) ? String(entry.organisation || entry.object).toLowerCase() : OTHER_KEY);

function unionFind(keys) {
  const parent = new Map(keys.map((key) => [key, key]));
  const find = (key) => {
    while (parent.get(key) !== key) key = parent.get(key);
    return key;
  };
  const join = (a, b) => parent.set(find(a), find(b));
  return { find, join };
}

function mergeKeys(keys, links) {
  const sets = unionFind(keys);
  links.forEach(([a, b]) => sets.join(a, b));
  const named = keys.filter((key) => key !== OTHER_KEY && key.length > 3);
  named.forEach((a) => named.forEach((b) => a !== b && b.includes(a) && sets.join(a, b)));
  return sets.find;
}

function laneLabel(members) {
  const named = members.find((entry) => entry.organisation);
  if (named) return named.organisation;
  return members.map((entry) => entry.object).sort((a, b) => a.length - b.length)[0];
}

function startDay(entry) {
  const found = [dayOf(entry.start, "start"), dayOf(entry.end, "end")].filter((day) => day != null);
  return found.length ? Math.min(...found) : Infinity;
}

function packRows(items) {
  const rows = [];
  [...items]
    .sort((a, b) => a.left - b.left)
    .forEach((item) => {
      const row = rows.find((candidate) => candidate.last + PACK_GAP <= item.left);
      if (row) {
        row.items.push(item);
        row.last = Math.max(row.last, item.right);
      } else rows.push({ items: [item], last: item.right });
    });
  return rows.map((row) => row.items);
}

const spanDays = (entry, domainEnd) => {
  const start = dayOf(entry.start, "start");
  const end = dayOf(entry.end, "end");
  const from = start ?? end;
  const to = end ?? (entry.end_state === "present" ? domainEnd : from);
  return { from, to };
};

function lanesByOrganisation(dated, conflicts, plan) {
  const keys = [...new Set(dated.map(lowerKey))];
  const byId = new Map(dated.map((entry) => [entry.entry_id, entry]));
  const links = conflicts.map((c) => [byId.get(c.a.entry_id), byId.get(c.b.entry_id)]).filter(([a, b]) => a && b).map(([a, b]) => [lowerKey(a), lowerKey(b)]);
  const root = mergeKeys(keys, links);
  const groups = new Map();
  dated.forEach((entry) => {
    const key = root(lowerKey(entry));
    groups.set(key, [...(groups.get(key) || []), entry]);
  });
  const lanes = [...groups.entries()].map(([key, members]) => ({
    key,
    label: key === OTHER_KEY ? OTHER_LABEL : laneLabel(members),
    first: Math.min(...members.map(startDay)),
    members,
  }));
  lanes.sort((a, b) => (a.key === OTHER_KEY) - (b.key === OTHER_KEY) || a.first - b.first || a.label.localeCompare(b.label));
  return lanes.map((lane) => {
    const docs = [...new Set(lane.members.map(docNumber))].sort((a, b) => a - b);
    const rows = docs.flatMap((doc) => packRows(lane.members.filter((entry) => docNumber(entry) === doc).map(plan)));
    return { key: lane.key, label: lane.label, rows };
  });
}

function lanesByDocument(dated, docs, plan) {
  const known = docs.map((doc) => ({ number: Number(String(doc.doc_id).slice(1)), label: doc.label }));
  dated.forEach((entry) => {
    if (!known.some((doc) => doc.number === docNumber(entry))) known.push({ number: docNumber(entry), label: entry.doc_label });
  });
  return known
    .sort((a, b) => a.number - b.number)
    .map((doc) => ({ key: `doc-${doc.number}`, label: doc.label, members: dated.filter((entry) => docNumber(entry) === doc.number) }))
    .filter((lane) => lane.members.length)
    .map((lane) => ({ key: lane.key, label: lane.label, rows: packRows(lane.members.map(plan)) }));
}

function domainOf(dated, asOf) {
  const today = dayOf(todayLocal(), "start");
  const days = dated.flatMap((entry) => [dayOf(entry.start, "start"), dayOf(entry.end, "end")]).filter((day) => day != null);
  const marks = asOf ? [dayOf(asOf, "start")] : [];
  const yearOf = (day) => new Date(day * DAY).getUTCFullYear();
  const first = days.length ? Math.min(...days, ...marks) : today - DEFAULT_YEARS * 365;
  const last = Math.max(...days, ...marks, today);
  return { start: Date.UTC(yearOf(first), 0, 1) / DAY, end: Date.UTC(yearOf(last) + 1, 0, 1) / DAY };
}

function tickYears(domain, plotWidth) {
  const years = (domain.end - domain.start) / 365.25;
  const step = TICK_STEPS.find((candidate) => (candidate * plotWidth) / years >= TICK_MIN_PX) || TICK_STEPS.at(-1);
  const first = new Date(domain.start * DAY).getUTCFullYear();
  const last = new Date(domain.end * DAY).getUTCFullYear();
  const ticks = [];
  for (let year = Math.ceil(first / step) * step; year <= last; year += step) ticks.push(year);
  return ticks;
}

function makeMeasure() {
  const context = document.createElement("canvas").getContext("2d");
  const family = getComputedStyle(document.body).fontFamily;
  return (text, weight = 400, size = LABEL_SIZE) => {
    context.font = `${weight} ${size}px ${family}`;
    return context.measureText(text).width;
  };
}

function wrapText(text, maxWidth, measure) {
  const lines = [];
  let line = "";
  String(text)
    .split(/\s+/)
    .forEach((word) => {
      const next = line ? `${line} ${word}` : word;
      if (line && measure(next) > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
    });
  if (line) lines.push(line);
  return lines;
}

const flagPath = (x, y) => `M${x} ${y + 12}V${y}H${x + 9}L${x + 6.5} ${y + 3.5}L${x + 9} ${y + 7}H${x}`;

function fadeSteps(from, fadeWidth, y, rising) {
  return Array.from({ length: FADE_STEPS }, (_, i) => {
    const step = rising ? (i + 1) / (FADE_STEPS + 1) : 1 - (i + 1) / (FADE_STEPS + 1);
    return svg("rect", { class: "tl-fade", x: from + i * (fadeWidth / FADE_STEPS), y, width: fadeWidth / FADE_STEPS, height: BAR, style: { "--step": step } });
  });
}

const chevron = (x, y, direction) => svg("path", { class: "tl-chevron", d: `M${x - 6 * direction} ${y + 3}L${x} ${y + BAR / 2}L${x - 6 * direction} ${y + BAR - 3}` });

function dashedEnd(x, y) {
  const mid = y + BAR / 2;
  return [svg("line", { class: "tl-dash", x1: x, x2: x + DASH, y1: mid, y2: mid }), svg("line", { class: "tl-dash-cap", x1: x + DASH, x2: x + DASH, y1: y + 3, y2: y + BAR - 3 })];
}

function barGeometry(entry, x1, x2, domainEndX) {
  const start = dayOf(entry.start, "start");
  const end = dayOf(entry.end, "end");
  const fade = FADE_STEP * FADE_STEPS;
  if (start != null && end != null) {
    const right = Math.max(x2, x1 + MIN_BAR);
    return { kind: "closed", left: x1, right, solid: [x1, right] };
  }
  if (start != null && entry.end_state === "present") {
    const fadeWidth = Math.min(fade, (domainEndX - x1) / 2);
    return { kind: "open-right", left: x1, right: domainEndX, solid: [x1, domainEndX - fadeWidth], fadeWidth };
  }
  if (start != null) return { kind: "unknown", left: x1, right: x1 + STUB + DASH, solid: [x1, x1 + STUB] };
  return { kind: "open-left", left: x2 - STUB - fade, right: x2, solid: [x2 - STUB, x2], fadeWidth: fade };
}

function barExtras(geo, y) {
  if (geo.kind === "open-right") return [...fadeSteps(geo.solid[1], geo.fadeWidth, y, false), chevron(geo.right, y, 1)];
  if (geo.kind === "open-left") return [...fadeSteps(geo.left, geo.fadeWidth, y, true), chevron(geo.left, y, -1)];
  if (geo.kind === "unknown") return dashedEnd(geo.solid[1], y);
  return [];
}

const barLabel = (entry, mode) => (mode === "document" && entry.organisation ? `${entry.object}, ${entry.organisation}` : entry.object);

const barSpeech = (entry, isPublic) =>
  [entry.object, entry.organisation, entryPeriod(entry), endNote(entry), entry.doc_label, isPublic ? "may be public office" : ""].filter(Boolean).join(", ");

export function createTimeline({ onSelect, onAsOf, onConflict }) {
  const patternId = `tl-hatch-${Math.random().toString(36).slice(2, 8)}`;
  const scroll = h("div", { class: "tl-scroll", tabindex: "0", role: "region", "aria-label": "Timeline of dated roles. Scroll sideways if it is wider than the screen." });
  const strip = h("div", { class: "tl-nodate" });
  const el = h("div", { class: "tl" }, scroll, strip);
  const measure = makeMeasure();
  const model = { entries: [], conflicts: [], docs: [], mode: "organisation", asOf: null, selectedId: null, publicIds: new Set(), fresh: new Set() };
  const bars = new Map();
  const labels = new Map();
  let years = [];
  let cursor = null;
  let scale = null;
  let drawnWidth = 0;
  let svgRoot = null;
  let dragging = false;
  let centered = false;

  const xOf = (day) => scale.left + (day - scale.start) * scale.perDay;
  const dayAt = (x) => Math.round(scale.start + (x - scale.left) / scale.perDay);
  const clampDay = (day) => Math.min(scale.end, Math.max(scale.start, day));

  function paintHeld() {
    bars.forEach(({ node, entry }, id) => {
      const held = isHeld(entry, model.asOf);
      node.classList.toggle("is-held", held);
      labels.get(id)?.classList.toggle("is-held", held);
    });
  }

  function hideCoveredYears(center, width) {
    years.forEach(({ node, x }) => node.classList.toggle("is-covered", x + 4 < center + width / 2 + 6 && x + 40 > center - width / 2 - 6));
  }

  function paintSelected() {
    bars.forEach(({ node }, id) => node.classList.toggle("is-selected", id === model.selectedId));
  }

  function placeCursor() {
    if (!cursor || !model.asOf) return;
    const day = dayOf(model.asOf, "start");
    const text = fmt.date(model.asOf);
    const width = measure(text, 500) + 20;
    cursor.group.style.setProperty("transform", `translateX(${xOf(day)}px)`);
    cursor.pill.setAttribute("x", -width / 2);
    cursor.pill.setAttribute("width", width);
    cursor.text.textContent = text;
    cursor.handle.setAttribute("aria-valuenow", String(day));
    cursor.handle.setAttribute("aria-valuetext", text);
    hideCoveredYears(xOf(day), width);
  }

  function moveTo(iso, final) {
    const day = clampDay(dayOf(iso, "start"));
    model.asOf = isoOf(day);
    placeCursor();
    paintHeld();
    onAsOf(model.asOf, final);
  }

  function nudge(event) {
    const day = dayOf(model.asOf, "start");
    const keys = { ArrowLeft: shiftMonths(model.asOf, -1), ArrowDown: shiftMonths(model.asOf, -1), ArrowRight: shiftMonths(model.asOf, 1), ArrowUp: shiftMonths(model.asOf, 1), PageUp: shiftMonths(model.asOf, 12), PageDown: shiftMonths(model.asOf, -12), Home: isoOf(scale.start), End: isoOf(scale.end) };
    if (!(event.key in keys) || Number.isNaN(day)) return;
    event.preventDefault();
    moveTo(keys[event.key], true);
  }

  function startDrag(event) {
    dragging = true;
    cursor.group.classList.add("is-dragging");
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function dragTo(event) {
    if (!dragging) return;
    const rect = svgRoot.getBoundingClientRect();
    moveTo(isoOf(dayAt(event.clientX - rect.left)), false);
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    cursor.group.classList.remove("is-dragging");
    onAsOf(model.asOf, true);
  }

  function buildCursor(height) {
    const pill = svg("rect", { class: "tl-pill", y: 3, height: HANDLE_H, rx: 4 });
    const text = svg("text", { class: "tl-pill-text", y: 3 + HANDLE_H / 2, "text-anchor": "middle", "dominant-baseline": "central" });
    const handle = svg("g", { class: "tl-handle", role: "slider", tabindex: "0", "aria-label": "As of date", "aria-valuemin": String(scale.start), "aria-valuemax": String(scale.end), "aria-orientation": "horizontal", onkeydown: nudge, onpointerdown: startDrag, onpointermove: dragTo, onpointerup: endDrag, onpointercancel: endDrag }, pill, text);
    const line = svg("line", { class: "tl-cursor-line", x1: 0, x2: 0, y1: 3 + HANDLE_H, y2: height });
    const group = svg("g", { class: "tl-cursor" }, line, handle);
    cursor = { group, pill, text, handle };
    return group;
  }

  function buildGrid(domain, height) {
    years = [];
    return tickYears(domain, scale.width - scale.left - PAD_RIGHT).flatMap((year) => {
      const x = xOf(Date.UTC(year, 0, 1) / DAY);
      const node = svg("text", { class: "tl-year", x: x + 4, y: AXIS - 6, text: String(year) });
      years.push({ node, x });
      return [svg("line", { class: "tl-grid", x1: x, x2: x, y1: AXIS, y2: height }), node];
    });
  }

  function laneLabelNode(lane, y) {
    return svg("text", { class: "tl-lane-label", x: LABEL_PAD, y: y + 5 + LABEL_SIZE }, lane.lines.map((line, i) => svg("tspan", { x: LABEL_PAD, dy: i ? LABEL_LINE : 0, text: line })));
  }

  function planLabel(entry, geo, isPublic) {
    const text = barLabel(entry, model.mode);
    const width = measure(text, 500);
    const flag = isPublic ? FLAG_ROOM : 0;
    if (width <= geo.solid[1] - geo.solid[0] - 12 - flag) return { text, side: "inside", x: geo.solid[0] + 8 + flag, left: geo.left, right: geo.right };
    if (width <= scale.width - PAD_RIGHT - geo.right - 12) return { text, side: "right", x: geo.right + 8, left: geo.left, right: geo.right + 8 + width };
    return { text, side: "left", x: geo.left - 8, left: geo.left - 8 - width, right: geo.right };
  }

  function planEntry(entry) {
    const span = spanDays(entry, scale.end);
    const geo = barGeometry(entry, xOf(span.from), xOf(span.to), xOf(scale.end));
    const isPublic = model.publicIds.has(entry.entry_id);
    const label = planLabel(entry, geo, isPublic);
    return { entry, geo, label, isPublic, left: label.left, right: label.right };
  }

  function labelNode(label, y) {
    const props = { class: `tl-label ${label.side === "inside" ? "is-inside" : "is-outside"}`, x: label.x, y: y + BAR / 2, "dominant-baseline": "central", text: label.text };
    if (label.side === "left") props["text-anchor"] = "end";
    return svg("text", props);
  }

  function buildBar({ entry, geo, label, isPublic }, rowTop) {
    const y = rowTop + (ROW - BAR) / 2;
    const [left, right] = geo.solid;
    const held = isHeld(entry, model.asOf);
    const classes = ["tl-bar", isPublic ? "is-public" : "", model.fresh.has(entry.entry_id) ? "is-new" : "", entry.entry_id === model.selectedId ? "is-selected" : "", held ? "is-held" : ""].filter(Boolean).join(" ");
    const node = svg(
      "g",
      { class: classes, role: "button", tabindex: "0", "aria-label": barSpeech(entry, isPublic), onclick: () => onSelect(entry), onkeydown: (event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), onSelect(entry)) },
      svg("rect", { class: "tl-hit", x: Math.min(geo.left, label.left) - 2, y: rowTop, width: Math.max(geo.right, label.right) - Math.min(geo.left, label.left) + 4, height: ROW }),
      isPublic ? svg("rect", { class: "tl-ring", x: left - 3, y: y - 3, width: right - left + 6, height: BAR + 6, rx: 5 }) : null,
      svg("rect", { class: "tl-body", x: left, y, width: Math.max(right - left, 1), height: BAR, rx: 3 }),
      barExtras(geo, y),
      isPublic ? svg("path", { class: "tl-flag", d: flagPath(left + 6, y + 3) }) : null
    );
    const text = labelNode(label, y);
    text.classList.toggle("is-held", held);
    labels.set(entry.entry_id, text);
    bars.set(entry.entry_id, { node, entry });
    return node;
  }

  function hatchRect(x1, x2, top, height) {
    return svg("rect", { class: "tl-hatch", x: x1, y: top + 2, width: Math.max(x2 - x1, MIN_BAR), height: height - 4, fill: `url(#${patternId})` });
  }

  function conflictSpan(conflict) {
    const { a, b } = conflict;
    const starts = [dayOf(a.start, "start"), dayOf(b.start, "start")];
    const ends = [dayOf(a.end, "end"), dayOf(b.end, "end")].filter((day) => day != null);
    if (conflict.kind === "start_differs") return [Math.min(...starts), Math.max(...starts)];
    if (conflict.kind === "ended_vs_ongoing") return [Math.min(...ends), scale.end];
    return [Math.min(...ends), Math.max(...ends)];
  }

  function placesOf(lanes, tops) {
    const places = new Map();
    lanes.forEach((lane) =>
      lane.rows.forEach((row, index) => row.forEach((item) => places.set(item.entry.entry_id, { lane, rowTop: tops.get(lane.key) + index * ROW, laneTop: tops.get(lane.key), laneHeight: lane.height })))
    );
    return places;
  }

  function buildConflicts(lanes, tops) {
    const places = placesOf(lanes, tops);
    return model.conflicts.flatMap((conflict, index) => {
      const [from, to] = conflictSpan(conflict);
      const x1 = xOf(from);
      const x2 = xOf(to);
      const targets = model.mode === "document" ? [conflict.a, conflict.b].map((entry) => places.get(entry.entry_id)).filter(Boolean).map((place) => ({ top: place.rowTop, height: ROW })) : [places.get(conflict.a.entry_id)].filter(Boolean).map((place) => ({ top: place.laneTop, height: place.laneHeight }));
      if (!targets.length) return [];
      const badgeX = scale.width - PAD_RIGHT + (PAD_RIGHT - BADGE) / 2 + 4;
      const badgeTop = targets[0].top + (targets[0].height - BADGE) / 2;
      const badge = svg(
        "g",
        { class: "tl-badge", role: "button", tabindex: "0", "aria-label": `Possible date conflict ${index + 1}`, onclick: () => onConflict(index), onkeydown: (event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), onConflict(index)) },
        svg("rect", { x: badgeX, y: badgeTop, width: BADGE, height: BADGE, rx: 3 }),
        svg("text", { x: badgeX + BADGE / 2, y: badgeTop + BADGE / 2, "text-anchor": "middle", "dominant-baseline": "central", text: String(index + 1) })
      );
      return [...targets.map((target) => hatchRect(x1, x2, target.top, target.height)), badge];
    });
  }

  function buildAxisCaption(width, top) {
    return svg("text", { class: "tl-empty", x: scale.left + (width - scale.left - PAD_RIGHT) / 2, y: top + 36, "text-anchor": "middle", text: "Roles appear here" });
  }

  function layoutLanes(dated) {
    const lanes = model.mode === "document" ? lanesByDocument(dated, model.docs, planEntry) : lanesByOrganisation(dated, model.conflicts, planEntry);
    const tops = new Map();
    let cursorY = AXIS + 4;
    lanes.forEach((lane) => {
      lane.lines = wrapText(lane.label, scale.left - LABEL_PAD - 16, (text) => measure(text, 500));
      lane.height = Math.max(lane.rows.length * ROW, lane.lines.length * LABEL_LINE + 12);
      tops.set(lane.key, cursorY);
      cursorY += lane.height + LANE_GAP;
    });
    return { lanes, tops, height: lanes.length ? cursorY - LANE_GAP + 8 : AXIS + 88 };
  }

  function buildLanes(layout) {
    return layout.lanes.map((lane, index) => {
      const top = layout.tops.get(lane.key);
      return svg(
        "g",
        { class: "tl-lane" },
        index ? svg("line", { class: "tl-lane-rule", x1: 0, x2: scale.width, y1: top - LANE_GAP / 2, y2: top - LANE_GAP / 2 }) : null,
        laneLabelNode(lane, top),
        lane.rows.map((row, rowIndex) => row.map((item) => buildBar(item, top + rowIndex * ROW)))
      );
    });
  }

  function centerOnCursor(width, count) {
    if (centered || !count || !model.asOf || width <= scroll.clientWidth) return;
    centered = true;
    scroll.scrollLeft = xOf(dayOf(model.asOf, "start")) - scroll.clientWidth / 2;
  }

  function renderStrip(undated) {
    strip.replaceChildren();
    strip.hidden = !undated.length;
    if (!undated.length) return;
    const items = undated.map((entry) => {
      const word = relationWord(entry);
      return h("li", null, h("button", { class: "tl-nodate-item", type: "button", onclick: () => onSelect(entry), "aria-label": `${word ? `${word}: ` : ""}${entry.object}, no date, ${entry.doc_label}` }, h("span", { text: entry.object }), word ? h("span", { class: "muted", text: word }) : null, h("span", { class: "muted", text: entry.doc_label })));
    });
    strip.append(h("details", null, h("summary", { text: `No date (${undated.length})` }), h("ul", { class: "rule-list" }, items)));
  }

  function draw() {
    const available = scroll.clientWidth;
    if (!available) return;
    const width = Math.max(available, MIN_WIDTH);
    drawnWidth = available;
    const dated = model.entries.filter(isDated);
    const domain = domainOf(dated, model.asOf);
    const left = available < NARROW ? GUTTER_NARROW : GUTTER_WIDE;
    const perDay = (width - left - PAD_RIGHT) / (domain.end - domain.start);
    scale = { left, width, start: domain.start, end: domain.end, perDay };
    bars.clear();
    labels.clear();
    const layout = layoutLanes(dated);
    const lanes = buildLanes(layout);
    const conflicts = buildConflicts(layout.lanes, layout.tops);
    const pattern = svg("pattern", { id: patternId, width: 7, height: 7, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, svg("line", { class: "tl-hatch-line", x1: 0, y1: 0, x2: 0, y2: 7 }));
    const root = svg(
      "svg",
      { class: "tl-svg", width, height: layout.height, viewBox: `0 0 ${width} ${layout.height}`, role: "group", "aria-label": "Roles on a time axis" },
      svg("defs", null, pattern),
      svg("line", { class: "tl-axis", x1: scale.left, x2: width - PAD_RIGHT + 24, y1: AXIS, y2: AXIS }),
      buildGrid(domain, layout.height),
      dated.length ? lanes : buildAxisCaption(width, AXIS),
      conflicts,
      svg("g", { class: "tl-labels" }, [...labels.values()]),
      buildCursor(layout.height)
    );
    root.addEventListener("click", (event) => {
      if (event.target.closest(".tl-bar, .tl-badge, .tl-handle")) return;
      const rect = root.getBoundingClientRect();
      const x = event.clientX - rect.left;
      if (x >= scale.left && x <= width - PAD_RIGHT + 24 && event.clientY - rect.top > AXIS && model.asOf) moveTo(isoOf(dayAt(x)), true);
    });
    svgRoot = root;
    scroll.replaceChildren(root);
    renderStrip(model.entries.filter((entry) => !isDated(entry)));
    placeCursor();
    centerOnCursor(width, dated.length);
  }

  new ResizeObserver(() => scroll.clientWidth !== drawnWidth && draw()).observe(scroll);
  document.fonts?.ready.then(() => scroll.clientWidth && draw());

  return {
    el,
    render(next) {
      Object.assign(model, next);
      draw();
      model.fresh = new Set();
    },
    setAsOf(iso) {
      if (!iso) return;
      const day = dayOf(iso, "start");
      const outside = scale && (day < scale.start || day > scale.end);
      model.asOf = iso;
      if (outside || !cursor) draw();
      else {
        placeCursor();
        paintHeld();
      }
    },
    select(id) {
      model.selectedId = id;
      paintSelected();
    },
    focusBar(id) {
      bars.get(id)?.node.focus();
    },
  };
}
