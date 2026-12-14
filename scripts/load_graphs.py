import asyncio, json, os, time
from bench.common import RESULTS
from bench.store import open_graph
from bench.timeqa import run as tq
from bench.mhrag import run as mh
from dossier.core import GRAPHS

def read(name):
    p = os.path.join(RESULTS, name)
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else None

async def main():
    t0 = time.time()
    pages, ex = read(GRAPHS["role"] + ".pages.json"), read(GRAPHS["role"] + ".extractions.json")
    if pages and ex:
        g, spec = await open_graph(GRAPHS["role"], tq.SCHEMA, fresh=True)
        st = await tq.ingest(g, pages, ex); await g.close()
        print("role graph", spec, st["pages"], "pages", st["facts"], "facts", round(time.time() - t0, 1), "s", flush=True)
    ex = read(GRAPHS["media"] + ".extractions.json")
    if ex:
        _, arts = mh.load("all")
        g, spec = await open_graph(GRAPHS["media"], mh.SCHEMA, fresh=True)
        st = await mh.ingest(g, [a for a in arts if a["aid"] in ex], ex); await g.close()
        print("media graph", spec, st["articles"], "articles", st["events"], "events", round(time.time() - t0, 1), "s", flush=True)

if __name__ == "__main__":
    asyncio.run(main())
