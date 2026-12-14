import argparse
import asyncio
import calendar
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

DATE = re.compile(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$")
TYPES = ("Person", "Org", "Place", "Thing")
PROP_KEYS = ("relation", "start", "end", "start_text", "end_text", "ongoing", "quote")


def norm_ws(s):
    return " ".join(s.split())


def build_rows(ent, ex, page):
    title = ent.replace("_", " ")
    facts = ex["parsed"].get("facts", [])
    stype = ex["parsed"].get("subject_type")
    stype = stype if stype in TYPES else "Thing"
    sid = entity_id(stype, title)
    ents, rels, seen = [dict(type=stype, name=title)], [], {}
    page_ws = norm_ws(page)
    for n, ft in enumerate(facts):
        obj = (ft.get("object") or "").strip()
        if not obj:
            continue
        otype = ft.get("object_type") if ft.get("object_type") in TYPES else "Thing"
        q = (ft.get("quote") or "").strip()
        props = dict(
            relation=(ft.get("relation") or "").strip().lower(),
            start_text=ft.get("start") or "",
            end_text=ft.get("end") or "",
            ongoing=bool(ft.get("ongoing")),
            quote=q,
        )
        start, end = iso_bounds(ft.get("start"), ft.get("end"))
        if start:
            props["start"] = start
        if end:
            props["end"] = end
        tname = f"{title} tenure {n + 1:03d}"
        tid = entity_id("Tenure", tname)
        if obj not in seen:
            seen[obj] = entity_id(otype, obj)
            ents.append(dict(type=otype, name=obj))
        ents.append(dict(type="Tenure", name=tname, properties=props))
        ev = [dict(quote=q)] if q and norm_ws(q) in page_ws else None
        r1 = dict(from_entity=sid, type="SUBJECT", to_entity=tid)
        r2 = dict(from_entity=tid, type="OBJECT", to_entity=seen[obj])
        if ev:
            r1["evidence"] = ev
            r2["evidence"] = ev
        rels += [r1, r2]
    return title, dict(entities=ents, relations=rels)


def iso_bounds(start, end):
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

    s, e = span(start), span(end)
    return (s[0].isoformat() if s else None), (e[1].isoformat() if e else None)


def make_store(kind, work):
    if kind == "kuzu":
        return KuzuStore(os.path.join(work, "check.kuzu"))
    return HydraDBStore(
        os.environ.get("HYDRADB_URI", "bolt://127.0.0.1:7687"),
        auth=os.environ.get("HYDRADB_TOKEN", "local-development-token-32-bytes"),
    )


def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * p))]


async def timed(times, key, coro):
    t = time.perf_counter()
    r = await coro
    times.setdefault(key, []).append((time.perf_counter() - t) * 1000)
    return r


async def run_store(kind, fixture, work):
    schema = json.load(open(fixture / "schema.json", encoding="utf-8"))
    pages = json.load(open(fixture / "pages.json", encoding="utf-8"))
    caches = [json.load(open(f, encoding="utf-8")) for f in sorted((fixture / "cache").glob("*.json"))]
    g = SelfGraph(store=make_store(kind, work), schema=schema, schema_mode="warn")
    await g.initialize()
    t0 = time.perf_counter()
    inserted, warnings = 0, {}
    for ex in caches:
        ent = ex["ent"]
        if "parsed" not in ex:
            continue
        title, facts = build_rows(ent, ex, pages[ent])
        r = await g.insert.text(pages[ent], source_id=ent, facts=facts)
        for w in r.warnings:
            warnings[w.code] = warnings.get(w.code, 0) + 1
        inserted += 1
    ingest_s = time.perf_counter() - t0
    times, out = {}, {}
    for ex in caches:
        ent = ex["ent"]
        if "parsed" not in ex:
            continue
        title = ent.replace("_", " ")
        found = await timed(times, "find", g.entities.find(title))
        found = [m for m in found if m.entity.type != "Tenure"]
        subj = found[0].entity if found else None
        rec = dict(found=[(m.entity.id, m.entity.type, m.entity.name) for m in found])
        if subj:
            nb = await timed(times, "neighbors", g.neighbors(subj.id, depth=2, direction="out", limit=2000))
            ents = {n.entity.id: n.entity for n in nb.neighbors}
            obj_of = {r.from_entity: r.to_entity for r in nb.relations if r.type == "OBJECT"}
            tenures = []
            for r in nb.relations:
                if r.type != "SUBJECT" or r.from_entity != subj.id:
                    continue
                te = ents.get(r.to_entity)
                oe = ents.get(obj_of.get(r.to_entity))
                ev = await g.relations.evidence(r.id)
                tenures.append(
                    dict(
                        tenure=r.to_entity,
                        props={k: te.properties.get(k) for k in PROP_KEYS} if te else None,
                        object=(oe.id, oe.type, oe.name) if oe else None,
                        evidence=sorted(e.quote or "" for e in ev.items),
                    )
                )
            rec["truncated"] = nb.truncated
            rec["n_neighbors"] = len(nb.neighbors)
            rec["n_relations"] = len(nb.relations)
            rec["tenures"] = sorted(tenures, key=lambda t: t["tenure"])
        s = await timed(times, "search", g.search(title, kinds=["entity"], k=5))
        rec["search"] = [(h.id, h.entity.type if h.entity else None) for h in s.hits]
        out[ent] = rec
    await g.close()
    return dict(ingest_s=ingest_s, inserted=inserted, warnings=warnings, times=times, out=out)


def diff(a, b):
    problems = []
    for ent in sorted(a["out"]):
        x, y = a["out"][ent], b["out"].get(ent)
        if y is None:
            problems.append(f"{ent}: missing in second store")
            continue
        if x["found"] != y["found"]:
            problems.append(f"{ent}: find differs {x['found'][:2]} vs {y['found'][:2]}")
        xt, yt = x.get("tenures", []), y.get("tenures", [])
        if len(xt) != len(yt):
            problems.append(f"{ent}: tenure count {len(xt)} vs {len(yt)}")
        for tx, ty in zip(xt, yt):
            for k in ("tenure", "props", "object", "evidence"):
                if tx[k] != ty[k]:
                    problems.append(f"{ent}: {tx['tenure']} {k} differs {tx[k]!r} vs {ty[k]!r}")
        for k in ("n_neighbors", "n_relations", "truncated"):
            if x.get(k) != y.get(k):
                problems.append(f"{ent}: {k} {x.get(k)} vs {y.get(k)}")
        if set(x["search"]) != set(y["search"]):
            problems.append(f"{ent}: search set differs {x['search']} vs {y['search']}")
        elif x["search"] != y["search"]:
            problems.append(f"{ent}: search order differs (soft)")
    return problems


def summary(kind, r):
    n_ten = sum(len(v.get("tenures", [])) for v in r["out"].values())
    print(f"[{kind}] pages={r['inserted']} tenures={n_ten} ingest={r['ingest_s']:.1f}s warnings={r['warnings']}")
    for key, xs in r["times"].items():
        print(f"[{kind}] {key:9s} n={len(xs)} p50={statistics.median(xs):.1f}ms p95={pct(xs, 0.95):.1f}ms")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fixture", default="bench/fixtures/timeqa_pilot")
    ap.add_argument("--dump")
    a = ap.parse_args()
    fixture = Path(a.fixture)
    work = tempfile.mkdtemp()
    try:
        res = {}
        for kind in ("kuzu", "hydradb"):
            res[kind] = await run_store(kind, fixture, work)
            summary(kind, res[kind])
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if a.dump:
        json.dump(res, open(a.dump, "w", encoding="utf-8"), indent=1, default=str)
    problems = diff(res["kuzu"], res["hydradb"])
    hard = [p for p in problems if "(soft)" not in p]
    for p in problems[:60]:
        print("DIFF", p)
    print(f"diff: {len(hard)} mismatches, {len(problems) - len(hard)} soft")
    sys.exit(1 if hard else 0)


asyncio.run(main())
