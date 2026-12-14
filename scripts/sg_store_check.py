import argparse
import asyncio
import calendar
import collections
import datetime as dt
import json
import os
import re
import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

from selfgraph import HydraDBStore, KuzuStore, SelfGraph
from selfgraph.ids import entity_id

DATE = re.compile(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?")
TQ_TYPES = ("Person", "Org", "Place", "Thing")
MH_TYPES = ("Person", "Org", "Place", "Product", "Other")


def norm_ws(s):
    return " ".join(s.split())


def span(s):
    m = DATE.match(str(s).strip()) if s else None
    if not m:
        return None
    y, mo, d = int(m[1]), m[2], m[3]
    try:
        if d:
            a = dt.date(y, int(mo), int(d))
            return a, a
        if mo:
            return dt.date(y, int(mo), 1), dt.date(y, int(mo), calendar.monthrange(y, int(mo))[1])
        return dt.date(y, 1, 1), dt.date(y, 12, 31)
    except ValueError:
        return None


def load_caches(fixture):
    return [json.load(open(f, encoding="utf-8")) for f in sorted((fixture / "cache").glob("*.json"))]


def timeqa_items(fixture):
    pages = json.load(open(fixture / "pages.json", encoding="utf-8"))
    for ex in load_caches(fixture):
        ent, page = ex["ent"], pages[ex["ent"]]
        title = ent.replace("_", " ")
        stype = ex["parsed"].get("subject_type")
        stype = stype if stype in TQ_TYPES else "Thing"
        sid = entity_id(stype, title)
        ents, rels, seen = [dict(type=stype, name=title)], [], {}
        page_ws = norm_ws(page)
        for n, ft in enumerate(ex["parsed"].get("facts", [])):
            obj = (ft.get("object") or "").strip()
            if not obj:
                continue
            otype = ft.get("object_type") if ft.get("object_type") in TQ_TYPES else "Thing"
            q = (ft.get("quote") or "").strip()
            props = dict(
                relation=(ft.get("relation") or "").strip().lower(),
                start_text=ft.get("start") or "",
                end_text=ft.get("end") or "",
                ongoing=bool(ft.get("ongoing")),
                quote=q,
            )
            s, e = span(ft.get("start")), span(ft.get("end"))
            if s:
                props["start"] = s[0].isoformat()
            if e:
                props["end"] = e[1].isoformat()
            tname = f"{title} tenure {n + 1:03d}"
            tid = entity_id("Tenure", tname)
            if obj not in seen:
                seen[obj] = entity_id(otype, obj)
                ents.append(dict(type=otype, name=obj))
            ents.append(dict(type="Tenure", name=tname, properties=props))
            evd = [dict(quote=q)] if q and norm_ws(q) in page_ws else None
            r1 = dict(from_entity=sid, type="SUBJECT", to_entity=tid)
            r2 = dict(from_entity=tid, type="OBJECT", to_entity=seen[obj])
            if evd:
                r1["evidence"] = evd
                r2["evidence"] = evd
            rels += [r1, r2]
        yield dict(subject=title, skip=("Tenure",), text=page, source_id=ent, kw={}, facts=dict(entities=ents, relations=rels))


def pred_type(a):
    s = re.sub(r"[^A-Za-z0-9]+", "_", (a or "").upper()).strip("_")
    return "_".join(s.split("_")[:4])[:40] or None


def mhrag_items(fixture):
    arts = json.load(open(fixture / "articles.json", encoding="utf-8"))
    caches = load_caches(fixture)
    votes = collections.defaultdict(collections.Counter)
    for d in caches:
        for e in d["parsed"].get("entities", []):
            if isinstance(e, dict) and e.get("name"):
                votes[e["name"].strip().lower()][e.get("type") if e.get("type") in MH_TYPES else "Other"] += 1
    etype = {k: v.most_common(1)[0][0] for k, v in votes.items()}
    for d in caches:
        aid, P, a = d["aid"], d["parsed"], arts[d["aid"]]
        pub = a["published_at"][:10]
        body_ws = norm_ws(a["body"])
        art_id = entity_id("Article", a["title"])
        src_id = entity_id("Publisher", a["source"])
        ents = [
            dict(
                type="Article",
                name=a["title"],
                properties=dict(
                    title=a["title"],
                    published_at=a["published_at"],
                    source=a["source"],
                    author=a.get("author") or "",
                    category=a.get("category") or "",
                    url=a["url"],
                    summary=P.get("summary") or "",
                ),
            ),
            dict(type="Publisher", name=a["source"]),
        ]
        rels = [dict(from_entity=art_id, type="PUBLISHED_BY", to_entity=src_id, event_time=pub)]
        local = {}
        for e in P.get("entities", []):
            if not isinstance(e, dict) or not (e.get("name") or "").strip():
                continue
            nm = e["name"].strip()
            t = etype.get(nm.lower(), "Other")
            al = [x for x in (e.get("aliases") or []) if isinstance(x, str) and x.strip()]
            ents.append(dict(type=t, name=nm, aliases=al))
            eid = entity_id(t, nm)
            local[nm.lower()] = eid
            for x in al:
                local.setdefault(x.strip().lower(), eid)
            rels.append(dict(from_entity=art_id, type="MENTIONS", to_entity=eid, event_time=pub))
        for n, ev in enumerate(P.get("events", [])):
            if not isinstance(ev, dict) or not (ev.get("text") or "").strip():
                continue
            q = (ev.get("quote") or "").strip()
            qok = bool(q) and norm_ws(q) in body_ws
            sp = span(ev.get("date")) or span(pub)
            et = sp[0].isoformat()
            evn = f"{aid} event {n + 1:02d}"
            evid = entity_id("Event", evn)
            ents.append(
                dict(type="Event", name=evn, properties=dict(text=ev["text"].strip(), date=ev.get("date") or "", quote=q, article=aid))
            )
            evd = [dict(quote=q)] if qok else None

            def rel(f, t, ty):
                r = dict(from_entity=f, type=ty, to_entity=t, event_time=et)
                if evd:
                    r["evidence"] = evd
                return r

            rels.append(rel(art_id, evid, "REPORTS"))
            act = local.get((ev.get("actor") or "").strip().lower())
            tgt = local.get((ev.get("target") or "").strip().lower())
            if act:
                rels.append(rel(evid, act, "ACTOR"))
            if tgt:
                rels.append(rel(evid, tgt, "TARGET"))
            pt = pred_type(ev.get("action"))
            if act and tgt and act != tgt and pt:
                rels.append(rel(act, tgt, pt))
        yield dict(
            subject=a["title"],
            skip=("Event",),
            text=a["body"],
            source_id=aid,
            kw=dict(event_time=pub),
            facts=dict(entities=ents, relations=rels),
        )


BUILDERS = dict(timeqa=timeqa_items, mhrag=mhrag_items)


def make_store(kind, work):
    if kind == "kuzu":
        return KuzuStore(os.path.join(work, "check.kuzu"))
    return HydraDBStore(
        os.environ.get("HYDRADB_URI", "bolt://127.0.0.1:7687"),
        auth=os.environ.get("HYDRADB_TOKEN", "local-development-token-32-bytes"),
    )


def pct(xs, p):
    return sorted(xs)[min(len(xs) - 1, int(len(xs) * p))]


async def timed(times, key, coro):
    t = time.perf_counter()
    r = await coro
    times.setdefault(key, []).append((time.perf_counter() - t) * 1000)
    return r


def ent_view(e):
    return [e.id, e.type, e.name, sorted(e.aliases), e.source_count, json.dumps(e.properties, sort_keys=True, default=str)]


async def run_store(kind, items, schema, work, namespace):
    g = SelfGraph(store=make_store(kind, work), schema=schema, schema_mode="warn", namespace=namespace)
    await g.initialize()
    t0 = time.perf_counter()
    warnings = {}
    for it in items:
        r = await g.insert.text(it["text"], source_id=it["source_id"], facts=it["facts"], **it["kw"])
        for w in r.warnings:
            warnings[w.code] = warnings.get(w.code, 0) + 1
    ingest_s = time.perf_counter() - t0
    times, out, evid = {}, {}, {}
    for it in items:
        title = it["subject"]
        found = await timed(times, "find", g.entities.find(title))
        found = [m for m in found if m.entity.type not in it["skip"]]
        rec = dict(found=[ent_view(m.entity) for m in found])
        if found:
            nb = await timed(times, "neighbors", g.neighbors(found[0].entity.id, depth=2, direction="out", limit=2000))
            rels = []
            for r in nb.relations:
                if r.id not in evid:
                    evid[r.id] = sorted((e.quote or "") for e in (await g.relations.evidence(r.id)).items)
                rels.append([r.from_entity, r.type, r.to_entity, str(r.event_time), r.is_current, r.source_count, evid[r.id]])
            rec["entities"] = sorted(ent_view(n.entity) + [n.distance] for n in nb.neighbors)
            rec["relations"] = sorted(rels, key=json.dumps)
            rec["truncated"] = nb.truncated
        s = await timed(times, "search", g.search(title, kinds=["entity"], k=5))
        rec["search"] = [h.id for h in s.hits]
        out[title] = rec
    await g.close()
    return dict(ingest_s=ingest_s, warnings=warnings, times=times, out=out)


def diff(a, b):
    problems = []
    for title in sorted(a["out"]):
        x, y = a["out"][title], b["out"].get(title)
        if y is None:
            problems.append(f"{title}: missing in second store")
            continue
        for k in ("found", "truncated"):
            if x.get(k) != y.get(k):
                problems.append(f"{title}: {k} differs {str(x.get(k))[:200]} vs {str(y.get(k))[:200]}")
        for k in ("entities", "relations"):
            xs, ys = x.get(k, []), y.get(k, [])
            if len(xs) != len(ys):
                problems.append(f"{title}: {k} count {len(xs)} vs {len(ys)}")
            sx, sy = {json.dumps(i) for i in xs}, {json.dumps(i) for i in ys}
            for i in sorted(sx - sy)[:2]:
                problems.append(f"{title}: {k} only in first {i[:300]}")
            for i in sorted(sy - sx)[:2]:
                problems.append(f"{title}: {k} only in second {i[:300]}")
        if set(x["search"]) != set(y["search"]):
            problems.append(f"{title}: search set differs {x['search']} vs {y['search']}")
        elif x["search"] != y["search"]:
            problems.append(f"{title}: search order differs (soft)")
    return problems


def summary(kind, r):
    out = r["out"].values()
    print(
        f"[{kind}] subjects={len(r['out'])} entities={sum(len(v.get('entities', [])) for v in out)} "
        f"relations={sum(len(v.get('relations', [])) for v in out)} ingest={r['ingest_s']:.1f}s warnings={r['warnings']}"
    )
    for key, xs in r["times"].items():
        print(f"[{kind}] {key:9s} n={len(xs)} p50={statistics.median(xs):.1f}ms p95={pct(xs, 0.95):.1f}ms")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default="bench/fixtures/timeqa_pilot")
    ap.add_argument("--dump")
    a = ap.parse_args()
    fixture = Path(a.fixture)
    kind = json.load(open(fixture / "fixture.json"))["kind"]
    schema = json.load(open(fixture / "schema.json", encoding="utf-8"))
    items = list(BUILDERS[kind](fixture))
    work = tempfile.mkdtemp()
    res = {}
    try:
        for store in ("kuzu", "hydradb"):
            res[store] = await run_store(store, items, schema, work, kind)
            summary(store, res[store])
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if a.dump:
        json.dump(res, open(a.dump, "w", encoding="utf-8"), default=str)
    problems = diff(res["kuzu"], res["hydradb"])
    hard = [p for p in problems if "(soft)" not in p]
    for p in problems[:60]:
        print("DIFF", p)
    print(f"diff: {len(hard)} mismatches, {len(problems) - len(hard)} soft")
    sys.exit(1 if hard else 0)


asyncio.run(main())
