import asyncio, json, os, threading, time
import httpx
from bench.common import RESULTS, ntok
from bench.store import open_graph
from bench.timeqa import run as tq
from bench.mhrag import run as mh

LIVE_MODEL = os.environ.get("DOSSIER_LIVE_MODEL", "gemini-3.5-flash-lite")
PRICE_IN, PRICE_OUT = 0.10, 0.40
GRAPHS = {"role": os.environ.get("DOSSIER_ROLE_GRAPH", "timeqa_test"), "media": os.environ.get("DOSSIER_MEDIA_GRAPH", "mhrag_test")}

_loop = asyncio.new_event_loop()
threading.Thread(target=_loop.run_forever, daemon=True).start()
def _run(coro): return asyncio.run_coroutine_threadsafe(coro, _loop).result()

_state = {}
_glock = threading.Lock()

def gemini(system, user, max_tokens):
    t0 = time.time()
    r = httpx.post(f"https://generativelanguage.googleapis.com/v1beta/models/{LIVE_MODEL}:generateContent",
                   headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]}, timeout=30,
                   json=dict(systemInstruction={"parts": [{"text": system}]}, contents=[{"role": "user", "parts": [{"text": user}]}],
                             generationConfig={"maxOutputTokens": max_tokens, "temperature": 0}))
    r.raise_for_status(); d = r.json()
    text = "".join(p.get("text", "") for p in d["candidates"][0]["content"]["parts"]).strip()
    u = d.get("usageMetadata", {})
    return text, dict(inp=u.get("promptTokenCount", 0), out=u.get("candidatesTokenCount", 0), lat=time.time() - t0)

async def _open():
    from fastembed import TextEmbedding
    g_role, _ = await open_graph(GRAPHS["role"], tq.SCHEMA)
    g_media, _ = await open_graph(GRAPHS["media"], mh.SCHEMA)
    rows, arts = mh.load("all")
    ex = {}
    exf = os.path.join(RESULTS, GRAPHS["media"] + ".extractions.json")
    if os.path.exists(exf): ex = json.load(open(exf, encoding="utf-8"))
    G = mh.Graph(g_media, [a for a in arts if a["aid"] in ex], ex, TextEmbedding(mh.CONFIG["embed_model"]))
    pf = os.path.join(RESULTS, GRAPHS["role"] + ".pages.json")
    src = tq.Pages(json.load(open(pf, encoding="utf-8")) if os.path.exists(pf) else {})
    return dict(role=g_role, media=G, src=src)

def state():
    with _glock:
        if not _state: _state.update(_run(_open()))
    return _state

def _usage(*us):
    i = sum(u["inp"] for u in us); o = sum(u["out"] for u in us)
    return i, o, i * PRICE_IN / 1e6 + o * PRICE_OUT / 1e6

def _node(e): return {"id": str(e["id"]), "name": e["name"], "type": e["type"]}

def _check(text, limit, kind, as_of):
    import datetime as dt
    if not isinstance(text, str) or not text.strip() or len(text) > limit: raise ValueError("bad text")
    if kind not in ("role", "media"): raise ValueError("bad kind")
    if as_of: dt.date.fromisoformat(as_of)

def ask(question, kind, as_of=None):
    _check(question, 1000, kind, as_of)
    t0 = time.time(); S = state()
    if kind == "role":
        ptxt, pu = gemini(tq.PARSE, question, 300)
        try: pq = tq.parse_json(ptxt)
        except Exception: pq = {}
        if as_of: pq.update(mode="point", **{"from": as_of, "to": None})
        res = _run(tq.graph_context(S["role"], pq, question, S["src"], "Dx"))
        if len(res) < 4:
            i, o, c = _usage(pu)
            reason = {"entity_not_found": "No one by that name is in the graph.", "no_overlap": "The graph has no record that covers that date."}.get(res[2], "The graph has no record that answers this.")
            return dict(answer=reason, abstained=True, path=[], records=[], why=res[2], parse=pq,
                        latency_ms=round((time.time() - t0) * 1000), tokens_in=i, tokens_out=o, cost_usd=c, model=LIVE_MODEL)
        subj, shown, why, ctx = res
        ans, au = gemini(tq.ANSWER_SYSTEM, tq.answer_user(ctx, question), 60)
        i, o, c = _usage(pu, au)
        page = S["src"].by_title.get(subj.name)
        path = [{"from": {"id": str(subj.id), "name": subj.name, "type": subj.type}, "rel": t["props"].get("relation"),
                 "to": {"id": str(t["object_id"]), "name": t["object"], "type": t["object_type"]}} for t in shown]
        recs = [tq.record(t, t["props"].get("page") or page or "") for t in shown]
        ab = tq.is_abstain(ans)
        return dict(answer="The records found do not settle this for that date." if ab else ans, abstained=ab, path=path, records=recs, why=why, parse=pq, context_tokens=ntok(ctx),
                    latency_ms=round((time.time() - t0) * 1000), tokens_in=i, tokens_out=o, cost_usd=c, model=LIVE_MODEL)
    ptxt, pu = gemini(mh.PARSE, question, 300)
    try: pq = mh.parse_json(ptxt)
    except Exception: pq = {}
    ctx, sel, why, reason = _run(S["media"].context(question, pq, mh.CFG["ctx_cap"], known_by=as_of))
    if ctx is None:
        i, o, c = _usage(pu)
        return dict(answer="Not enough evidence in the graph.", abstained=True, path=[], records=[], why=reason, parse=pq,
                    latency_ms=round((time.time() - t0) * 1000), tokens_in=i, tokens_out=o, cost_usd=c, model=LIVE_MODEL)
    ans, au = gemini(mh.ANSWER_SYSTEM, mh.answer_user(ctx, question), 40)
    i, o, c = _usage(pu, au)
    G = S["media"]; path, recs = [], []
    for aid, w in why:
        a = G.A[aid]
        for rel, e in w:
            path.append({"from": {"id": aid, "name": a["title"], "type": "Article"}, "rel": rel, "to": {"id": str(e.id), "name": e.name, "type": e.type}})
        evs = [G.ev_rows[k][2] for k in G.ev_by.get(aid, [])][:2]
        for ev in evs or [{"text": G.ex[aid]["parsed"].get("summary") or a["title"], "quote": "", "date": None}]:
            recs.append(dict(text=ev.get("text", ""), start=ev.get("date") or a["published_at"][:10], end=None, quote=ev.get("quote") or "",
                             source_id=aid, source_title=a["title"], source_url=a["url"], published_at=a["published_at"][:10], publisher=a["source"]))
    ab = mh.is_abstain(ans)
    return dict(answer="The articles found do not settle this." if ab else ans, abstained=ab, path=path, records=recs, why=reason, parse=pq, context_tokens=ntok(ctx),
                latency_ms=round((time.time() - t0) * 1000), tokens_in=i, tokens_out=o, cost_usd=c, model=LIVE_MODEL)

def entity(name, kind, as_of=None):
    _check(name, 200, kind, as_of)
    S = state()
    if kind == "role":
        subj = _run(tq.resolve(S["role"], name))
        if subj is None: raise LookupError(name)
        ts = _run(tq.tenures_of(S["role"], subj))
        ts.sort(key=lambda t: t["props"].get("start_text") or "9999")
        return dict(entity={"id": str(subj.id), "name": subj.name, "type": subj.type}, records=[tq.record(t, t["props"].get("page") or "") for t in ts])
    G = S["media"]
    e = _run(G.find(name))
    if e is None: raise LookupError(name)
    arts = _run(G.via(e.id, "MENTIONS"))
    recs = []
    for a_ in arts:
        aid = G.title2aid.get(a_.name)
        if not aid: continue
        a = G.A[aid]
        if as_of and a["published_at"][:10] > as_of: continue
        recs.append(dict(text=G.ex[aid]["parsed"].get("summary") or a["title"], start=a["published_at"][:10], end=None, quote="", source_id=aid,
                         source_title=a["title"], source_url=a["url"], published_at=a["published_at"][:10], publisher=a["source"]))
    recs.sort(key=lambda r: r["start"])
    return dict(entity={"id": str(e.id), "name": e.name, "type": e.type}, records=recs)

def examples(kind):
    p = os.path.join(RESULTS, "examples.json")
    if os.path.exists(p): return json.load(open(p)).get(kind, [])
    return []

def stats():
    p = os.path.join(RESULTS, "stats.json")
    return json.load(open(p)) if os.path.exists(p) else dict(benchmarks=[], updated=None)
