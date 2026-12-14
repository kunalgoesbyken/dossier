import json, os, re, time
import numpy as np
from bench.common import CONFIG, RESULTS, bootstrap_ci, mcnemar, pctl, load_rows

ARM_NAMES = {"A": "Plain vector RAG", "B": "Hybrid + rerank (BM25 + dense + cross-encoder)", "B4k": "Hybrid + rerank, 4,000-token context",
             "C": "Full page given (oracle, not retrieval)", "D": "Graph facts only", "Dx": "Graph facts + linked source page (first version)",
             "E": "Ablation: linked source page, graph facts removed", "F": "Graph facts ranked by date match",
             "Fx": "Dossier: graph facts ranked by date match + linked source page"}
GRAPH_ARMS = {"D", "Dx", "E", "F", "Fx"}
SPAN = re.compile(r"\b(between|after|before)\b|\bfrom\b.+\bto\b", re.I)
ONE_DATE = re.compile(r"\b(in|on|at|during|as of)\s+(\w+\s)?\d{4}", re.I)

def one_date(q): return not SPAN.search(q) and bool(ONE_DATE.search(q))

def mean(xs): return float(np.mean(xs)) if xs else 0.0

def form(q):
    if re.search(r"\bbetween\b|\bfrom\b.+\bto\b", q, re.I): return "between"
    for w in ("before", "after"):
        if re.search(rf"\b{w}\b", q, re.I): return w
    return "one date"
FORMS = ("one date", "between", "before", "after")

def diff_ci(a, b, n=2000, seed=7):
    d = np.array(a, dtype=float) - np.array(b, dtype=float)
    lo, hi = bootstrap_ci(d, n, seed)
    return float(d.mean()), lo, hi

def screening(rs):
    ans = [r for r in rs if not r["unans"]]; un = [r for r in rs if r["unans"]]
    missed = [r["abstain"] for r in ans]; lo, hi = bootstrap_ci(missed)
    return dict(f1=round(mean([r["f1"] for r in rs]), 4), answerable=len(ans), answerable_em=round(mean([r["em"] for r in ans]), 4),
                missed=round(mean(missed), 4), missed_low=round(lo, 4), missed_high=round(hi, 4), unanswerable=len(un),
                held_back=round(mean([r["abstain"] for r in un]), 4), one_date=sum(one_date(r["q"]) for r in rs),
                one_date_em=round(mean([r["em"] for r in rs if one_date(r["q"])]), 4))
BENCHES = [("timeqa_test", "TimeQA hard", "official test split", ["A", "B", "C", "D", "Dx", "E", "F", "Fx"], "em"),
           ("mhrag_test", "MultiHop-RAG", "eval-only file, 40 pilot questions excluded", ["A", "B", "B4k", "D"], "em")]

def arm_stats(rs, metric, meta):
    x = [r[metric] for r in rs]; lo, hi = bootstrap_ci(x)
    ext = 0.0
    if meta and rs and rs[0]["arm"] in GRAPH_ARMS: ext = meta.get("graph", {}).get("extract_cost", 0.0) / max(len(rs), 1)
    return dict(n=len(rs), accuracy=round(float(np.mean(x)), 4), ci_low=round(lo, 4), ci_high=round(hi, 4),
                ctx_tokens=round(float(np.mean([r["ctx_tokens"] for r in rs])), 1), cost_per_q=round(float(np.mean([r["cost"] for r in rs])), 6),
                cost_per_q_with_ingest=round(float(np.mean([r["cost"] for r in rs])) + ext, 6),
                latency_p50_ms=round(pctl([r["lat"] for r in rs], 50) * 1000), latency_p95_ms=round(pctl([r["lat"] for r in rs], 95) * 1000),
                abstain=round(float(np.mean([r["abstain"] for r in rs])), 4))

def main():
    out = dict(benchmarks=[], updated=time.strftime("%Y-%m-%d %H:%M %Z"))
    md = ["# Results", "", "Written by `python -m bench.report` from `results/`. Do not edit by hand.", ""]
    for key, title, split, arms, metric in BENCHES:
        mp = os.path.join(RESULTS, key + ".meta.json")
        if not os.path.exists(mp): continue
        meta = json.load(open(mp))
        rows = {a: load_rows(f"{key}_{a}") for a in arms if os.path.exists(os.path.join(RESULTS, f"{key}_{a}.jsonl"))}
        b = dict(name=title, split=split, n=meta["n"], arms=[], tests=[])
        md += [f"## {title} ({split}, n={meta['n']})", "", "| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |", "|---|---|---|---|---|---|---|"]
        for a, rs in rows.items():
            s = arm_stats(rs, metric, meta); b["arms"].append(dict(arm=ARM_NAMES[a], key=a, **s))
            md.append(f"| {ARM_NAMES[a]} | {s['accuracy']:.1%} | {s['ci_low']:.1%} to {s['ci_high']:.1%} | {s['ctx_tokens']:.0f} | ${s['cost_per_q']:.5f} | ${s['cost_per_q_with_ingest']:.5f} | {s['latency_p50_ms']} / {s['latency_p95_ms']} ms |")
        main = next((a for a in (CONFIG["timeqa"]["headline"], "Dx", "D") if a in rows), None)
        b["headline"] = main
        if main in rows:
            md += ["", f"Paired tests: {ARM_NAMES[main]} against each arm, on the same questions.", "",
                   "| Against | Difference (95% CI) | Only graph right | Only other right | McNemar p |", "|---|---|---|---|---|"]
            for a, rs in rows.items():
                if a == main: continue
                x, y = [r[metric] for r in rows[main]], [r[metric] for r in rs]
                d, o, p = mcnemar(x, y); m, lo, hi = diff_ci(x, y)
                b["tests"].append(dict(vs=a, only_graph=d, only_baseline=o, p=p, diff=round(m, 4), diff_low=round(lo, 4), diff_high=round(hi, 4)))
                md.append(f"| {ARM_NAMES[a]} | {m * 100:+.1f} pts ({lo * 100:+.1f} to {hi * 100:+.1f}) | {d} | {o} | {p:.2g} |")
            g = meta.get("graph", {})
            md += ["", f"Graph build: store `{g.get('store')}`, extraction ${g.get('extract_cost', 0):.2f} ({g.get('extract_in', 0):,} in / {g.get('extract_out', 0):,} out tokens), "
                   f"extract {g.get('t_extract')} s, ingest {g.get('t_ingest')} s, failures {len(g.get('extract_failures', []))}.", ""]
        if key == "timeqa_test" and rows:
            md += ["### Screening view", "", "For KYC the costly error is a missed record: saying no role was found when the page has one. "
                   "Answerable questions have a gold answer; unanswerable ones have none. One-date questions ask about a single date (\"in Oct 1996\"), the form of a PEP check.", "",
                   "| Arm | Token F1 | Accuracy, answerable | Missed a record (95% CI) | Said no record when none exists | Accuracy, one-date questions |", "|---|---|---|---|---|---|"]
            b["screening"] = []
            for a, rs in rows.items():
                v = screening(rs); b["screening"].append(dict(key=a, arm=ARM_NAMES[a], **v))
                md.append(f"| {ARM_NAMES[a]} | {v['f1']:.1%} | {v['answerable_em']:.1%} | {v['missed']:.1%} ({v['missed_low']:.1%} to {v['missed_high']:.1%}) | {v['held_back']:.1%} | {v['one_date_em']:.1%} |")
            v = b["screening"][0]
            md += ["", f"Answerable: {v['answerable']}, unanswerable: {v['unanswerable']}, one-date: {v['one_date']}. The one-date split is a regular expression on the question text, applied after the run.", ""]
            first = next(iter(rows.values())); counts = {f: sum(form(r["q"]) == f for r in first) for f in FORMS}
            md += ["### By question form", "", "TimeQA hard asks in four forms. The form is read from the question text with a regular expression after the run.", "",
                   "| Arm | " + " | ".join(f"{f} (n={counts[f]})" for f in FORMS) + " |", "|---|" + "---|" * len(FORMS)]
            b["forms"] = []
            for a, rs in rows.items():
                accs = {f: round(mean([r[metric] for r in rs if form(r["q"]) == f]), 4) for f in FORMS}
                b["forms"].append(dict(key=a, arm=ARM_NAMES[a], **accs))
                md.append(f"| {ARM_NAMES[a]} | " + " | ".join(f"{accs[f]:.1%}" for f in FORMS) + " |")
            md.append("")
        if key == "mhrag_test" and rows:
            md += ["| Arm | " + " | ".join(("inference", "comparison", "temporal", "null")) + " |", "|---|---|---|---|---|"]
            for a, rs in rows.items():
                md.append(f"| {ARM_NAMES[a]} | " + " | ".join(f"{np.mean([r['em'] for r in rs if r['type'] == t]):.1%}" for t in ("inference", "comparison", "temporal", "null")) + " |")
            md.append("")
        out["benchmarks"].append(b)
    ex = {}
    for key, kind in (("timeqa_test", "role"), ("mhrag_test", "media")):
        try: D, B = load_rows(f"{key}_{CONFIG['timeqa']['headline'] if kind == 'role' else 'D'}"), load_rows(f"{key}_B")
        except FileNotFoundError: continue
        wins = [d for d, b in zip(D, B) if d["em"] == 1 and b["em"] == 0 and d.get("abstain") == 0 and (d.get("records") or d.get("selected"))]
        picks = [dict(question=d["q"], as_of=None, baseline_answer=b["pred"], graph_answer=d["pred"]) for d, b in zip(D, B) if d in wins and str(b["pred"]).lower() not in str(d["pred"]).lower()]
        ex[kind] = sorted(picks, key=lambda e: "position" not in e["question"].lower())[:8]
    json.dump(ex, open(os.path.join(RESULTS, "examples.json"), "w"), indent=1)
    json.dump(out, open(os.path.join(RESULTS, "stats.json"), "w"), indent=1)
    open(os.path.join(RESULTS, "REPORT.md"), "w", encoding="utf-8").write("\n".join(md) + "\n")
    print("\n".join(md))

if __name__ == "__main__":
    main()
