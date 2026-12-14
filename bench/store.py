import os, shutil
from selfgraph import SelfGraph, KuzuStore

def make_store(name, fresh):
    spec = os.environ.get("DOSSIER_STORE", "kuzu")
    if spec == "hydradb":
        from selfgraph import HydraDBStore
        uri = os.environ.get("HYDRADB_URI", "bolt://127.0.0.1:7687")
        token = os.environ.get("HYDRADB_TOKEN", "local-development-token-32-bytes")
        return HydraDBStore(uri, auth=token, database=name), spec
    path = os.path.join(os.environ.get("DOSSIER_GRAPH_DIR", "graphs"), name + ".kuzu")
    if fresh:
        shutil.rmtree(path, ignore_errors=True)
        if os.path.isfile(path): os.remove(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return KuzuStore(path), spec

async def open_graph(name, schema, fresh=False):
    store, spec = make_store(name, fresh)
    g = SelfGraph(store=store, schema=schema, schema_mode="warn")
    await g.initialize()
    return g, spec
