import argparse, asyncio, collections, datetime as dt, json, math, os, re, string, time
import numpy as np
from bench.common import *
from bench.store import open_graph
from selfgraph.ids import entity_id

H = os.path.dirname(os.path.abspath(__file__))
CFG = CONFIG["mhrag"]
BODY_CAP = CFG["body_cap_chars"]
def prompt(n): return open(os.path.join(H, "prompts", n + ".txt"), encoding="utf-8").read().replace("\r\n", "\n")
EXTRACT, PARSE = prompt("extract"), prompt("parse")
SCHEMA = json.load(open(os.path.join(H, "schema.json")))
DEBUG_IDS = set(json.load(open(os.path.join(H, "debug_ids.json"))))
ABSTAIN = "Insufficient information."
ANSWER_SYSTEM = ("Answer the question using only the context, which consists of news article excerpts. "
                 "Reply with just the short answer: Yes or No for yes/no questions, Before or After for ordering questions, "
                 "otherwise a name or short phrase. No explanation. "
                 "If the context does not contain enough information to answer, reply exactly: Insufficient information.")
def answer_user(ctx, q): return f"Context:\n{ctx}\n\nQuestion: {q}\nAnswer:"
TYPES = ("Person", "Org", "Place", "Product", "Other")

def load(which, n=None, seed=20261214):
    qs = json.load(open(os.path.join(DATA, "mhrag", "MultiHopRAG.json"), encoding="utf-8"))
    corpus = json.load(open(os.path.join(DATA, "mhrag", "corpus.json"), encoding="utf-8"))
    arts = [dict(a, aid=f"a{i:03d}") for i, a in enumerate(sorted(corpus, key=lambda a: a["url"]))]
    rows = [dict(qid=i, type=x["question_type"].replace("_query", ""), q=x["query"], gold=x["answer"], evidence_urls=[e["url"] for e in x["evidence_list"]]) for i, x in enumerate(qs)]
    if which == "debug": rows = [r for r in rows if r["qid"] in DEBUG_IDS]
    elif which == "test": rows = [r for r in rows if r["qid"] not in DEBUG_IDS]
    if n: rows = seeded_sample(rows, n, seed)
    return rows, arts

def norm(s):
    s = s.lower()
    s = "".join(ch for ch in s if ch not in set(string.punctuation))
    s = re.sub(r"\b(a|an|the)\b", " ", s)
    return " ".join(s.split())

YES_STRICT = {"yes", "true"}; NO_STRICT = {"no", "false"}
def canon(s):
    n = norm(s)
    return "yes" if n in YES_STRICT else "no" if n in NO_STRICT else n
def is_abstain(p): return "insufficient information" in norm(p)

def score(pred, gold):
    ab = is_abstain(pred)
    if norm(gold) == "insufficient information": return dict(em=float(ab), lenient=float(ab), abstain=float(ab))
    if ab: return dict(em=0.0, lenient=0.0, abstain=1.0)
    s = float(canon(pred) == canon(gold))
    lenient = float(norm(gold) in norm(pred)) if norm(gold) else 0.0
    return dict(em=s, lenient=max(s, lenient), abstain=0.0)

class Index:
    def __init__(self, arts):
        from fastembed import TextEmbedding
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        from rank_bm25 import BM25Okapi
        t0 = time.time()
        self.emb = TextEmbedding(CONFIG["embed_model"])
        self.chunks = [(a, c) for a in arts for c in chunk_tokens(a["title"] + "\n" + a["body"], CONFIG["chunk_tokens"], CONFIG["chunk_overlap"])]
        self.plain = [c for _, c in self.chunks]
        self.pref = [f'{a["title"]} | {a["source"]} | {a["published_at"][:10]}\n{c}' for a, c in self.chunks]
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
    @staticmethod
    def fill(texts, cap):
        out, used = [], 0
        for c in texts:
            n = ntok(c) + 2
            if used + n <= cap: out.append(c); used += n
            else:
                if cap - used > 60: out.append(clip_tokens(c, cap - used - 2))
                break
        return clip_tokens("\n---\n".join(out), cap)
    def A(self, q, cap):
        order = np.argsort(-(self.EA @ self.qvec(q)))[:30]
        return self.fill([self.plain[i] for i in order], cap), [self.chunks[i][0]["aid"] for i in order]
    def B(self, q, cap):
        dense = list(np.argsort(-(self.EB @ self.qvec(q)))[:30])
        sparse = list(np.argsort(-self.bm.get_scores(self.tok(q)))[:30])
        rrf = {}
        for lst in (dense, sparse):
            for r, i in enumerate(lst): rrf[i] = rrf.get(i, 0) + 1 / (61 + r)
        cand = [i for i, _ in sorted(rrf.items(), key=lambda x: -x[1])[:30]]
        sc = list(self.rer.rerank(q, [self.pref[i] for i in cand]))
        order = [cand[j] for j in np.argsort(-np.array(sc))]
        return self.fill([self.pref[i] for i in order], cap), [self.chunks[i][0]["aid"] for i in order]

ARM_SPEC = {"A": ("A", 1500), "B": ("B", 1500), "B4k": ("B", 4000)}

def row_out(r, arm, pred, ctx, u, extra_lat, url2aid, src):
    gold = {url2aid[x] for x in r["evidence_urls"] if x in url2aid}
    return dict(qid=r["qid"], type=r["type"], arm=arm, q=r["q"], gold=r["gold"], pred=pred, ctx_tokens=ntok(ctx) if ctx else 0,
                evidence_recall=(len(gold & set(src)) / len(gold)) if gold else None,
                in_tok=u["inp"], out_tok=u["out"], lat=round(extra_lat + u["lat"], 3), cost=cost(u["inp"], u["out"]), **score(pred, r["gold"]))

def run_text_arms(rows, arts, arms):
    idx = Index(arts)
    url2aid = {a["url"]: a["aid"] for a in arts}
    out = {}
    for arm in arms:
        kind, cap = ARM_SPEC[arm]
        ctxs = []
        for r in rows:
            t0 = time.time(); ctx, src = getattr(idx, kind)(r["q"], cap); ctxs.append((ctx, src, time.time() - t0))
        res = pmap(lambda x: llm(ANSWER_SYSTEM, answer_user(x[1][0], x[0]["q"]), "mhrag_ans_" + arm, max_tokens=40), list(zip(rows, ctxs)))
        sel = lambda src: list(dict.fromkeys(src))[:6]
        out[arm] = [row_out(r, arm, p, c, u, tr, url2aid, sel(s)) for r, (c, s, tr), (p, u) in zip(rows, ctxs, res)]
        print(arm, "done", flush=True)
    return out, idx.build_s

def parse_json(txt):
    m = re.search(r"\{.*\}", txt, re.S)
    return json.loads(m.group(0))

def extract(a, call=None):
    call = call or llm
    out = dict(aid=a["aid"], inp=0, out=0)
    def run(chunk, level):
        user = f"Article title: {a['title']}\nPublisher: {a['source']}\nPublished: {a['published_at'][:10]}\n\nText:\n{chunk}"
        t, u = call(EXTRACT, user, "mhrag_extract", max_tokens=3000)
        out["inp"] += u["inp"]; out["out"] += u["out"]
        try: P = parse_json(t)
        except Exception:
            if not level: raise
            P = None
        if P is None or u["stop"] == "max_tokens":
            if level:
                x, y = halve(chunk)
                return merge_parsed(run(x, level - 1), run(y, level - 1))
            out["error"] = "truncated"
        return P
    try:
        out["parsed"] = run(clip_tokens(a["body"], BODY_CAP), 2)
    except Exception as e:
        out["error"] = f"{type(e).__name__}: {str(e)[:120]}"
    return out

def ws(s): return " ".join(s.split())
def pdate(s):
    m = re.match(r"^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?", str(s or ""))
    if not m: return None
    try: return dt.date(int(m[1]), int(m[2] or 1), int(m[3] or 1))
    except ValueError: return None
def pred_type(a):
    s = re.sub(r"[^A-Za-z0-9]+", "_", (a or "").upper()).strip("_")
    return "_".join(s.split("_")[:4])[:40] or None

async def ingest(g, arts, ex):
    A = {a["aid"]: a for a in arts}
    votes = collections.defaultdict(collections.Counter)
    for d in ex.values():
        for e in (d.get("parsed") or {}).get("entities", []):
            if isinstance(e, dict) and e.get("name"): votes[e["name"].strip().lower()][e.get("type") if e.get("type") in TYPES else "Other"] += 1
    etype = {k: v.most_common(1)[0][0] for k, v in votes.items()}
    st = dict(articles=0, failed=[], entities=0, events=0, relations=0, quote_missing=0, bad_dates=0)
    for aid, d in ex.items():
        a = A[aid]
        if "parsed" not in d:
            st["failed"].append([aid, d.get("error")]); continue
        P = d["parsed"]; pub = a["published_at"][:10]; body = ws(a["body"])
        art_id = entity_id("Article", a["title"]); src_id = entity_id("Publisher", a["source"])
        ents = [dict(type="Article", name=a["title"], properties=dict(title=a["title"], published_at=a["published_at"], source=a["source"],
                     author=a.get("author") or "", category=a.get("category") or "", url=a["url"], summary=P.get("summary") or "")),
                dict(type="Publisher", name=a["source"])]
        rels = [dict(from_entity=art_id, type="PUBLISHED_BY", to_entity=src_id, event_time=pub)]
        local = {}
        for e in P.get("entities", []):
            if not isinstance(e, dict) or not (e.get("name") or "").strip(): continue
            nm = e["name"].strip(); t = etype.get(nm.lower(), "Other")
            al = [x for x in (e.get("aliases") or []) if isinstance(x, str) and x.strip()]
            ents.append(dict(type=t, name=nm, aliases=al)); eid = entity_id(t, nm)
            local[nm.lower()] = eid
            for x in al: local.setdefault(x.strip().lower(), eid)
            rels.append(dict(from_entity=art_id, type="MENTIONS", to_entity=eid, event_time=pub)); st["entities"] += 1
        for n, ev in enumerate(P.get("events", [])):
            if not isinstance(ev, dict) or not (ev.get("text") or "").strip(): continue
            q = (ev.get("quote") or "").strip(); qok = bool(q) and ws(q) in body
            if q and not qok: st["quote_missing"] += 1
            d_ = pdate(ev.get("date"))
            if ev.get("date") and not d_: st["bad_dates"] += 1
            et = (d_ or pdate(pub)).isoformat()
            evid = entity_id("Event", f"{aid} event {n + 1:02d}")
            ents.append(dict(type="Event", name=f"{aid} event {n + 1:02d}", properties=dict(text=ev["text"].strip(), date=ev.get("date") or "", quote=q, article=aid)))
            evd = [dict(quote=q)] if qok else None
            def R(f, t, ty):
                r = dict(from_entity=f, type=ty, to_entity=t, event_time=et)
                if evd: r["evidence"] = evd
                return r
            rels.append(R(art_id, evid, "REPORTS"))
            act = local.get((ev.get("actor") or "").strip().lower()); tgt = local.get((ev.get("target") or "").strip().lower())
            if act: rels.append(R(evid, act, "ACTOR"))
            if tgt: rels.append(R(evid, tgt, "TARGET"))
            pt = pred_type(ev.get("action"))
            if act and tgt and act != tgt and pt: rels.append(R(act, tgt, pt))
            st["events"] += 1
        try:
            await g.insert.text(a["body"], source_id=aid, event_time=pub, facts=dict(entities=ents, relations=rels))
            st["articles"] += 1; st["relations"] += len(rels)
        except Exception as e:
            st["failed"].append([aid, f"insert: {type(e).__name__}: {str(e)[:120]}"])
    return st

def toks(s): return set(re.findall(r"\w+", s.lower())) - {"the", "a", "an", "of", "and", "inc", "corp", "co", "ltd"}

class Graph:
    def __init__(self, g, arts, ex, emb):
        self.g, self.ex, self.emb = g, ex, emb
        self.A = {a["aid"]: a for a in arts}; self.title2aid = {a["title"]: a["aid"] for a in arts}
        self.cache = {}
        self.ev_rows = [(aid, n, ev) for aid, d in ex.items() if "parsed" in d for n, ev in enumerate(d["parsed"].get("events", [])) if isinstance(ev, dict) and (ev.get("text") or "").strip()]
        self.EV = self.embed([r[2]["text"] for r in self.ev_rows])
        self.ev_by = collections.defaultdict(list)
        for i, (aid, _, _) in enumerate(self.ev_rows): self.ev_by[aid].append(i)
        self.ar_ids = [a["aid"] for a in arts if "parsed" in ex.get(a["aid"], {})]
        self.ART = self.embed([self.A[x]["title"] + ". " + (ex[x]["parsed"].get("summary") or "") for x in self.ar_ids])
        self.art_idx = {x: i for i, x in enumerate(self.ar_ids)}
    def embed(self, xs):
        if not xs: return np.zeros((0, 384))
        e = np.array(list(self.emb.embed(xs, batch_size=64)))
        return e / np.linalg.norm(e, axis=1, keepdims=True)
    def qvec(self, q):
        v = np.array(list(self.emb.embed(["Represent this sentence for searching relevant passages: " + q])))[0]
        return v / np.linalg.norm(v)
    async def find(self, name, types=TYPES):
        for fz in (False, True):
            try: m = await self.g.entities.find(name, fuzzy=fz)
            except Exception: m = []
            items = [x for x in getattr(m, "items", m) if x.entity.type in types]
            if items: return items[0].entity
        try: s = await self.g.search(name, kinds=["entity"], types=list(types), k=3)
        except Exception: return None
        qt = toks(name)
        for h in s.hits:
            if h.entity and qt and (toks(h.entity.name) <= qt or qt <= toks(h.entity.name)): return h.entity
        return None
    async def via(self, eid, rel, **win):
        k = (eid, rel, tuple(sorted(win.items())))
        if k not in self.cache:
            nb = await self.g.neighbors(eid, depth=1, direction="in", types=[rel], limit=1000, **win)
            self.cache[k] = [n.entity for n in nb.neighbors if n.entity.type == "Article"]
        return self.cache[k]
    async def context(self, q, pq, cap, known_by=None):
        ents, pubs = [], []
        for nm in (pq.get("entities") or [])[:6]:
            e = await self.find(str(nm))
            if e and e.id not in [x.id for x in ents]: ents.append(e)
        for nm in (pq.get("publishers") or [])[:4]:
            e = await self.find(str(nm), types=("Publisher",))
            if e and e.id not in [x.id for x in pubs]: pubs.append(e)
        if not ents and not pubs: return None, [], [], "nothing_resolved"
        dates = [d for d in (pdate(x) for x in (pq.get("dates") or [])) if d]
        qv = self.qvec(q)
        sc = collections.defaultdict(float); why = collections.defaultdict(list)
        for e in ents:
            la = await self.via(e.id, "MENTIONS"); w = 1.0 / (1.0 + math.log(max(len(la), 1)))
            for a_ in la:
                aid = self.title2aid.get(a_.name)
                if aid: sc[aid] += 2.0 * w; why[aid].append(("MENTIONS", e))
        pub_arts, win_hits = {}, collections.defaultdict(set)
        for s in pubs:
            pub_arts[s.id] = {self.title2aid.get(a_.name) for a_ in await self.via(s.id, "PUBLISHED_BY")} - {None}
            for aid in pub_arts[s.id]: sc[aid] += 1.0; why[aid].append(("PUBLISHED_BY", s))
            for d_ in dates:
                for a_ in await self.via(s.id, "PUBLISHED_BY", valid_from=(d_ - dt.timedelta(days=1)).isoformat(), valid_to=(d_ + dt.timedelta(days=2)).isoformat(), valid_mode="starts"):
                    aid = self.title2aid.get(a_.name)
                    if aid: sc[aid] += 1.5; win_hits[d_].add(aid)
        for aid in list(sc):
            if known_by and self.A[aid]["published_at"][:10] > known_by: del sc[aid]; continue
            if aid in self.art_idx: sc[aid] += 1.5 * float(self.ART[self.art_idx[aid]] @ qv)
        if not sc: return None, [], [], "nothing_known"
        ranked = sorted(sc, key=lambda x: -sc[x]); sel = []
        for d_ in dates:
            c = [x for x in win_hits.get(d_, []) if x not in sel and x in sc]
            if c: sel.append(max(c, key=lambda x: sc[x]))
        for s in pubs:
            if not any(x in pub_arts[s.id] for x in sel):
                sel += [x for x in ranked if x in pub_arts[s.id] and x not in sel][:1]
        for x in ranked:
            if len(sel) >= 4: break
            if x not in sel and sc[x] >= 0.5 * sc[ranked[0]]: sel.append(x)
        sel = sorted(sel[:5], key=lambda x: self.A[x]["published_at"])
        return self.build(sel, qv, cap), sel, [(x, why[x]) for x in sel], "ok"
    def build(self, sel, qv, cap):
        per = (cap - 60) // max(len(sel), 1); parts = []
        for i, aid in enumerate(sel):
            a = self.A[aid]; P = self.ex[aid]["parsed"]
            head = f'[{i + 1}] "{a["title"]}" | {a["source"]} | published {a["published_at"][:10]}\nSummary: {P.get("summary") or ""}'
            used = ntok(head) + 2; lines = []
            idxs = self.ev_by.get(aid, [])
            if idxs:
                order = [idxs[j] for j in np.argsort(-(self.EV[idxs] @ qv))]
                for rank, k in enumerate(order):
                    ev = self.ev_rows[k][2]
                    ln = f'- {("(" + str(ev["date"]) + ") ") if ev.get("date") else ""}{ev["text"].strip()}'
                    if rank < 2 and ev.get("quote"): ln += f' "{ev["quote"].strip()}"'
                    n = ntok(ln) + 1
                    if used + n > per: continue
                    lines.append(ln); used += n
            parts.append(head + ("\n" + "\n".join(lines) if lines else ""))
        return clip_tokens("Articles from the knowledge graph, oldest first (publication date is when the article came out):\n" + "\n".join(parts), cap)

async def run_graph(rows, arts, graph_name, fresh, cap):
    from fastembed import TextEmbedding
    t0 = time.time()
    ex = {e["aid"]: e for e in pmap(extract, arts)}
    t_ext = time.time() - t0
    os.makedirs(RESULTS, exist_ok=True)
    json.dump({k: dict(parsed=v["parsed"]) for k, v in ex.items() if "parsed" in v}, open(os.path.join(RESULTS, graph_name + ".extractions.json"), "w", encoding="utf-8"), ensure_ascii=False)
    g, spec = await open_graph(graph_name, SCHEMA, fresh=fresh)
    t1 = time.time(); ing = await ingest(g, arts, ex) if fresh else dict(skipped=True); t_ing = time.time() - t1
    G = Graph(g, arts, ex, TextEmbedding(CONFIG["embed_model"]))
    url2aid = {a["url"]: a["aid"] for a in arts}
    parsed = pmap(lambda r: llm(PARSE, r["q"], "mhrag_parse", max_tokens=300), rows)
    ctxs = []
    for r, (pt, pu) in zip(rows, parsed):
        t2 = time.time()
        try: pq = parse_json(pt)
        except Exception: pq = {}
        ctxs.append((pq, await G.context(r["q"], pq, cap), time.time() - t2))
    def ans(x):
        r, (pq, res, tr) = x
        if res[0] is None: return ABSTAIN, dict(inp=0, out=0, lat=0)
        return llm(ANSWER_SYSTEM, answer_user(res[0], r["q"]), "mhrag_ans_D", max_tokens=40)
    answers = pmap(ans, list(zip(rows, ctxs)))
    out = []
    for r, (pt, pu), (pq, (ctx, sel, why, reason), tr), (pred, u) in zip(rows, parsed, ctxs, answers):
        uu = dict(inp=pu["inp"] + u["inp"], out=pu["out"] + u["out"], lat=pu["lat"] + u["lat"])
        o = row_out(r, "D", pred, ctx, uu, tr, url2aid, sel)
        o.update(parse=pq, reason=reason, selected=[dict(aid=x, title=G.A[x]["title"], source=G.A[x]["source"], published_at=G.A[x]["published_at"][:10], url=G.A[x]["url"],
                                                         via=[[rel, e.name, e.type] for rel, e in w]) for x, w in why])
        out.append(o)
    ei = sum(e["inp"] for e in ex.values()); eo = sum(e["out"] for e in ex.values())
    meta = dict(store=spec, t_extract=round(t_ext, 1), t_ingest=round(t_ing, 1), ingest=ing, extract_in=ei, extract_out=eo, extract_cost=cost(ei, eo),
                extract_failures=[[k, e.get("error")] for k, e in ex.items() if "error" in e])
    await g.close()
    return out, meta

def summarize(name, arms_rows):
    lines = []
    for a, rs in arms_rows.items():
        em = [r["em"] for r in rs]; lo, hi = bootstrap_ci(em)
        bt = {t: np.mean([r["em"] for r in rs if r["type"] == t]) for t in ("inference", "comparison", "temporal", "null")}
        lines.append(f'{a}: n={len(rs)} acc={np.mean(em):.3f} [{lo:.3f},{hi:.3f}] lenient={np.mean([r["lenient"] for r in rs]):.3f} '
                     + " ".join(f"{t}={v:.3f}" for t, v in bt.items())
                     + f' abstain={np.mean([r["abstain"] for r in rs]):.2f} ctx={np.mean([r["ctx_tokens"] for r in rs]):.0f} p50={pctl([r["lat"] for r in rs], 50):.2f}s $/q={np.mean([r["cost"] for r in rs]):.5f}')
    if "D" in arms_rows:
        for a in arms_rows:
            if a == "D": continue
            da, ob, p = mcnemar([r["em"] for r in arms_rows["D"]], [r["em"] for r in arms_rows[a]])
            lines.append(f"D vs {a}: only D right {da}, only {a} right {ob}, McNemar p={p:.4f}")
    txt = "\n".join(lines); print(txt)
    open(os.path.join(RESULTS, name + ".summary.txt"), "w").write(txt + "\n")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--set", default="debug"); ap.add_argument("--n", type=int, default=0)
    ap.add_argument("--arms", default="A,B,B4k,D"); ap.add_argument("--tag", default=""); ap.add_argument("--reuse-graph", action="store_true")
    a = ap.parse_args()
    rows, arts = load(a.set, a.n or None)
    arms = a.arms.split(",")
    name = f"mhrag_{a.set}{a.tag}"
    print(name, "questions", len(rows), "articles", len(arts), flush=True)
    arms_rows = {}
    text = [x for x in arms if x != "D"]
    if text: r_, _ = run_text_arms(rows, arts, text); arms_rows.update(r_)
    meta = dict(set=a.set, n=len(rows), articles=len(arts), model=MODEL, prompts={k: sha(os.path.join(H, "prompts", k + ".txt")) for k in ("extract", "parse")})
    if "D" in arms:
        d, gm = asyncio.run(run_graph(rows, arts, name, not a.reuse_graph, CFG["ctx_cap"])); arms_rows["D"] = d; meta["graph"] = gm
        print(json.dumps(gm)[:800])
    for arm, rs in arms_rows.items(): save_rows(f"{name}_{arm}", rs)
    json.dump(meta, open(os.path.join(RESULTS, name + ".meta.json"), "w"), indent=1)
    summarize(name, arms_rows)
    print("spend so far (in, out, $):", spend())

if __name__ == "__main__":
    main()
