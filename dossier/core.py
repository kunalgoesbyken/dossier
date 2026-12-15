import asyncio
import collections
import copy
import ctypes
import datetime as dt
import gc
import hashlib
import json
import logging
import os
import random
import threading
import time
from contextlib import contextmanager

import httpx
from selfgraph.ids import entity_id

from bench import common
from bench.common import CONFIG, RESULTS, chunk_tokens, ntok
from bench.mhrag import run as mh
from bench.timeqa import run as tq
from dossier import wikipedia
from dossier.checks import MAX_NAME, MAX_QUESTION, MAX_SOURCE, MAX_TITLE, BusyError, InputError, check_date, check_since, check_text, need_date, parse_moment, same_name
from dossier.store import open_graph

log = logging.getLogger("dossier")

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXT_MEM_MAX = 64
_ext_mem = collections.OrderedDict()
_ext_lock = threading.Lock()
SEED_DIR = os.path.join(APP_DIR, "data", "sample_case", "extractions")

LIVE_MODEL = os.environ.get("DOSSIER_LIVE_MODEL", "gemini-3.5-flash-lite")
FALLBACK_MODEL = os.environ.get("DOSSIER_FALLBACK_MODEL", "gemini-3.5-flash")
ANTHROPIC_MODEL = os.environ.get("DOSSIER_ANTHROPIC_MODEL", "claude-haiku-5-5")
PRICE_IN, PRICE_OUT = 0.10, 0.40
GRAPHS = {"role": os.environ.get("DOSSIER_ROLE_GRAPH", "timeqa_test"), "media": os.environ.get("DOSSIER_MEDIA_GRAPH", "mhrag_test"), "cases": os.environ.get("DOSSIER_CASE_GRAPH", "dossier_cases")}
MEDIA_OFF = os.environ.get("DOSSIER_MEDIA_OFF", "")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent"
RETRIES = 3
RETRY_STATUS = {429, 500, 502, 503, 504}
STOPS = {"STOP": "end_turn", "MAX_TOKENS": "max_tokens"}
EXTRACT_TIMEOUT = 120
KINDS = ("role", "media")
WIKI_TAG = "w"
CASE_TAG = "c"
SCREEN_WAIT = 60
WIKI_PER_HOUR = int(os.environ.get("DOSSIER_WIKI_PER_HOUR", "60"))
SCREEN_EXAMPLES = {"held": 4, "none_on_date": 2}
SCREEN_EXAMPLE_TRIES = 60
EXAMPLE_RELATION = "position held"
HELD_RELATIONS = {"position held", "employer", "head of", "chief executive officer", "office holder", "member of political party", "member of organization"}

ROLE_GAPS = {
    "entity_not_found": "No one by that name is in the graph.",
    "no_overlap": "The graph has no record that covers that date.",
}
ROLE_NO_RECORD = "The graph has no record that answers this."
ROLE_UNSETTLED = "The records found do not settle this for that date."
MEDIA_NO_EVIDENCE = "Not enough evidence in the graph."
MEDIA_UNSETTLED = "The articles found do not settle this."

_loop = asyncio.new_event_loop()
threading.Thread(target=_loop.run_forever, daemon=True).start()

_state = {}
_state_lock = threading.Lock()
_live_pages = {}
_live_count = int(time.time())
_live_count_lock = threading.Lock()
_live_busy = threading.Lock()
_screen_examples = []
_screen_examples_lock = threading.Lock()
_wiki_reads = collections.deque()


common.ENC._mergeable_ranks = None


class LeanPages(tq.Pages):
    def __init__(self, pages):
        from fastembed.rerank.cross_encoder import TextCrossEncoder

        self.pages = pages
        self.by_title = {tq.title_of(p): p for p in pages}
        self.rer = TextCrossEncoder(CONFIG["rerank_model"], threads=1, enable_cpu_mem_arena=False)
        self.chunks = {}


def release_memory():
    gc.collect()
    try:
        ctypes.CDLL("libc.so.6").malloc_trim(0)
    except OSError:
        pass


def run_async(coro):
    return asyncio.run_coroutine_threadsafe(coro, _loop).result()


def claude(system, user, max_tokens, timeout, started):
    response = httpx.post(
        "https://api.anthropic.com/v1/messages",
        headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01"},
        timeout=timeout,
        json={"model": ANTHROPIC_MODEL, "max_tokens": max_tokens, "thinking": {"type": "disabled"}, "system": system, "messages": [{"role": "user", "content": user}]},
    )
    response.raise_for_status()
    data = response.json()
    usage = data.get("usage", {})
    return "".join(block.get("text", "") for block in data.get("content", [])).strip(), {
        "inp": usage.get("input_tokens", 0),
        "out": usage.get("output_tokens", 0),
        "lat": time.time() - started,
        "stop": data.get("stop_reason") or "end_turn",
        "cached": False,
    }


def gemini(system, user, max_tokens, timeout=30, retries=RETRIES):
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("GEMINI_API_KEY is not set")
    started = time.time()
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": {"maxOutputTokens": max_tokens, "temperature": 0},
    }
    models = [LIVE_MODEL, FALLBACK_MODEL]
    for attempt in range(retries + 1):
        try:
            response = httpx.post(GEMINI_URL.format(models[0]), headers={"x-goog-api-key": key}, timeout=timeout, json=body)
        except httpx.TransportError:
            if attempt == retries:
                raise
        else:
            if response.status_code == 429 and len(models) > 1:
                models.pop(0)
                continue
            if response.status_code == 429 and os.environ.get("ANTHROPIC_API_KEY"):
                return claude(system, user, max_tokens, timeout, started)
            if response.status_code not in RETRY_STATUS or attempt == retries:
                break
        time.sleep(2 ** (attempt + 1) + random.random())
    response.raise_for_status()
    data = response.json()
    candidate = (data.get("candidates") or [{}])[0]
    parts = (candidate.get("content") or {}).get("parts") or []
    text = "".join(part.get("text", "") for part in parts).strip()
    blocked = (data.get("promptFeedback") or {}).get("blockReason")
    reason = candidate.get("finishReason") or ("BLOCKED" if blocked else "")
    usage = data.get("usageMetadata", {})
    return text, {
        "inp": usage.get("promptTokenCount", 0),
        "out": usage.get("candidatesTokenCount", 0) + usage.get("thoughtsTokenCount", 0),
        "lat": time.time() - started,
        "stop": STOPS.get(reason, reason.lower() or "no_candidate"),
        "cached": False,
    }


def extract_call(system, user, tag, max_tokens):
    return gemini(system, user, max_tokens, timeout=EXTRACT_TIMEOUT, retries=2)


def cache_key(subject, text):
    return hashlib.sha256("\n".join([LIVE_MODEL, tq.EXTRACT, subject, text]).encode("utf-8")).hexdigest()


def cached_extraction(subject, text):
    key = cache_key(subject, text)
    with _ext_lock:
        hit = _ext_mem.get(key)
    if hit is not None:
        return copy.deepcopy(hit)
    try:
        with open(os.path.join(SEED_DIR, key + ".json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def save_extraction(subject, text, extraction):
    with _ext_lock:
        _ext_mem[cache_key(subject, text)] = extraction
        while len(_ext_mem) > EXT_MEM_MAX:
            _ext_mem.popitem(last=False)


def forget_extraction(subject, text):
    with _ext_lock:
        _ext_mem.pop(cache_key(subject, text), None)


def extract_document(subject, text, cache):
    if cache:
        hit = cached_extraction(subject, text)
        if hit is not None:
            return hit, True
    extraction = tq.extract(subject.replace(" ", "_"), text, False, call=extract_call, levels=1)
    if cache and "parsed" in extraction and not extraction.get("error") and not extraction.get("glean_error"):
        save_extraction(subject, text, copy.deepcopy(extraction))
    return extraction, False


def warm_extraction(subject, text):
    if cached_extraction(subject, text) is None:
        extract_document(subject, text, True)


def read_json(name, default):
    path = os.path.join(RESULTS, name)
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as f:
        return json.load(f)


async def open_state():
    role_graph, _ = await open_graph(GRAPHS["role"], tq.SCHEMA)
    case_graph, _ = await open_graph(GRAPHS["cases"], tq.SCHEMA)
    pages = LeanPages(read_json(GRAPHS["role"] + ".pages.json", {}))
    return {"role": role_graph, "cases": case_graph, "src": pages}


async def open_media():
    from fastembed import TextEmbedding

    media_graph, _ = await open_graph(GRAPHS["media"], mh.SCHEMA)
    _, articles = mh.load("all")
    extractions = read_json(GRAPHS["media"] + ".extractions.json", {})
    return mh.Graph(media_graph, [a for a in articles if a["aid"] in extractions], extractions, TextEmbedding(mh.CONFIG["embed_model"], threads=1, enable_cpu_mem_arena=False))


def state():
    with _state_lock:
        if not _state:
            _state.update(run_async(open_state()))
            release_memory()
    return _state


def media_state():
    if MEDIA_OFF:
        raise InputError(MEDIA_OFF)
    state()
    with _state_lock:
        if "media" not in _state:
            _state["media"] = run_async(open_media())
            release_memory()
    return _state["media"]


def spend(usages):
    tokens_in = sum(u["inp"] for u in usages)
    tokens_out = sum(u["out"] for u in usages)
    return {"tokens_in": tokens_in, "tokens_out": tokens_out, "cost_usd": (tokens_in * PRICE_IN + tokens_out * PRICE_OUT) / 1e6, "model": LIVE_MODEL}


def reply(started, usages, **fields):
    return dict(fields, latency_ms=round((time.time() - started) * 1000), **spend(usages))


def node(entity):
    return {"id": str(entity.id), "name": entity.name, "type": entity.type}


def in_text(text, quote):
    return bool(quote) and tq.ws(quote) in tq.ws(text)


def quote_checker(pages):
    cleaned = {}

    def verified(props, page):
        if "quote_ok" in props:
            return bool(props["quote_ok"])
        quote = tq.ws(props.get("quote") or "")
        if not quote:
            return False
        if page not in cleaned:
            cleaned[page] = tq.ws(pages.get(page, ""))
        return quote in cleaned[page]

    return verified


def role_record(verified, tenure, fallback=""):
    page = tenure["props"].get("page") or fallback
    record = tq.record(tenure, page)
    record["quote_verified"] = verified(tenure["props"], page)
    if page.startswith("live-"):
        _, tag, name = page.split("-", 2)
        from_wikipedia = tag.endswith(WIKI_TAG)
        title = _live_pages.get(page) or tq.title_of(name)
        record.update(source_url=wikipedia.page_url(name) if from_wikipedia else None, source_title=title, user_submitted=not from_wikipedia)
    return record


def article_record(article, text, quote, start):
    return {
        "text": text,
        "start": start,
        "end": None,
        "quote": quote,
        "quote_verified": in_text(article["body"], quote),
        "source_id": article["aid"],
        "source_title": article["title"],
        "source_url": article["url"],
        "published_at": article["published_at"][:10],
        "publisher": article["source"],
    }


async def graph_path(graph, start_id, end_id):
    try:
        found = await graph.find_path(str(start_id), str(end_id), max_depth=4)
    except Exception as exc:
        log.warning("find_path failed: %s", exc)
        return []
    return [node(found.start)] + [node(step.entity) for step in found.steps] if found.found else []


def parse_question(system, parse_json, question):
    text, usage = gemini(system, question, 300)
    try:
        return parse_json(text), usage
    except Exception:
        return {}, usage


def as_of_question(name, relation, as_of):
    topic = "position" if not relation or relation in ("position held", "other") else relation
    return f"What was {name}'s {topic} on {as_of}?"


def check_kind(kind):
    if kind not in KINDS:
        raise InputError("kind must be role or media")


def ask(question, kind, as_of=None):
    question = check_text(question, MAX_QUESTION, "question")
    as_of = check_date(as_of)
    check_kind(kind)
    return ask_role(question, as_of) if kind == "role" else ask_media(question, as_of)


def ask_role(question, as_of):
    started = time.time()
    S = state()
    parsed, parse_usage = parse_question(tq.PARSE, tq.parse_json, question)
    if as_of:
        parsed.update({"mode": "point", "from": as_of, "to": None})
    found = run_async(tq.graph_context(S["role"], parsed, question, S["src"], tq.CFG["headline"]))
    if len(found) < 4:
        why = found[2]
        return reply(started, [parse_usage], answer=ROLE_GAPS.get(why, ROLE_NO_RECORD), abstained=True, path=[], graph_path=[], records=[], why=why, parse=parsed)
    subject, tenures, why, context = found
    asked = as_of_question(subject.name, parsed.get("relation"), as_of) if as_of else question
    answer, answer_usage = gemini(tq.ANSWER_SYSTEM, tq.answer_user(context, asked), 60)
    verified = quote_checker(S["src"].pages)
    page = S["src"].by_title.get(subject.name) or ""
    lowered = answer.lower()
    hit = next((t for t in tenures if t["object"].lower() in lowered), tenures[0]) if tenures else None
    if tq.is_abstain(answer) and tenures:
        answer = tenures[0]["object"]
    abstained = tq.is_abstain(answer)
    return reply(
        started,
        [parse_usage, answer_usage],
        answer=ROLE_UNSETTLED if abstained else answer,
        abstained=abstained,
        path=[{"from": node(subject), "rel": t["props"].get("relation"), "to": {"id": str(t["object_id"]), "name": t["object"], "type": t["object_type"]}} for t in tenures],
        graph_path=run_async(graph_path(S["role"], subject.id, hit["object_id"])) if hit else [],
        records=[role_record(verified, t, page) for t in tenures],
        why=why,
        parse=parsed,
        context_tokens=ntok(context),
    )


def ask_media(question, as_of):
    started = time.time()
    media = media_state()
    parsed, parse_usage = parse_question(mh.PARSE, mh.parse_json, question)
    context, _, why, reason = run_async(media.context(question, parsed, mh.CFG["ctx_cap"], known_by=as_of))
    if context is None:
        return reply(started, [parse_usage], answer=MEDIA_NO_EVIDENCE, abstained=True, path=[], records=[], why=reason, parse=parsed)
    answer, answer_usage = gemini(mh.ANSWER_SYSTEM, mh.answer_user(context, question), 40)
    path, records = [], []
    for aid, links in why:
        article = media.A[aid]
        path += [{"from": {"id": aid, "name": article["title"], "type": "Article"}, "rel": rel, "to": node(e)} for rel, e in links]
        evidence = [media.ev_rows[i][2] for i in media.ev_by.get(aid, [])][:2]
        if not evidence:
            evidence = [{"text": media.ex[aid]["parsed"].get("summary") or article["title"], "quote": "", "date": None}]
        for ev in evidence:
            records.append(article_record(article, ev.get("text", ""), ev.get("quote") or "", ev.get("date") or article["published_at"][:10]))
    abstained = mh.is_abstain(answer)
    return reply(
        started,
        [parse_usage, answer_usage],
        answer=MEDIA_UNSETTLED if abstained else answer,
        abstained=abstained,
        path=path,
        records=records,
        why=reason,
        parse=parsed,
        context_tokens=ntok(context),
    )


def entity(name, kind, as_of=None):
    name = check_text(name, MAX_NAME, "name")
    as_of = check_date(as_of)
    check_kind(kind)
    return role_entity(name, as_of) if kind == "role" else media_entity(name, as_of)


def role_entity(name, as_of):
    S = state()
    subject = run_async(tq.resolve(S["role"], name))
    if subject is None:
        raise LookupError(name)
    tenures = run_async(tq.tenures_of(S["role"], subject))
    if as_of:
        tenures = tq.temporal(tenures, {"mode": "point", "from": as_of, "to": None})
    tenures.sort(key=lambda t: t["props"].get("start_text") or "9999")
    verified = quote_checker(S["src"].pages)
    return {"entity": node(subject), "records": [role_record(verified, t) for t in tenures]}


def media_entity(name, as_of):
    media = media_state()
    found = run_async(media.find(name))
    if found is None:
        raise LookupError(name)
    records = []
    for mention in run_async(media.via(found.id, "MENTIONS")):
        aid = media.title2aid.get(mention.name)
        if not aid:
            continue
        article = media.A[aid]
        published = article["published_at"][:10]
        if as_of and published > as_of:
            continue
        records.append(article_record(article, media.ex[aid]["parsed"].get("summary") or article["title"], "", published))
    records.sort(key=lambda r: r["start"])
    return {"entity": node(found), "records": records}


def step(name, started, detail):
    return {"name": name, "ms": round((time.time() - started) * 1000), "detail": detail}


def text_or_none(value):
    return str(value) if value not in (None, "") else None


def entity_type(value):
    return value if value in tq.TYPES else "Thing"


async def known_entities(graph, entities):
    return [await graph.entities.get(entity_id(kind, name)) is not None for kind, name in entities]


def drop_pages(pages, ids):
    for page in ids:
        title = _live_pages.pop(page, None)
        pages.pages.pop(page, None)
        pages.chunks.pop(page, None)
        if title is not None and pages.by_title.get(title) == page:
            del pages.by_title[title]


def register_page(pages, page, title, text):
    _live_pages[page] = title
    pages.pages[page] = text
    pages.by_title.setdefault(title, page)
    pages.chunks[page] = chunk_tokens(text, CONFIG["chunk_tokens"], CONFIG["chunk_overlap"])
    return len(pages.chunks[page])


@contextmanager
def live_slot(wait=0, busy="Another source is being added. Try again in a moment."):
    if not _live_busy.acquire(timeout=wait):
        raise BusyError(busy)
    try:
        yield
    finally:
        _live_busy.release()


def utc_now(timespec="milliseconds"):
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec=timespec).replace("+00:00", "Z")


def add_source(title, text):
    with live_slot():
        return read_source(title, text)


def read_source(title, text, tag="", name=None, suffix=None, subject_type=None, cache=False, graph_key="role"):
    global _live_count
    title = " ".join(check_text(title, MAX_TITLE, "title").replace("_", " ").split())
    if not title:
        raise InputError("title is too short")
    text = check_text(text, MAX_SOURCE, "text")
    with _live_count_lock:
        _live_count += 1
        prefix = f"live-{_live_count}{tag}-"
    S = state()
    graph = S[graph_key]
    page = title.replace(" ", "_")
    source_id = prefix + (suffix or page)
    screened_at = utc_now()
    steps = []

    started = time.time()
    extraction, cached = extract_document(name or title, text, cache)
    if "parsed" not in extraction:
        raise RuntimeError(extraction.get("error") or "extraction failed")
    notes = [note for note, hit in (("output was cut short", extraction.get("error") == "truncated"), ("second pass failed", extraction.get("glean_error"))) if hit]
    steps.append(step("extract", started, "; ".join(["read from cache" if cached else f"{extraction['inp']} tokens in, {extraction['out']} tokens out", *notes])))

    started = time.time()
    parsed = extraction["parsed"]
    if subject_type:
        parsed["subject_type"] = subject_type
    facts = tq.clean_facts([f for f in parsed.get("facts") or [] if isinstance(f, dict)])
    parsed["facts"] = facts
    rows = []
    for fact in facts:
        quote = (fact.get("quote") or "").strip()
        end = "present" if fact.get("ongoing") else text_or_none(fact.get("end"))
        rows.append({"subject": title, "relation": fact["relation"], "object": fact["object"].strip(), "start": text_or_none(fact.get("start")), "end": end, "quote": quote, "quote_verified": in_text(text, quote)})
    dated = sum(1 for f in facts if f.get("start") or f.get("end"))
    verified = sum(r["quote_verified"] for r in rows)
    steps.append(step("parse", started, f"{len(rows)} facts, {dated} dated, {verified} quotes found word for word on the page"))

    started = time.time()
    names = [(entity_type(parsed.get("subject_type")), title)] + [(entity_type(f.get("object_type")), r["object"]) for f, r in zip(facts, rows)]
    names = list(dict.fromkeys(names))
    known = run_async(known_entities(graph, names))
    created = list(dict.fromkeys(name for (_, name), hit in zip(names, known) if not hit))
    matched = list(dict.fromkeys(name for (_, name), hit in zip(names, known) if hit))
    steps.append(step("resolve", started, f"{len(created)} new entities, {len(matched)} already in the graph"))

    started = time.time()
    written = run_async(tq.ingest(graph, {page: text}, {page: extraction}, prefix=prefix, source=source_id))
    if written["failed"]:
        raise RuntimeError(f"write failed: {written['failed'][0][1]}")
    tenure_ids = written.get("tenure_ids", [])
    if len(tenure_ids) == len(rows):
        for row, tenure_id in zip(rows, tenure_ids):
            row["tenure_id"] = tenure_id
    steps.append(step("write", started, f"{len(tenure_ids)} tenures, {2 * len(tenure_ids)} relations"))

    started = time.time()
    chunks = register_page(S["src"], source_id, title, text)
    steps.append(step("index", started, f"{chunks} excerpt chunks ready for answers"))
    release_memory()

    return {
        "source_id": source_id,
        "screened_at": screened_at,
        "steps": steps,
        "facts": rows,
        "subject_type": entity_type(parsed.get("subject_type")),
        "entities": {"created": created, "matched": matched},
        "written": {"tenures": len(tenure_ids), "relations": 2 * len(tenure_ids)},
        "cached": cached,
        **spend([] if cached else [extraction]),
    }


async def load_tenure(graph, tenure_id):
    tenure = await graph.entities.get(tenure_id)
    if tenure is None:
        return None
    around = await graph.neighbors(tenure_id, depth=1, direction="out", limit=50)
    entities = {n.entity.id: n.entity for n in around.neighbors}
    object_id = next((r.to_entity for r in around.relations if r.type == "OBJECT" and r.from_entity == tenure_id), None)
    obj = entities.get(object_id)
    return {"id": tenure_id, "props": tenure.properties, "object": obj.name if obj else "?", "object_id": object_id, "object_type": obj.type if obj else "Thing"}


async def added_since(S, name, since):
    graph = S["role"]
    subject = await tq.resolve(graph, name)
    if subject is None:
        raise LookupError(name)
    after = parse_moment(since)
    around = await graph.neighbors(subject.id, depth=1, direction="out", limit=2000)
    current = {t["id"]: t for t in await tq.tenures_of(graph, subject)}
    verified = quote_checker(S["src"].pages)
    added = []
    for rel in around.relations:
        if rel.type != "SUBJECT" or rel.from_entity != subject.id or rel.created_at <= after:
            continue
        tenure = current.get(rel.to_entity) or await load_tenure(graph, rel.to_entity)
        if tenure is not None:
            added.append(dict(role_record(verified, tenure), tenure_id=str(rel.to_entity), changed_at=rel.created_at.isoformat()))
    added.sort(key=lambda r: r["changed_at"])
    return {"entity": node(subject), "since": since, "until": utc_now("seconds"), "added": added}


def changes(name, since):
    return run_async(added_since(state(), check_text(name, MAX_NAME, "name"), check_since(since)))


async def graph_subject(graph, name):
    first = None
    for hit in await graph.entities.find(name):
        entity = hit.entity
        if entity.type == "Tenure" or not same_name(name, entity.name):
            continue
        tenures = await tq.tenures_of(graph, entity)
        if tenures:
            return entity, tenures
        first = first or entity
    return first, []


def subject_tenures(name):
    return run_async(graph_subject(state()["role"], name))


def is_dated(tenure):
    props = tenure["props"]
    return bool(tq.span(props.get("start_text")) or tq.span(props.get("end_text")))


def start_key(tenure):
    props = tenure["props"]
    return props.get("start_text") or props.get("end_text") or ""


def classify(tenures, as_of):
    dated = sorted(filter(is_dated, tenures), key=start_key)
    roles = [t for t in dated if t["props"].get("relation") in HELD_RELATIONS]
    held = tq.temporal(roles, {"mode": "point", "from": as_of, "to": None})
    held_ids = {t["id"] for t in held}
    verified = quote_checker(state()["src"].pages)
    status = "held" if held else "none_on_date" if dated else "no_dated_roles"
    return status, [role_record(verified, t) for t in sorted(held, key=start_key)], [role_record(verified, t) for t in dated if t["id"] not in held_ids]


def role_noun(count):
    return "role" if count == 1 else "roles"


def screen_headline(status, as_of, held):
    if status == "held":
        return f"Held {len(held)} {role_noun(len(held))} on {as_of}"
    return {"none_on_date": f"No role on record covers {as_of}", "no_dated_roles": "No dated roles found for this name", "not_found": "No page found for this name"}[status]


def screen_reply(started, usages, query, status, subject=None, held=(), history=(), origin="graph", fetched=None):
    return reply(
        started,
        usages,
        query=query,
        status=status,
        headline=screen_headline(status, query["as_of"], held),
        subject=node(subject) if subject else None,
        held=list(held),
        history=list(history),
        origin=origin,
        fetched=fetched,
        screened_at=utc_now(),
    )


def wiki_budget_left():
    now = time.monotonic()
    while _wiki_reads and now - _wiki_reads[0] > 3600:
        _wiki_reads.popleft()
    if len(_wiki_reads) >= WIKI_PER_HOUR:
        return False
    _wiki_reads.append(now)
    return True


def ingest_wikipedia(page):
    with live_slot(SCREEN_WAIT):
        if subject_tenures(page["title"])[1]:
            return None
        if not wiki_budget_left():
            raise BusyError("Too many new pages were read this hour. Try again later.")
        added = read_source(page["title"], page["text"], WIKI_TAG)
    return [{"inp": added["tokens_in"], "out": added["tokens_out"]}]


def screen(name, as_of):
    started = time.time()
    name = " ".join(check_text(name, MAX_NAME, "name").split())
    as_of = dt.date.fromisoformat(need_date(as_of)).isoformat()
    query = {"name": name, "as_of": as_of}
    subject, tenures = subject_tenures(name)
    origin, fetched, usages = "graph", None, []
    if not tenures:
        page = wikipedia.fetch_person(name)
        if page is None:
            return screen_reply(started, [], query, "not_found")
        subject, tenures = subject_tenures(page["title"])
        if not tenures:
            usages = ingest_wikipedia(page)
            if usages is not None:
                origin, fetched = "wikipedia", {"title": page["title"], "url": page["url"]}
            subject, tenures = subject_tenures(page["title"])
    status, held, history = classify(tenures, as_of)
    return screen_reply(started, usages or [], query, status, subject, held, history, origin, fetched)


def example_people():
    people = []
    for page, extraction in sorted(read_json(GRAPHS["role"] + ".extractions.json", {}).items()):
        parsed = extraction.get("parsed") or {}
        if parsed.get("subject_type") != "Person" or "(" in page:
            continue
        facts = tq.clean_facts([f for f in parsed.get("facts") or [] if isinstance(f, dict)])
        spans = [(f["relation"], tq.span(f.get("start")), tq.span(f.get("end"))) for f in facts]
        starts = [s for _, s, _ in spans if s]
        stays = [(s[0], e[1]) for relation, s, e in spans if relation == EXAMPLE_RELATION and s and e and s[0] < e[1]]
        if len(stays) < 2:
            continue
        longest = max(stays, key=lambda stay: stay[1] - stay[0])
        people.append((-len(stays), page, {"held": longest[0] + (longest[1] - longest[0]) / 2, "none_on_date": min(s[0] for s in starts) - dt.timedelta(days=365)}))
    return [(tq.title_of(page), dates) for _, page, dates in sorted(people, key=lambda p: p[:2])]


def build_screen_examples():
    wanted = [kind for kind, count in SCREEN_EXAMPLES.items() for _ in range(count)]
    found = []
    for name, dates in example_people()[:SCREEN_EXAMPLE_TRIES]:
        if len(found) == len(wanted):
            break
        expect = wanted[len(found)]
        as_of = dates[expect].isoformat()
        _, tenures = subject_tenures(name)
        if tenures and classify(tenures, as_of)[0] == expect:
            found.append({"name": name, "as_of": as_of, "expect": expect})
    return found


def screen_examples():
    with _screen_examples_lock:
        if not _screen_examples:
            _screen_examples.extend(build_screen_examples())
        return list(_screen_examples)


def examples(kind):
    return read_json("examples.json", {}).get(kind, [])


def stats():
    return read_json("stats.json", {"benchmarks": [], "updated": None})
