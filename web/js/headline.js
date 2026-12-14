import { h, fmt } from "./dom.js";
import { loadStats, versus } from "./stats.js";

const line = (bench, { ours, baseline }) =>
  h(
    "p",
    { class: "proof" },
    `On ${fmt.int(bench.n)} ${bench.name} test questions, Dossier answered `,
    h("strong", { class: "num", text: fmt.pct(ours.accuracy) }),
    ` right. The strongest baseline, ${baseline.arm}, answered `,
    h("strong", { class: "num", text: fmt.pct(baseline.accuracy) }),
    ". ",
    h("a", { href: "#results", text: "See the results" }),
    "."
  );

export async function mountHeadline(host) {
  try {
    const stats = await loadStats();
    const bench = stats.benchmarks[0];
    const pair = versus(bench);
    if (!pair) return;
    host.append(line(bench, pair));
    host.hidden = false;
  } catch {
    host.hidden = true;
  }
}
