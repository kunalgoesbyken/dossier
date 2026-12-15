from selfgraph import HydraDBStore

from bench.store import open_graph

__all__ = ["open_graph"]

UNLABELLED = "MATCH (n) WHERE n.id IN $iids"

run = HydraDBStore._run


async def run_labelled(self, query, params=None, *, reads=None):
    if query.startswith(UNLABELLED) and params and str(params.get("label") or "").isidentifier():
        query = f"MATCH (n:{params['label']}) WHERE n.id IN $iids" + query[len(UNLABELLED):]
    return await run(self, query, params, reads=reads)


HydraDBStore._run = run_labelled
