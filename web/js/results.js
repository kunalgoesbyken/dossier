import { h, clear, fmt, showError, table } from "./dom.js";
import { loadExamples, friendly } from "./api.js";
import { COMPARISON_ONLY, loadStats, headlineKeyOf, headlineArm, baselineArms, versus, hasInterval } from "./stats.js";

const AXIS_STEP = 0.05;
const RESULTS_URL = "https://github.com/kunalgoesbyken/dossier/tree/main/results";
const EXAMPLE_KINDS = ["role", "media"];
const EXAMPLES_PER_KIND = 2;
const MAX_PAIRS = 3;
const SIGNIFICANT = 0.05;

const kindOf = (key, headlineKey) => (COMPARISON_ONLY.has(key) ? "ref" : key === headlineKey ? "ours" : "plain");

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

const armNames = (bench) => Object.fromEntries(bench.arms.map((arm) => [arm.key, arm.arm]));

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
  const names = armNames(bench);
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
    benches.map((bench) => {
      const best = bestArm(bench);
      return h(
        "details",
        { class: "more more--also" },
        h("summary", { text: `Also tested: ${bench.name}` }),
        h(
          "div",
          { class: "more-body" },
          h("p", { class: "muted", text: `${fmt.int(bench.n)} questions. ${best.arm} scores highest here, at ${fmt.pct(best.accuracy)}.` }),
          accuracyPlot(bench),
          moreColumns(bench),
          headToHead(bench)
        )
      );
    })
  );
};

const overlapText = ({ ours, baseline }) => {
  if (!hasInterval(ours) || !hasInterval(baseline)) return "";
  if (ours.ci_low > baseline.ci_high) return " Their 95% intervals do not overlap.";
  if (baseline.ci_low > ours.ci_high) return " Their 95% intervals do not overlap, and the baseline is ahead.";
  return " Their 95% intervals overlap, so read it as a tie.";
};

const statement = (bench) => {
  const pair = versus(bench);
  if (!pair) return h("p", { class: "band-intro", text: `Share of ${fmt.int(bench.n)} ${bench.name} test questions answered right, with a 95% interval.` });
  const text = `On ${fmt.int(bench.n)} ${bench.name} test questions, Dossier answered ${fmt.pct(pair.ours.accuracy)} right. The strongest baseline, ${pair.baseline.arm}, answered ${fmt.pct(pair.baseline.accuracy)}.${overlapText(pair)}`;
  return h("p", { class: "band-intro", text });
};

const lossLines = (stats) =>
  stats.benchmarks.flatMap((bench) => {
    const ours = headlineArm(bench);
    if (!ours) return [];
    const names = armNames(bench);
    const ahead = baselineArms(bench)
      .filter((arm) => arm.accuracy > ours.accuracy)
      .map((arm) => `${bench.name}: ${arm.arm} scores ${fmt.pct(arm.accuracy)}, above Dossier at ${fmt.pct(ours.accuracy)}.`);
    const baselineKeys = new Set(baselineArms(bench).map((arm) => arm.key));
    const ties = (bench.tests || [])
      .filter((test) => baselineKeys.has(test.vs) && Number.isFinite(test.p) && test.p >= SIGNIFICANT)
      .map((test) => `${bench.name}: no clear gap to ${names[test.vs] || test.vs} (p = ${pValue(test.p)}).`);
    const screening = bench.screening || [];
    const mine = screening.find((row) => row.key === ours.key);
    const heldBack = mine
      ? screening
          .filter((row) => baselineKeys.has(row.key) && row.held_back > mine.held_back)
          .map((row) => `${bench.name}: when the page has no answer, ${row.arm} says so ${fmt.pct(row.held_back)} of the time, Dossier only ${fmt.pct(mine.held_back)}. Dossier guesses a role more often.`)
      : [];
    return [...ahead, ...ties, ...heldBack];
  });

const losses = (stats) => {
  const lines = lossLines(stats);
  if (!lines.length) return null;
  return h("div", { class: "loses" }, h("h3", { text: "Where it does not win" }), h("ul", { class: "rule-list" }, lines.map((line) => h("li", { text: line }))));
};

const askLive = (example) => document.dispatchEvent(new CustomEvent("dossier:ask", { detail: { kind: example.kind, question: example.question, as_of: example.as_of } }));

const pairRow = (example, baselineName) =>
  h(
    "li",
    { class: "pair" },
    h("p", { class: "pair-q", text: example.question }),
    h(
      "dl",
      { class: "pair-a" },
      h("div", null, h("dt", { class: "muted", text: baselineName }), h("dd", { class: "muted", text: example.baseline_answer })),
      h("div", null, h("dt", { text: "Dossier" }), h("dd", { class: "pair-win", text: example.graph_answer }))
    ),
    h("button", { class: "btn btn--sm pair-go", type: "button", text: "Ask it live and see the source", onclick: () => askLive(example) })
  );

const baselineNameOf = (stats) => stats.benchmarks.flatMap((bench) => bench.arms).find((arm) => arm.key === "B")?.arm || "Hybrid search";

const fetchPairs = async () => {
  const lists = await Promise.all(EXAMPLE_KINDS.map((kind) => loadExamples(kind).then((rows) => rows.slice(0, EXAMPLES_PER_KIND).map((row) => ({ ...row, kind })), () => [])));
  return lists.flat().slice(0, MAX_PAIRS);
};

const pairsBlock = (pairs, stats) => {
  if (!pairs.length) return null;
  return h(
    "div",
    { class: "pairs" },
    h("h3", { text: "The same question, two answers" }),
    h("p", { class: "muted pairs-note", text: "Hand-picked, not typical. Each is a question the hybrid search got wrong and Dossier got right on the test set." }),
    h("ol", { class: "pair-list" }, pairs.map((example) => pairRow(example, baselineNameOf(stats))))
  );
};

const reproduce = (stats) =>
  h(
    "p",
    { class: "muted results-note" },
    `Every number here is read from the last run${stats.updated ? `, ${stats.updated}` : ""}. Rerun it with `,
    h("code", { text: "make eval" }),
    ". ",
    h("a", { href: RESULTS_URL, rel: "noopener", text: "Open the results folder" }),
    " for the full report and the per-question rows."
  );

const renderStats = (stats) => {
  const [main, ...rest] = stats.benchmarks;
  const pairsHost = h("div", { class: "pairs-host" });
  fetchPairs().then((pairs) => {
    const block = pairsBlock(pairs, stats);
    if (block) pairsHost.append(block);
  });
  return [
    statement(main),
    h("div", { class: "plot-wrap" }, accuracyPlot(main), h("p", { class: "muted plot-note", text: "Bold row is Dossier. Lines are 95% intervals. Grey dotted rows are for comparison only." })),
    losses(stats),
    pairsHost,
    analystView(main),
    moreColumns(main),
    headToHead(main),
    alsoTested(rest),
    reproduce(stats),
  ];
};

export function mountResults(container) {
  const host = container.querySelector(".container") || container;
  const body = h("div", { class: "results-body" }, h("span", { class: "skeleton" }));
  const error = h("div", { class: "notice", hidden: true });
  host.append(body, error);

  const load = async () => {
    showError(error, "");
    try {
      const stats = await loadStats();
      clear(body).append(...renderStats(stats).filter(Boolean));
    } catch (failure) {
      clear(body);
      showError(error, failure.status ? friendly(failure) : "The numbers are not available right now.", load);
    }
  };
  load();
}
