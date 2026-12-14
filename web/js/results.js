import { h, clear, fmt, showError, table } from "./dom.js";
import { api, friendly } from "./api.js";

const COMPARISON_ONLY = new Set(["C", "E"]);
const AXIS_STEP = 0.05;

const kindOf = (key, headlineKey) => (COMPARISON_ONLY.has(key) ? "ref" : key === headlineKey ? "ours" : "plain");

const headlineKeyOf = (bench) => {
  const keys = bench.arms.map((arm) => arm.key);
  if (bench.headline && keys.includes(bench.headline)) return bench.headline;
  return keys.includes("Dx") ? "Dx" : keys.includes("D") ? "D" : null;
};

const accuracyRow = (arm, headlineKey) => ({ name: arm.arm, v: arm.accuracy, lo: arm.ci_low, hi: arm.ci_high, kind: kindOf(arm.key, headlineKey) });

const missedRow = (item, headlineKey) => ({ name: item.arm, v: item.missed, lo: item.missed_low, hi: item.missed_high, kind: kindOf(item.key, headlineKey) });

const axisOf = (rows) => {
  const min = Math.floor(Math.min(...rows.map((row) => row.lo)) / AXIS_STEP + 1e-9) * AXIS_STEP;
  const max = Math.ceil(Math.max(...rows.map((row) => row.hi)) / AXIS_STEP - 1e-9) * AXIS_STEP;
  const intervals = Math.round((max - min) / AXIS_STEP);
  return { min, max, intervals, ticks: Array.from({ length: intervals + 1 }, (_, i) => min + i * AXIS_STEP) };
};

const place = (axis, value) => (((value - axis.min) / (axis.max - axis.min)) * 100).toFixed(2);

const axisRow = (axis) =>
  h(
    "li",
    { class: "forest-axis" },
    h("span"),
    h(
      "span",
      { class: "forest-ticks" },
      axis.ticks.map((tick, index) =>
        h("span", { class: "forest-tick", dataset: { edge: index === 0 ? "start" : index === axis.intervals ? "end" : "" }, style: { "--at": place(axis, tick) }, text: fmt.pct(tick, 0) })
      )
    ),
    h("span")
  );

const forestRow = (row, axis) =>
  h(
    "li",
    { class: `forest-row forest-row--${row.kind}` },
    h("span", { class: "forest-name", text: row.name }),
    h(
      "span",
      { class: "forest-track", style: { "--lo": place(axis, row.lo), "--hi": place(axis, row.hi), "--v": place(axis, row.v) } },
      h("span", { class: "forest-line" }),
      h("span", { class: "forest-dot" })
    ),
    h("span", { class: "forest-value" }, h("strong", { class: "num", text: fmt.pct(row.v) }), h("span", { class: "forest-range num", text: `${fmt.pct(row.lo)} to ${fmt.pct(row.hi)}` }))
  );

const forestRows = (rows, axis) => {
  const compared = rows.filter((row) => row.kind === "ref");
  const methods = rows.filter((row) => row.kind !== "ref");
  return [
    methods.map((row) => forestRow(row, axis)),
    compared.length ? h("li", { class: "forest-group", text: "For comparison only" }) : null,
    compared.map((row) => forestRow(row, axis)),
  ];
};

const forest = (rows) => {
  const axis = axisOf(rows);
  return h("ul", { class: "forest", "aria-hidden": "true", style: { "--intervals": axis.intervals } }, axisRow(axis), forestRows(rows, axis));
};

const readableTable = (rows, caption) =>
  h(
    "div",
    { class: "sr-only" },
    h(
      "table",
      null,
      h("caption", { text: caption }),
      h("thead", null, h("tr", null, ["Method", "Value", "95% interval low", "95% interval high"].map((text) => h("th", { scope: "col", text })))),
      h("tbody", null, rows.map((row) => h("tr", null, h("th", { scope: "row", text: row.name }), h("td", { text: fmt.pct(row.v) }), h("td", { text: fmt.pct(row.lo) }), h("td", { text: fmt.pct(row.hi) }))))
    )
  );

const plot = (rows, caption) => h("figure", { class: "plot" }, forest(rows), readableTable(rows, caption));

const labelOf = (arm) => arm.arm.split(":")[0];

const pValue = (p) => (p < 0.001 ? "under 0.001" : p.toFixed(3));

const disclosure = (title, ...content) => h("details", { class: "more" }, h("summary", { text: title }), h("div", { class: "more-body" }, content));

const moreColumns = (bench) =>
  disclosure(
    "More columns",
    table({
      heads: ["Method", "Context tokens", "Cost per question", "Cost with graph build", "Median time"],
      numeric: [1, 2, 3, 4],
      rows: bench.arms.map((arm) => [arm.arm, fmt.int(Math.round(arm.ctx_tokens)), fmt.usd(arm.cost_per_q), fmt.usd(arm.cost_per_q_with_ingest ?? arm.cost_per_q), fmt.ms(arm.latency_p50_ms)]),
    })
  );

const headToHead = (bench) => {
  if (!bench.tests?.length) return null;
  const names = Object.fromEntries(bench.arms.map((arm) => [arm.key, arm.arm]));
  const lead = labelOf(bench.arms.find((arm) => arm.key === headlineKeyOf(bench)) || bench.arms[0]);
  return disclosure(
    "Head-to-head counts",
    h("p", { class: "muted", text: "Questions only one of the two methods got right, and how likely a gap that size is by chance." }),
    table({
      heads: ["Compared with", `Only ${lead} right`, "Only the other right", "p"],
      numeric: [1, 2, 3],
      rows: bench.tests.map((test) => [names[test.vs] || test.vs, fmt.int(test.only_graph), fmt.int(test.only_baseline), pValue(test.p)]),
    })
  );
};

const analystView = (bench) => {
  const items = (bench.screening || []).filter((item) => !COMPARISON_ONLY.has(item.key));
  if (!items.length) return null;
  const headlineKey = headlineKeyOf(bench);
  const rows = items.map((item) => missedRow(item, headlineKey));
  return h(
    "div",
    { class: "analyst" },
    h("h3", { text: "Analyst view" }),
    h("p", { class: "muted", text: `How often each method says no role was found when the page has one, on ${fmt.int(items[0].answerable)} answerable questions. Lower is better.` }),
    plot(rows, "How often each method missed a dated role, with 95% interval")
  );
};

const accuracyPlot = (bench) => {
  const headlineKey = headlineKeyOf(bench);
  return plot(bench.arms.map((arm) => accuracyRow(arm, headlineKey)), `Accuracy on ${bench.name}, with 95% interval`);
};

const bestArm = (bench) => bench.arms.reduce((best, arm) => (arm.accuracy > best.accuracy ? arm : best));

const alsoTested = (benches) => {
  if (!benches.length) return null;
  return h(
    "div",
    { class: "also" },
    benches.map((bench) =>
      h(
        "details",
        { class: "more more--also" },
        h("summary", { text: `Also tested: ${bench.name}` }),
        h(
          "div",
          { class: "more-body" },
          h("p", { class: "muted", text: `${fmt.int(bench.n)} questions. ${bestArm(bench).arm} scores highest here, at ${fmt.pct(bestArm(bench).accuracy)}.` }),
          accuracyPlot(bench),
          moreColumns(bench),
          headToHead(bench)
        )
      )
    )
  );
};

const introFor = (bench) => `Share of ${fmt.int(bench.n)} ${bench.name} test questions answered right, with a 95% interval. Lines that overlap are a tie.`;

const renderStats = (stats) => {
  const [main, ...rest] = stats.benchmarks;
  return [
    h("p", { class: "band-intro", text: introFor(main) }),
    accuracyPlot(main),
    analystView(main),
    moreColumns(main),
    headToHead(main),
    alsoTested(rest),
    h("p", { class: "muted results-note" }, "Every number is rerun by ", h("code", { text: "make eval" }), ". Grey rows are for comparison only."),
  ];
};

export function mountResults(container) {
  const host = container.querySelector(".container") || container;
  const body = h("div", { class: "results-body" }, h("span", { class: "skeleton" }));
  const error = h("div", { class: "notice", hidden: true });
  host.append(body, error);
  let controller = null;

  const load = async () => {
    controller?.abort();
    controller = new AbortController();
    showError(error, "");
    try {
      const stats = await api("/api/stats", { signal: controller.signal });
      if (!stats.benchmarks?.length) throw new Error("empty");
      clear(body).append(...renderStats(stats).filter(Boolean));
    } catch (failure) {
      if (failure.name === "AbortError") return;
      clear(body);
      showError(error, failure.status ? friendly(failure) : "The numbers are not available right now.", load);
    }
  };
  load();
}
