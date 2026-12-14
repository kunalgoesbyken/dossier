import asyncio, datetime as dt, json, logging, os, random, threading, time
import httpx
from selfgraph.ids import entity_id
from bench.common import CONFIG, RESULTS, chunk_tokens, ntok
from bench.store import open_graph
from bench.timeqa import run as tq
from bench.mhrag import run as mh
from dossier.checks import BusyError, InputError, check_since, check_text

log = logging.getLogger("dossier")

LIVE_MODEL = os.environ.get("DOSSIER_LIVE_MODEL", "gemini-3.5-flash-lite")
PRICE_IN, PRICE_OUT = 0.10, 0.40
GRAPHS = {"role": os.environ.get("DOSSIER_ROLE_GRAPH", "timeqa_test"), "media": os.environ.get("DOSSIER_MEDIA_GRAPH", "mhrag_test")}

_loop = asyncio.new_event_loop()
threading.Thread(target=_loop.run_forever, daemon=True).start()
def _run(coro): return asyncio.run_coroutine_threadsafe(coro, _loop).result()

_state = {}
_glock = threading.Lock()
_live_n = int(time.time())
_live_lock = threading.Lock()
_live_pages = {}
_live_busy = threading.Lock()

RETRIES = 3
RETRY_STATUS = (429, 500, 502, 503, 504)
STOPS = {"STOP": "end_turn", "MAX_TOKENS": "max_tokens"}
EXTRACT_TIMEOUT = 120
LOOKED_FOR_TIMEOUT = 1.5
MAX_TITLE, MAX_SOURCE = 200, 40000

def gemini(system, user, max_tokens, timeout=30, retries=RETRIES):
    t0 = time.time()
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{LIVE_MODEL}:generateContent"
    headers = {"x-goog-api-key": os.environ["GEMINI_API_KEY"]}
    body = dict(systemInstruction={"parts": [{"text": system}]}, contents=[{"role": "user", "parts": [{"text": user}]}],
                generationConfig={"maxOutputTokens": max_tokens, "temperature": 0})
    for attempt in range(retries + 1):
        try:
            r = httpx.post(url, headers=headers, timeout=timeout, json=body)
        except httpx.TransportError:
            if attempt == retries: raise
        else:
            if r.status_code not in RETRY_STATUS or attempt == retries: break
        time.sleep(2 ** (attempt + 1) + random.random())
    r.raise_for_status(); d = r.json()
    cand = (d.get("candidates") or [{}])[0]
    parts = (cand.get("content") or {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts).strip()
    reason = cand.get("finishReason") or ("BLOCKED" if (d.get("promptFeedback") or {}).get("blockReason") else "")
    u = d.get("usageMetadata", {})
    return text, dict(inp=u.get("promptTokenCount", 0), out=u.get("candidatesTokenCount", 0) + u.get("thoughtsTokenCount", 0),
                      lat=time.time() - t0, stop=STOPS.get(reason, reason.lower() or "no_candidate"), cached=False)

def _live_call(system, user, tag, max_tokens):
    return gemini(system, user, max_tokens, timeout=EXTRACT_TIMEOUT, retries=1)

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

def _enode(e): return {"id": str(e.id), "name": e.name, "type": e.type}

def _verifier(S):
    pages = {}
    def ok(props, page):
        if "quote_ok" in props: return bool(props["quote_ok"])
        q = tq.ws(props.get("quote") or "")
        if not q: return False
        if page not in pages: pages[page] = tq.ws(S["src"].pages.get(page, ""))
        return q in pages[page]
    return ok

def _rec(ok, t, fallback=""):
    page = t["props"].get("page") or fallback
    r = tq.record(t, page)
    r["quote_verified"] = ok(t["props"], page)
    if page.startswith("live-"): r.update(source_url=None, source_title=_live_pages.get(page) or tq.title_of(page.split("-", 2)[-1]), user_submitted=True)
    return r

def _in_body(body, quote): return bool(quote) and tq.ws(quote) in tq.ws(body)

async def _graph_path(g, a, b):
    if not b: return []
    try:
        r = await g.find_path(str(a), str(b), max_depth=4)
    except Exception as e:
        log.warning("find_path failed: %s", e)
        return []
    return [_enode(r.start)] + [_enode(s.entity) for s in r.steps] if r.found else []

async def _looked_for(g, question, pq):
    terms = [x.strip() for x in (pq.get("entity"), pq.get("relation")) if isinstance(x, str) and x.strip()]
    try:
        rep = await asyncio.wait_for(g.check_answerable(question, terms=terms or None), LOOKED_FOR_TIMEOUT)
    except Exception as e:
        log.warning("check_answerable skipped: %r", e)
        return None
    return dict(verdict=rep.verdict, missing=list(rep.missing), terms=[dict(term=x.term, status=x.status) for x in rep.terms])

def _check(text, limit, kind, as_of):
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
            looked = _run(_looked_for(S["role"], question, pq))
            return dict(answer=reason, abstained=True, path=[], graph_path=[], records=[], looked_for=looked, why=res[2], parse=pq,
                        latency_ms=round((time.time() - t0) * 1000), tokens_in=i, tokens_out=o, cost_usd=c, model=LIVE_MODEL)
        subj, shown, why, ctx = res
        ans, au = gemini(tq.ANSWER_SYSTEM, tq.answer_user(ctx, question), 60)
        i, o, c = _usage(pu, au)
        page = S["src"].by_title.get(subj.name)
        path = [{"from": {"id": str(subj.id), "name": subj.name, "type": subj.type}, "rel": t["props"].get("relation"),
                 "to": {"id": str(t["object_id"]), "name": t["object"], "type": t["object_type"]}} for t in shown]
        ok = _verifier(S)
        recs = [_rec(ok, t, page or "") for t in shown]
        gpath = _run(_graph_path(S["role"], subj.id, shown[0]["object_id"])) if shown else []
        ab = tq.is_abstain(ans)
        looked = _run(_looked_for(S["role"], question, pq)) if ab else None
        return dict(answer="The records found do not settle this for that date." if ab else ans, abstained=ab, path=path, graph_path=gpath, records=recs, looked_for=looked, why=why, parse=pq, context_tokens=ntok(ctx),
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
                             quote_verified=_in_body(a["body"], ev.get("quote") or ""), source_id=aid, source_title=a["title"], source_url=a["url"], published_at=a["published_at"][:10], publisher=a["source"]))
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
        if as_of: ts = tq.temporal(ts, {"mode": "point", "from": as_of, "to": None})
        ts.sort(key=lambda t: t["props"].get("start_text") or "9999")
        ok = _verifier(S)
        return dict(entity=_enode(subj), records=[_rec(ok, t) for t in ts])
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
        recs.append(dict(text=G.ex[aid]["parsed"].get("summary") or a["title"], start=a["published_at"][:10], end=None, quote="", quote_verified=False, source_id=aid,
                         source_title=a["title"], source_url=a["url"], published_at=a["published_at"][:10], publisher=a["source"]))
    recs.sort(key=lambda r: r["start"])
    return dict(entity={"id": str(e.id), "name": e.name, "type": e.type}, records=recs)

def _step(name, t0, detail): return dict(name=name, ms=round((time.time() - t0) * 1000), detail=detail)

def _txt(v): return str(v) if v not in (None, "") else None

async def _known(g, ents):
    return [await g.entities.get(entity_id(t, n)) is not None for t, n in ents]

async def _register(src, page, title, text):
    _live_pages[page] = title
    src.pages[page] = text
    src.by_title.setdefault(title, page)
    src.chunks[page] = chunk_tokens(text, CONFIG["chunk_tokens"], CONFIG["chunk_overlap"])
    return len(src.chunks[page])

def add_source(title, text):
    if not _live_busy.acquire(blocking=False): raise BusyError("Another source is being added. Try again in a moment.")
    try:
        return _add_source(title, text)
    finally:
        _live_busy.release()

def _add_source(title, text):
    title = check_text(title, MAX_TITLE, "title")
    title = " ".join(title.replace("_", " ").split())
    if not title: raise InputError("title is too short")
    text = check_text(text, MAX_SOURCE, "text")
    global _live_n
    with _live_lock:
        _live_n += 1; n = _live_n
    S = state(); g = S["role"]; page = title.replace(" ", "_"); live = f"live-{n}-{page}"
    screened_at = dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    steps = []
    t = time.time()
    ex = tq.extract(page, text, False, call=_live_call, levels=1)
    if "parsed" not in ex: raise RuntimeError(ex.get("error") or "extraction failed")
    note = "".join(f"; {m}" for m, k in (("output was cut short", ex.get("error") == "truncated"), ("second pass failed", ex.get("glean_error"))) if k)
    steps.append(_step("extract", t, f"{ex['inp']} tokens in, {ex['out']} tokens out{note}"))
    t = time.time()
    P = ex["parsed"]
    stype = P.get("subject_type") if P.get("subject_type") in tq.TYPES else "Thing"
    facts = tq.clean_facts([f for f in P.get("facts") or [] if isinstance(f, dict)])
    P["facts"] = facts
    rows = []
    for f in facts:
        q = (f.get("quote") or "").strip()
        rows.append(dict(subject=title, relation=f["relation"], object=f["object"].strip(), start=_txt(f.get("start")),
                         end="present" if f.get("ongoing") else _txt(f.get("end")), quote=q, quote_verified=_in_body(text, q)))
    dated = sum(1 for f in facts if f.get("start") or f.get("end"))
    steps.append(_step("parse", t, f"{len(rows)} facts, {dated} dated, {sum(r['quote_verified'] for r in rows)} quotes found word for word on the page"))
    t = time.time()
    ents = list(dict.fromkeys([(stype, title)] + [(f.get("object_type") if f.get("object_type") in tq.TYPES else "Thing", r["object"]) for f, r in zip(facts, rows)]))
    known = _run(_known(g, ents))
    created = list(dict.fromkeys(nm for (_, nm), k in zip(ents, known) if not k))
    matched = list(dict.fromkeys(nm for (_, nm), k in zip(ents, known) if k))
    steps.append(_step("resolve", t, f"{len(created)} new entities, {len(matched)} already in the graph"))
    t = time.time()
    st = _run(tq.ingest(g, {page: text}, {page: ex}, prefix=f"live-{n}-", source=live))
    if st["failed"]: raise RuntimeError(f"write failed: {st['failed'][0][1]}")
    ids = st.get("tenure_ids", [])
    if len(ids) == len(rows):
        for r, tid in zip(rows, ids): r["tenure_id"] = tid
    steps.append(_step("write", t, f"{len(ids)} tenures, {2 * len(ids)} relations"))
    t = time.time()
    chunks = _run(_register(S["src"], live, title, text))
    steps.append(_step("index", t, f"{chunks} excerpt chunks ready for answers"))
    i, o, c = _usage(dict(inp=ex["inp"], out=ex["out"]))
    return dict(source_id=live, screened_at=screened_at, steps=steps, facts=rows, entities=dict(created=created, matched=matched),
                written=dict(tenures=len(ids), relations=2 * len(ids)), tokens_in=i, tokens_out=o, cost_usd=c, model=LIVE_MODEL)

async def _tenure(g, tid):
    te = await g.entities.get(tid)
    if te is None: return None
    nb = await g.neighbors(tid, depth=1, direction="out", limit=50)
    ents = {x.entity.id: x.entity for x in nb.neighbors}
    oid = next((x.to_entity for x in nb.relations if x.type == "OBJECT" and x.from_entity == tid), None)
    oe = ents.get(oid)
    return dict(id=tid, props=te.properties, object=oe.name if oe else "?", object_id=oid, object_type=oe.type if oe else "Thing")

async def _changes(S, name, since):
    g = S["role"]
    subj = await tq.resolve(g, name)
    if subj is None: raise LookupError(name)
    d = await g.diff(since, entity=subj.id)
    cur = {t["id"]: t for t in await tq.tenures_of(g, subj)}
    ok = _verifier(S)
    out = {}
    for key, rels in (("added", d.relations_added), ("revised", d.relations_revised), ("retired", d.relations_retired)):
        recs = []
        for r in rels:
            if r.type != "SUBJECT" or r.from_entity != subj.id: continue
            t = cur.get(r.to_entity) or await _tenure(g, r.to_entity)
            if t is None: continue
            at = (r.invalidated_at or r.created_at) if key == "retired" else r.created_at
            recs.append(dict(_rec(ok, t), tenure_id=str(r.to_entity), changed_at=at.isoformat()))
        recs.sort(key=lambda x: x["changed_at"])
        out[key] = recs
    return dict(entity=_enode(subj), since=since, until=d.until.isoformat(), **out)

def changes(name, since):
    name = check_text(name, 200, "name")
    since = check_since(since)
    S = state()
    return _run(_changes(S, name, since))

def examples(kind):
    p = os.path.join(RESULTS, "examples.json")
    if os.path.exists(p): return json.load(open(p)).get(kind, [])
    return []

def stats():
    p = os.path.join(RESULTS, "stats.json")
    return json.load(open(p)) if os.path.exists(p) else dict(benchmarks=[], updated=None)
