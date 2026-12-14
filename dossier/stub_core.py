import calendar
import json
import re
from datetime import date
from pathlib import Path

FIXTURES = Path(__file__).parent / "fixtures"
MODEL = "stub (replayed pilot run)"
PRICE_IN = 1.0
PRICE_OUT = 5.0
MAX_LISTED = 4
MAX_PATH_EDGES = 6
MAX_BULLETS = 2


def _load(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf8"))


ROLE_ROWS = _load("role.json")
MEDIA_ROWS = _load("media.json")
STATS = _load("stats.json")


def _parts(text):
    return [int(p) for p in text.split("-")]


def _start_day(text):
    if not text:
        return None
    y, *rest = _parts(text)
    return date(y, rest[0] if rest else 1, rest[1] if len(rest) > 1 else 1)


def _end_day(text):
    if not text:
        return None
    y, *rest = _parts(text)
    if not rest:
        return date(y, 12, 31)
    if len(rest) == 1:
        return date(y, rest[0], calendar.monthrange(y, rest[0])[1])
    return date(y, rest[0], rest[1])


def _words(text):
    return {w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 2}


def _base_name(name):
    return re.sub(r"\s*\(.*?\)\s*", " ", name).strip().lower()


def _node(item):
    return {"id": item["id"], "name": item["name"], "type": item["type"]}


def _cost(tokens_in, tokens_out):
    return round((tokens_in * PRICE_IN + tokens_out * PRICE_OUT) / 1e6, 5)


def _reply(answer, abstained, path, records, latency_ms, tokens_in, tokens_out):
    return {
        "answer": answer,
        "abstained": abstained,
        "path": path,
        "records": records,
        "latency_ms": latency_ms,
        "tokens_in": tokens_in,
        "tokens_out": tokens_out,
        "cost_usd": _cost(tokens_in, tokens_out),
        "model": MODEL,
    }


def _no_record(message):
    return _reply(message, True, [], [], 0, 0, 0)


def _role_record(row, rec):
    return {
        "text": f"{rec['relation']}: {rec['object']}",
        "start": rec["start"],
        "end": rec["end"],
        "quote": rec["quote"],
        "source_id": row["source_id"],
        "source_title": row["source_title"],
        "source_url": row["source_url"],
        "published_at": None,
    }


def _role_edge(row, rec):
    return {
        "from": _node(row["entity"]),
        "rel": rec["relation"],
        "to": {"id": rec["object_id"], "name": rec["object"], "type": rec["object_type"]},
    }


def _find_role_row(question):
    lowered = question.lower()
    hits = [r for r in ROLE_ROWS if _base_name(r["entity"]["name"]) in lowered]
    return max(hits, key=lambda r: len(r["entity"]["name"])) if hits else None


def _answer_from_rows(row, records):
    seen, names = set(), []
    for rec in records:
        if rec["object"] not in seen:
            seen.add(rec["object"])
            names.append(rec["object"])
    shown = names[:MAX_LISTED]
    extra = len(names) - len(shown)
    text = ", ".join(shown)
    return f"{text}, and {extra} more" if extra > 0 else text


def _merge_variants(records):
    seen, merged = set(), []
    for rec in records:
        key = (rec["relation"], rec["start"], re.sub(r"\s+", "", rec["quote"]), rec["object"].split(",")[0])
        if key not in seen:
            seen.add(key)
            merged.append(rec)
    return merged


def _ask_role(question, as_of):
    row = _find_role_row(question)
    if row is None:
        return _no_record("This demo set has no record for that name.")
    target = [r for r in row["records"] if r["object"] == row["pred"]]
    if row["abstain"] or not target:
        return _no_record("The page has no dated record that answers this.")
    relation = target[0]["relation"]
    if as_of is None:
        chosen = target[:1]
    else:
        day = date.fromisoformat(as_of)
        chosen = [
            r
            for r in row["records"]
            if r["relation"] == relation
            and _start_day(r["start"]) is not None
            and _start_day(r["start"]) <= day
            and (r["end"] is None or _end_day(r["end"]) >= day)
        ]
        chosen.sort(key=lambda r: _start_day(r["start"]), reverse=True)
        chosen = _merge_variants(chosen)
        if not chosen:
            dated = sorted(_start_day(r["start"]) for r in row["records"] if r["relation"] == relation and r["start"])
            hint = f" The earliest dated record starts {dated[0].isoformat()}." if dated else ""
            return _no_record(f"No record covers {as_of}.{hint}")
    return _reply(
        _answer_from_rows(row, chosen),
        False,
        [_role_edge(row, r) for r in chosen[:MAX_PATH_EDGES]],
        [_role_record(row, r) for r in chosen],
        row["latency_ms"],
        row["in_tok"],
        row["out_tok"],
    )


def _media_records(article, bullets):
    return [
        {
            "text": b["text"],
            "start": b["date"] or article["published_at"],
            "end": None,
            "quote": b["quote"],
            "source_id": article["id"],
            "source_title": f"{article['title']} ({article['publisher']})",
            "source_url": article["url"],
            "published_at": article["published_at"],
        }
        for b in bullets
    ]


def _media_path(articles):
    path = []
    for art in articles[:3]:
        node = {"id": art["id"], "name": art["title"], "type": "article"}
        ents = [t[4:] for t in art["tags"] if t.startswith("ent:")]
        pubs = [t[4:] for t in art["tags"] if t.startswith("pub:")]
        for i, ent in enumerate(ents[:2]):
            path.append({"from": {"id": "ent:" + ent, "name": ent, "type": "entity"}, "rel": "mentioned in", "to": node})
            if i == 0 and pubs:
                path.append({"from": node, "rel": "published by", "to": {"id": "pub:" + pubs[0], "name": pubs[0], "type": "publisher"}})
        if not ents and pubs:
            path.append({"from": node, "rel": "published by", "to": {"id": "pub:" + pubs[0], "name": pubs[0], "type": "publisher"}})
    return path[:MAX_PATH_EDGES]


def _ask_media(question, as_of):
    q = _words(question)
    scored = [(len(q & _words(r["question"])) / max(len(q), 1), r) for r in MEDIA_ROWS]
    score, row = max(scored, key=lambda s: s[0])
    if score < 0.4:
        return _no_record("This demo set has no articles for that question.")
    if row["abstain"]:
        return _no_record("The articles do not say enough to answer this.")
    articles = row["articles"]
    if as_of is not None:
        day = date.fromisoformat(as_of)
        kept = [a for a in articles if date.fromisoformat(a["published_at"]) <= day]
        if len(kept) < len(articles):
            late = len(articles) - len(kept)
            return _no_record(f"{late} of the {len(articles)} articles needed were published after {as_of}.")
    records = [rec for a in articles for rec in _media_records(a, a["bullets"][:MAX_BULLETS])]
    return _reply(row["pred"], False, _media_path(articles), records, row["latency_ms"], row["in_tok"], row["out_tok"])


def ask(question, kind, as_of=None):
    if kind == "role":
        return _ask_role(question, as_of)
    if kind == "media":
        return _ask_media(question, as_of)
    raise ValueError("kind must be role or media")


def _entity_role(name):
    lowered = name.strip().lower()
    rows = [r for r in ROLE_ROWS if _base_name(r["entity"]["name"]) == _base_name(lowered) or r["entity"]["name"].lower() == lowered]
    if not rows:
        raise LookupError(name)
    return rows[0]["entity"], [_role_record(r, rec) for r in rows for rec in r["records"]]


def _entity_media(name):
    lowered = name.strip().lower()
    records, found = [], False
    for row in MEDIA_ROWS:
        for art in row["articles"]:
            tagged = any(t == "ent:" + name or t.lower() == "ent:" + lowered for t in art["tags"])
            if tagged:
                found = True
                records.extend(_media_records(art, art["bullets"]))
    if not found:
        raise LookupError(name)
    seen, unique = set(), []
    for rec in records:
        key = (rec["source_id"], rec["text"])
        if key not in seen:
            seen.add(key)
            unique.append(rec)
    return {"id": "ent:" + name, "name": name, "type": "entity"}, unique


def entity(name, kind, as_of=None):
    if kind == "role":
        node, records = _entity_role(name)
    elif kind == "media":
        node, records = _entity_media(name)
    else:
        raise ValueError("kind must be role or media")
    if as_of is not None:
        day = date.fromisoformat(as_of)
        records = [r for r in records if _start_day(r["start"]) is not None and _start_day(r["start"]) <= day]
    records.sort(key=lambda r: (_start_day(r["start"]) or date.max, r["text"]))
    return {"entity": _node(node), "records": records}


ROLE_EXAMPLES = (
    "Matthew Wren",
    "Civic Democratic Party (Czech Republic)",
    "William Wyatt Bibb",
    "United Parcel Service",
    "Chris Robertson (footballer, born 1986)",
    "Bellevue House",
)


def examples(kind):
    if kind == "role":
        by_name = {r["entity"]["name"]: r for r in ROLE_ROWS}
        return [{"question": by_name[n]["question"], "as_of": None} for n in ROLE_EXAMPLES if n in by_name]
    if kind == "media":
        return [{"question": r["question"], "label": r["label"], "as_of": None} for r in MEDIA_ROWS if not r["abstain"]]
    raise ValueError("kind must be role or media")


def stats():
    return STATS
