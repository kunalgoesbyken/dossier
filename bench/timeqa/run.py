import argparse, asyncio, calendar, datetime as dt, json, os, re, time
import numpy as np
from bench.common import *
from bench.store import open_graph
from selfgraph.ids import entity_id

H = os.path.dirname(os.path.abspath(__file__))
CFG = CONFIG["timeqa"]; CAP = CFG["ctx_cap"]
REL = json.load(open(os.path.join(H, "relations.json")))
LABELS = [a for a, _ in REL]
REL_TXT = "\n".join(f"- {a}: {b}" for a, b in REL)
def prompt(n): return open(os.path.join(H, "prompts", n + ".txt"), encoding="utf-8").read().replace("\r\n", "\n").replace("{RELATIONS}", REL_TXT)
EXTRACT, PARSE, GLEAN = prompt("extract"), prompt("parse"), prompt("glean")
SCHEMA = json.load(open(os.path.join(H, "schema.json")))
ANSWER_SYSTEM = ("Answer the question using only the context. Reply with just the short answer "
                 "(a name or title, no explanation). If the context does not contain an answer that "
                 "is valid for the date in the question, reply exactly: unanswerable")
def answer_user(ctx, q): return f"Context:\n{ctx}\n\nQuestion: {q}\nAnswer:"

def page_of(idx): return idx.split("#")[0].replace("/wiki/", "")
def title_of(p): return p.replace("_", " ")

def load(split, n_pages=None, seed=None):
    rows = [json.loads(l) for l in open(os.path.join(DATA, "timeqa", f"{split}.hard.json"), encoding="utf-8") if l.strip()]
    if n_pages:
        keep = set(seeded_sample(sorted({page_of(r["idx"]) for r in rows}), n_pages, seed))
        rows = [r for r in rows if page_of(r["idx"]) in keep]
    pages = {}
    for r in rows: pages.setdefault(page_of(r["idx"]), r["context"])
    return rows, pages

def norm(s):
    s = s.lower()
    s = "".join(ch for ch in s if ch.isalnum() or ch.isspace())
    s = re.sub(r"\b(a|an|the)\b", " ", s)
    return " ".join(s.split())

def f1(p, g):
    import collections
    p, g = norm(p).split(), norm(g).split()
    if not p or not g: return float(p == g)
    c = sum((collections.Counter(p) & collections.Counter(g)).values())
    if c == 0: return 0.0
    pr, rc = c / len(p), c / len(g)
    return 2 * pr * rc / (pr + rc)

def is_abstain(p): return "unanswerable" in norm(p)

def score(pred, targets):
    if targets == [""]:
        ab = float(is_abstain(pred)); return dict(unans=True, em=ab, f1=ab, abstain=ab)
    if is_abstain(pred): return dict(unans=False, em=0.0, f1=0.0, abstain=1.0)
    return dict(unans=False, em=max(float(norm(pred) == norm(t)) for t in targets), f1=max(f1(pred, t) for t in targets), abstain=0.0)

def answer(ctx, q, arm):
    txt, u = llm(ANSWER_SYSTEM, answer_user(ctx, q), "timeqa_ans_" + arm, max_tokens=60)
    return txt, u

class Index:
    def __init__(self, pages):
        from fastembed import TextEmbedding
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        from rank_bm25 import BM25Okapi
        t0 = time.time()
        self.emb = TextEmbedding(CONFIG["embed_model"])
        self.chunks = [(p, c) for p, txt in pages.items() for c in chunk_tokens(txt, CONFIG["chunk_tokens"], CONFIG["chunk_overlap"])]
        self.plain = [c for _, c in self.chunks]
        self.pref = [f"{title_of(p)} | {c}" for p, c in self.chunks]
        self.EA = self.embed(self.plain); self.EB = self.embed(self.pref)
        self.tok = lambda s: re.findall(r"\w+", s.lower())
        self.bm = BM25Okapi([self.tok(c) for c in self.pref])
        self.rer = TextCrossEncoder(CONFIG["rerank_model"])
        self.build_s = time.time() - t0
    def embed(self, xs):
        e = np.array(list(self.emb.embed(xs, batch_size=64)))
        return e / np.linalg.norm(e, axis=1, keepdims=True)
    def qvec(self, q):
        v = np.array(list(self.emb.embed(["Represent this sentence for searching relevant passages: " + q])))[0]
        return v / np.linalg.norm(v)
    def fill(self, texts):
        out, used = [], 0
        for c in texts:
            n = ntok(c) + 2
            if used + n <= CAP: out.append(c); used += n
            else:
                if CAP - used > 60: out.append(clip_tokens(c, CAP - used - 2))
                break
        return clip_tokens("\n---\n".join(out), CAP)
    def A(self, q):
        order = np.argsort(-(self.EA @ self.qvec(q)))[:12]
        return self.fill([self.plain[i] for i in order]), [self.chunks[i][0] for i in order]
    def B(self, q):
        dense = list(np.argsort(-(self.EB @ self.qvec(q)))[:30])
        sparse = list(np.argsort(-self.bm.get_scores(self.tok(q)))[:30])
        rrf = {}
        for lst in (dense, sparse):
            for r, i in enumerate(lst): rrf[i] = rrf.get(i, 0) + 1 / (61 + r)
        cand = [i for i, _ in sorted(rrf.items(), key=lambda x: -x[1])[:20]]
        sc = list(self.rer.rerank(q, [self.pref[i] for i in cand]))
        order = [cand[j] for j in np.argsort(-np.array(sc))]
        return self.fill([self.pref[i] for i in order]), [self.chunks[i][0] for i in order]

def run_text_arms(rows, pages, arms):
    idx = Index(pages) if set(arms) & {"A", "B"} else None
    out = {a: [] for a in arms}
    for a in arms:
        ctxs = []
        for r in rows:
            t0 = time.time()
            if a == "C": ctx, src = pages[page_of(r["idx"])], [page_of(r["idx"])]
            else: ctx, src = getattr(idx, a)(r["question"])
            ctxs.append((ctx, src, time.time() - t0))
        res = pmap(lambda x: answer(x[1][0], x[0]["question"], a), list(zip(rows, ctxs)))
        for r, (ctx, src, tr), (pred, u) in zip(rows, ctxs, res):
            out[a].append(dict(idx=r["idx"], arm=a, q=r["question"], targets=r["targets"], pred=pred, ctx_tokens=ntok(ctx),
                               gold_in_ctx=any(t and norm(t) in norm(ctx) for t in r["targets"]), page_hit=page_of(r["idx"]) in src[:3],
                               in_tok=u["inp"], out_tok=u["out"], lat=round(tr + u["lat"], 3), cost=cost(u["inp"], u["out"]), **score(pred, r["targets"])))
        print(a, "done", flush=True)
    return out, (idx.build_s if idx else 0)

def parse_json(txt):
    m = re.search(r"\{.*\}", txt, re.S)
    return json.loads(m.group(0))

DRE = re.compile(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$")
def span(s):
    if s is None: return None
    m = DRE.match(str(s).strip())
    if not m: return None
    y, mo, d = int(m[1]), m[2], m[3]
    try:
        if d: a = dt.date(y, int(mo), int(d)); return a, a
        if mo: return dt.date(y, int(mo), 1), dt.date(y, int(mo), calendar.monthrange(y, int(mo))[1])
        return dt.date(y, 1, 1), dt.date(y, 12, 31)
    except ValueError:
        return None

def extract(page, text, glean, call=None, levels=2):
    call = call or llm
    out = dict(page=page, inp=0, out=0)
    def run(chunk, level):
        user = f"Page title (the subject): {title_of(page)}\n\nPage text:\n{chunk}"
        t, u = call(EXTRACT, user, "timeqa_extract", max_tokens=8000)
        out["inp"] += u["inp"]; out["out"] += u["out"]
        try: P = parse_json(t)
        except Exception:
            if not level: raise
            P = None
        if P is None or u["stop"] == "max_tokens":
            if level:
                a, b = halve(chunk)
                return merge_parsed(run(a, level - 1), run(b, level - 1))
            out["error"] = "truncated"
        if glean:
            t2, u2 = call(EXTRACT + "\n\n" + GLEAN, user + "\n\nFacts already extracted:\n" + json.dumps(P.get("facts", []), ensure_ascii=False), "timeqa_glean", max_tokens=8000)
            out["inp"] += u2["inp"]; out["out"] += u2["out"]
            try: P["facts"] = P.get("facts", []) + parse_json(t2).get("facts", [])
            except Exception as e: out["glean_error"] = str(e)[:100]
        return P
    try:
        out["parsed"] = run(text, levels)
    except Exception as e:
        out["error"] = f"{type(e).__name__}: {str(e)[:120]}"
    return out

def ws(s): return " ".join(s.split())

def clean_facts(facts):
    seen, out = set(), []
    for f in facts:
        obj = (f.get("object") or "").strip()
        if not obj: continue
        rel = (f.get("relation") or "").strip().lower()
        f["relation"] = rel if rel in LABELS else "other"
        k = (f["relation"], norm(obj), str(f.get("start")), str(f.get("end")))
        if k in seen: continue
        seen.add(k); out.append(f)
    dated = {(f["relation"], norm(f["object"])) for f in out if f.get("start") or f.get("end")}
    return [f for f in out if f.get("start") or f.get("end") or (f["relation"], norm(f["object"])) not in dated]

TYPES = ("Person", "Org", "Place", "Thing")

async def ingest(g, pages, exts, prefix="", source=None):
    st = dict(pages=0, failed=[], facts=0, quote_missing=0, bad_dates=0, tenure_ids=[])
    today = dt.date.today()
    for page, ex in exts.items():
        if "parsed" not in ex:
            st["failed"].append([page, ex.get("error")]); continue
        title = title_of(page); P = ex["parsed"]
        stype = P.get("subject_type") if P.get("subject_type") in TYPES else "Thing"
        sid = entity_id(stype, title)
        ents = [dict(type=stype, name=title)]; rels = []; objs = {}; tids = []
        page_ws = ws(pages[page])
        for n, f in enumerate(clean_facts(P.get("facts", []))):
            obj = f["object"].strip()
            ot = f.get("object_type") if f.get("object_type") in TYPES else "Thing"
            s_, e_ = span(f.get("start")), span(f.get("end"))
            if (f.get("start") and not s_) or (f.get("end") and not e_): st["bad_dates"] += 1
            q = (f.get("quote") or "").strip()
            ok_q = bool(q) and ws(q) in page_ws
            if q and not ok_q: st["quote_missing"] += 1
            props = dict(relation=f["relation"], start_text=f.get("start") or "", end_text=f.get("end") or "", ongoing=bool(f.get("ongoing")), quote=q, page=source or page, quote_ok=ok_q)
            if s_: props["start"] = s_[0].isoformat()
            if e_: props["end"] = e_[1].isoformat()
            tname = f"{prefix}{title} :: {n + 1:03d}"
            tid = entity_id("Tenure", tname)
            if obj not in objs:
                objs[obj] = entity_id(ot, obj); ents.append(dict(type=ot, name=obj))
            ents.append(dict(type="Tenure", name=tname, properties=props))
            ev = [dict(quote=q)] if ok_q else None
            r1 = dict(from_entity=sid, type="SUBJECT", to_entity=tid); r2 = dict(from_entity=tid, type="OBJECT", to_entity=objs[obj])
            if ev: r1["evidence"] = ev; r2["evidence"] = ev
            if s_ and s_[0] <= today: r1["event_time"] = r2["event_time"] = s_[0].isoformat()
            rels += [r1, r2]; tids.append(tid); st["facts"] += 1
        try:
            await g.insert.text(pages[page], source_id=source or page, facts=dict(entities=ents, relations=rels))
            st["pages"] += 1; st["tenure_ids"] += tids
        except Exception as e:
            st["failed"].append([page, f"insert: {type(e).__name__}: {str(e)[:120]}"])
    return st

async def resolve(g, name):
    for kw in (dict(), dict(fuzzy=True)):
        m = [x for x in await g.entities.find(name, **kw) if x.entity.type != "Tenure"]
        if m: return m[0].entity
    s = await g.search(name, kinds=["entity"], k=5)
    for h in s.hits:
        if h.entity and h.entity.type != "Tenure": return h.entity
    return None

async def tenures_of(g, subj):
    nb = await g.neighbors(subj.id, depth=2, direction="out", limit=2000)
    ents = {n.entity.id: n.entity for n in nb.neighbors}
    subj_rels = {x.to_entity: x for x in nb.relations if x.type == "SUBJECT" and x.from_entity == subj.id}
    obj_of = {x.from_entity: x.to_entity for x in nb.relations if x.type == "OBJECT"}
    out = []
    for tid, rel in subj_rels.items():
        te = ents.get(tid)
        if te is None: continue
        oe = ents.get(obj_of.get(tid))
        out.append(dict(id=tid, rel=rel.id, props=te.properties, object=oe.name if oe else "?", object_id=obj_of.get(tid), object_type=oe.type if oe else "Thing"))
    return out

def bounds(p):
    s_, e_ = span(p.get("start_text")), span(p.get("end_text"))
    return (s_[0] if s_ else None), (s_[1] if s_ else None), (e_[0] if e_ else None), (e_[1] if e_ else None), e_ is None

def temporal(ts, q):
    mode = q.get("mode"); a = span(q.get("from")); b = span(q.get("to")) or a
    if not a: return []
    qlo, qhi = a[0], b[1]
    out = []
    for t in ts:
        slo, shi, elo, ehi, open_end = bounds(t["props"])
        if mode in ("point", "range"):
            if slo is None and ehi is None: continue
            ok = ehi >= qlo if slo is None else slo <= qhi and (open_end or ehi >= qlo)
            if ok: out.append((t, slo or dt.date.min))
        elif mode == "before":
            if slo is None and ehi is None: out.append((t, dt.date.min)); continue
            if (slo is not None and slo < qlo) or (slo is None and ehi < qlo): out.append((t, slo or dt.date.min))
        elif mode == "after":
            if slo is None and ehi is None: out.append((t, dt.date.min)); continue
            if (shi is not None and shi > qhi) or (not open_end and ehi > qhi) or (open_end and (slo is None or slo <= qhi)): out.append((t, slo or dt.date.min))
    out.sort(key=lambda x: x[1], reverse=(mode == "before"))
    return [t for t, _ in out]

def best_match(ts, q):
    mode = q.get("mode"); a = span(q.get("from")); b = span(q.get("to")) or a
    if not a: return []
    qlo, qhi = a[0], b[1]
    out = []
    for t in ts:
        slo, _, _, ehi, _ = bounds(t["props"])
        if slo is None and ehi is None: continue
        lo, hi = slo or dt.date.min, ehi or dt.date.max
        ov = (min(hi, qhi) - max(lo, qlo)).days + 1
        side = -lo.toordinal() if mode == "before" else lo.toordinal() if mode == "after" else 0
        if ov > 0: out.append((t, (1, ov / ((qhi - qlo).days + 1), side, ov / ((hi - lo).days + 1))))
        elif (mode == "before" and lo < qlo) or (mode == "after" and hi > qhi): out.append((t, (0, 0, side, 0)))
    out.sort(key=lambda x: x[1], reverse=True)
    return [t for t, _ in out]

def fmt(i, t):
    p = t["props"]
    e_ = "present" if p.get("ongoing") else (p.get("end_text") or "not stated")
    ev = f' evidence: "{p["quote"]}"' if p.get("quote") else ""
    return f'[{i}] {p.get("relation")}: {t["object"]} | from {p.get("start_text") or "?"} to {e_} |{ev}'

def record(t, page):
    p = t["props"]
    return dict(text=f'{p.get("relation")}: {t["object"]}', start=p.get("start_text") or None, end=("present" if p.get("ongoing") else p.get("end_text") or None),
                quote=p.get("quote") or "", source_id=page, source_title=title_of(page), source_url="https://en.wikipedia.org/wiki/" + page, published_at=None)

class Pages:
    def __init__(self, pages):
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        self.pages = pages; self.by_title = {title_of(p): p for p in pages}
        self.rer = TextCrossEncoder(CONFIG["rerank_model"]); self.chunks = {}
    def excerpts(self, title, q, budget):
        p = self.by_title.get(title)
        if not p or budget < 60: return []
        if p not in self.chunks: self.chunks[p] = chunk_tokens(self.pages[p], CONFIG["chunk_tokens"], CONFIG["chunk_overlap"])
        cs = self.chunks[p]
        order = np.argsort(-np.array(list(self.rer.rerank(q, cs)))) if len(cs) > 1 else [0]
        out, used = [], 0
        for i in order:
            n = ntok(cs[i]) + 2
            if used + n > budget:
                if budget - used > 60: out.append(clip_tokens(cs[i], budget - used - 2))
                break
            out.append(cs[i]); used += n
        return out

async def graph_context(g, pq, q=None, src=None, mode="D"):
    subj = await resolve(g, pq.get("entity", ""))
    if subj is None: return None, [], "entity_not_found"
    shown, why, parts = [], "source_only", []
    if mode != "E":
        ts = await tenures_of(g, subj)
        rel = pq.get("relation")
        same = [t for t in ts if t["props"].get("relation") == rel]
        if mode in ("F", "Fx"):
            cands = best_match(same or ts, pq); why = "relation_match" if same else "any_relation"
            if not cands: return subj, [], "no_overlap"
        else:
            cands = temporal(same, pq); why = "relation_match"
            if not cands: cands = temporal(ts, pq); why = "any_relation"
        if not cands and mode == "D": return subj, [], "no_overlap"
        if cands:
            order = ", best match for the question date first" if mode in ("F", "Fx") else ""
            head = f"Time-bounded facts about {subj.name} from a knowledge graph{order} (relation: object | period | evidence):"
            lines, used = [head], ntok(head)
            for t in cands:
                ln = fmt(len(lines), t); n = ntok(ln) + 1
                if used + n > CAP: break
                lines.append(ln); shown.append(t); used += n
            parts.append("\n".join(lines))
        else:
            why = "no_overlap"
    if mode in ("Dx", "E", "Fx") and src is not None:
        used = ntok("\n\n".join(parts)) + 20
        ex = src.excerpts(subj.name, q, CAP - used)
        if ex: parts.append(f"Excerpts from the source page of {subj.name}:\n" + "\n---\n".join(ex))
    if not parts: return subj, [], why
    return subj, shown, why, clip_tokens("\n\n".join(parts), CAP)

async def run_graph(rows, pages, glean, graph_name, fresh, modes=("D",)):
    t0 = time.time()
    exts = {e["page"]: e for e in pmap(lambda p: extract(p, pages[p], glean), list(pages))}
    t_ext = time.time() - t0
    os.makedirs(RESULTS, exist_ok=True)
    json.dump({k: dict(parsed=v["parsed"]) for k, v in exts.items() if "parsed" in v}, open(os.path.join(RESULTS, graph_name + ".extractions.json"), "w", encoding="utf-8"), ensure_ascii=False)
    json.dump(pages, open(os.path.join(RESULTS, graph_name + ".pages.json"), "w", encoding="utf-8"), ensure_ascii=False)
    g, spec = await open_graph(graph_name, SCHEMA, fresh=fresh)
    t1 = time.time()
    ing = await ingest(g, pages, exts) if fresh else dict(skipped=True)
    ing.pop("tenure_ids", None)
    t_ing = time.time() - t1
    parsed = pmap(lambda r: llm(PARSE, r["question"], "timeqa_parse", max_tokens=300), rows)
    src = Pages(pages) if set(modes) & {"Dx", "E", "Fx"} else None
    arms = {}
    for mode in modes:
        ctxs = []
        for r, (ptxt, pu) in zip(rows, parsed):
            t2 = time.time()
            try: pq = parse_json(ptxt)
            except Exception: pq = {}
            ctxs.append((pq, await graph_context(g, pq, r["question"], src, mode), time.time() - t2))
        def ans(x):
            r, (pq, res, tr) = x
            if len(res) < 4: return "unanswerable", dict(inp=0, out=0, lat=0)
            txt, u = answer(res[3], r["question"], mode)
            if mode in ("F", "Fx") and is_abstain(txt) and res[1]: return res[1][0]["object"], dict(u, picked="program")
            return txt, u
        answers = pmap(ans, list(zip(rows, ctxs)))
        out = []
        for r, (ptxt, pu), (pq, res, tr), (pred, u) in zip(rows, parsed, ctxs, answers):
            subj, shown, why = res[0], res[1], res[2]
            ctx = res[3] if len(res) > 3 else ""
            page = page_of(r["idx"])
            inp, outp = pu["inp"] + u["inp"], pu["out"] + u["out"]
            out.append(dict(idx=r["idx"], arm=mode, q=r["question"], targets=r["targets"], pred=pred, parse=pq, why=why, ctx_tokens=ntok(ctx) if ctx else 0,
                            gold_in_ctx=any(t and norm(t) in norm(ctx) for t in r["targets"]),
                            path=[dict(subject=dict(id=subj.id, name=subj.name, type=subj.type), tenure=t["id"], relation=t["props"].get("relation"),
                                       object=dict(id=t["object_id"], name=t["object"], type=t["object_type"])) for t in shown] if subj else [],
                            records=[record(t, page) for t in shown],
                            picked=u.get("picked", "llm"), in_tok=inp, out_tok=outp, lat=round(pu["lat"] + tr + u["lat"], 3), cost=cost(inp, outp), **score(pred, r["targets"])))
        arms[mode] = out
    ext_in = sum(e["inp"] for e in exts.values()); ext_out = sum(e["out"] for e in exts.values())
    meta = dict(store=spec, t_extract=round(t_ext, 1), t_ingest=round(t_ing, 1), ingest=ing, extract_in=ext_in, extract_out=ext_out,
                extract_cost=cost(ext_in, ext_out), extract_failures=[[p, e.get("error")] for p, e in exts.items() if "error" in e])
    await g.close()
    return arms, meta

def summarize(name, arms_rows):
    lines = []
    for a, rs in arms_rows.items():
        em = [r["em"] for r in rs]; f = [r["f1"] for r in rs]
        lo, hi = bootstrap_ci(em)
        lines.append(f'{a}: n={len(rs)} EM={np.mean(em):.3f} [{lo:.3f},{hi:.3f}] F1={np.mean(f):.3f} abstain={np.mean([r["abstain"] for r in rs]):.2f} '
                     f'ctx={np.mean([r["ctx_tokens"] for r in rs]):.0f} gold_in_ctx={np.mean([r["gold_in_ctx"] for r in rs]):.2f} '
                     f'p50={pctl([r["lat"] for r in rs], 50):.2f}s $/q={np.mean([r["cost"] for r in rs]):.5f}')
    for g_ in ("D", "Dx", "F", "Fx"):
        if g_ not in arms_rows: continue
        for a in arms_rows:
            if a == g_: continue
            da, ob, p = mcnemar([r["em"] for r in arms_rows[g_]], [r["em"] for r in arms_rows[a]])
            lines.append(f"{g_} vs {a}: only {g_} right {da}, only {a} right {ob}, McNemar p={p:.4f}")
    txt = "\n".join(lines); print(txt)
    open(os.path.join(RESULTS, name + ".summary.txt"), "w").write(txt + "\n")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="dev"); ap.add_argument("--pages", type=int, default=0)
    ap.add_argument("--arms", default="ABCD"); ap.add_argument("--glean", type=int, default=1)
    ap.add_argument("--tag", default=""); ap.add_argument("--reuse-graph", action="store_true")
    ap.add_argument("--graph-arms", default="D"); ap.add_argument("--keep", default="")
    a = ap.parse_args()
    rows, pages = load(a.split, a.pages or None, CFG["dev_seed"])
    name = f"timeqa_{a.split}{a.tag}"
    print(name, "questions", len(rows), "pages", len(pages), flush=True)
    arms_rows = {k: load_rows(f"{name}_{k}") for k in a.keep.split(",") if k}
    text_arms = [x for x in a.arms if x in "ABC"]
    if text_arms:
        r_, build_s = run_text_arms(rows, pages, text_arms); arms_rows.update(r_)
    meta = dict(split=a.split, n=len(rows), pages=len(pages), model=MODEL, ctx_cap=CAP, prompts={k: sha(os.path.join(H, "prompts", k + ".txt")) for k in ("extract", "parse", "glean")})
    if "D" in a.arms:
        modes = [m for m in a.graph_arms.split(",") if m]
        d, gm = asyncio.run(run_graph(rows, pages, bool(a.glean), name, not a.reuse_graph, modes)); arms_rows.update(d); meta["graph"] = gm
        print(json.dumps(gm)[:800])
    for arm, rs in arms_rows.items():
        if arm not in a.keep.split(","): save_rows(f"{name}_{arm}", rs)
    json.dump(meta, open(os.path.join(RESULTS, name + ".meta.json"), "w"), indent=1)
    summarize(name, arms_rows)
    print("spend so far (in, out, $):", spend())

if __name__ == "__main__":
    main()
