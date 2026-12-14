import hashlib, json, os, random, threading, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import tiktoken

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(ROOT, "cache")
RESULTS = os.path.join(ROOT, "results")
CONFIG = json.load(open(os.path.join(ROOT, "bench", "config.json")))
MODEL = CONFIG["model"]
PRICE_IN, PRICE_OUT = CONFIG["price_in_per_m"], CONFIG["price_out_per_m"]
OFFLINE = os.environ.get("BENCH_OFFLINE") == "1"
WORKERS = int(os.environ.get("BENCH_WORKERS", "8"))

ENC = tiktoken.get_encoding("cl100k_base")
def ntok(s): return len(ENC.encode(s))
def clip_tokens(s, n):
    ids = ENC.encode(s)
    return s if len(ids) <= n else ENC.decode(ids[:n])

def chunk_tokens(text, size=256, overlap=32):
    ids = ENC.encode(text); out = []; step = size - overlap
    for i in range(0, max(len(ids), 1), step):
        out.append(ENC.decode(ids[i:i + size]))
        if i + size >= len(ids): break
    return out

def cost(inp, out): return inp * PRICE_IN / 1e6 + out * PRICE_OUT / 1e6

_lock = threading.Lock()
_client = None

def _key(system, user, max_tokens):
    return hashlib.sha256(json.dumps([MODEL, system, user, max_tokens], ensure_ascii=False).encode()).hexdigest()

def llm(system, user, tag, max_tokens=400):
    global _client
    k = _key(system, user, max_tokens)
    d = os.path.join(CACHE, "llm", k[:2]); f = os.path.join(d, k + ".json")
    if os.path.exists(f):
        r = json.load(open(f, encoding="utf-8"))
        return r["text"], dict(inp=r["inp"], out=r["out"], lat=r["lat"], stop=r["stop"], cached=True)
    if OFFLINE: raise RuntimeError(f"offline and not cached: {tag}")
    import anthropic
    with _lock:
        if _client is None: _client = anthropic.Anthropic(max_retries=0)
    for attempt in range(40):
        t0 = time.time()
        try:
            r = _client.messages.create(model=MODEL, max_tokens=max_tokens, thinking={"type": "disabled"}, system=system,
                                        messages=[{"role": "user", "content": user}])
            break
        except (anthropic.RateLimitError, anthropic.APIConnectionError, anthropic.InternalServerError, anthropic.OverloadedError) as e:
            if attempt == 39: raise
            wait = getattr(getattr(e, "response", None), "headers", {}).get("retry-after")
            time.sleep(float(wait) if wait else min(60, 2 ** min(attempt, 6)) + random.random() * 3)
    lat = time.time() - t0
    text = "".join(b.text for b in r.content if getattr(b, "type", "") == "text").strip()
    rec = dict(tag=tag, text=text, inp=r.usage.input_tokens, out=r.usage.output_tokens, lat=round(lat, 3), stop=r.stop_reason, ts=time.time())
    os.makedirs(d, exist_ok=True)
    json.dump(rec, open(f, "w", encoding="utf-8"), ensure_ascii=False)
    with _lock, open(os.path.join(CACHE, "usage.jsonl"), "a") as u:
        u.write(json.dumps(dict(tag=tag, inp=rec["inp"], out=rec["out"], lat=rec["lat"], ts=rec["ts"])) + "\n")
    return text, dict(inp=rec["inp"], out=rec["out"], lat=lat, stop=r.stop_reason, cached=False)

def halve(text):
    mid = len(text) // 2
    for sep in ("\n\n", "\n", " "):
        cuts = [k for k in (text.rfind(sep, 1, mid), text.find(sep, mid)) if 0 < k and k + len(sep) < len(text)]
        if cuts:
            k = min(cuts, key=lambda k: abs(k - mid))
            return text[:k], text[k + len(sep):]
    return text[:mid], text[mid:]

def merge_parsed(a, b):
    out = {}
    for k in {**a, **b}:
        x, y = a.get(k), b.get(k)
        out[k] = x + y if isinstance(x, list) and isinstance(y, list) else (x if x is not None else y)
    return out

def pmap(fn, items, workers=None):
    with ThreadPoolExecutor(workers or WORKERS) as ex:
        return list(ex.map(fn, items))

def spend():
    p = os.path.join(CACHE, "usage.jsonl")
    if not os.path.exists(p): return 0, 0, 0.0
    i = o = 0
    for l in open(p):
        d = json.loads(l); i += d["inp"]; o += d["out"]
    return i, o, cost(i, o)

def bootstrap_ci(xs, n=2000, seed=7):
    a = np.array(xs, dtype=float)
    if len(a) == 0: return 0.0, 0.0
    rng = np.random.default_rng(seed)
    m = a[rng.integers(0, len(a), (n, len(a)))].mean(1)
    return float(np.percentile(m, 2.5)), float(np.percentile(m, 97.5))

def mcnemar(a, b):
    only_a = sum(1 for x, y in zip(a, b) if x and not y)
    only_b = sum(1 for x, y in zip(a, b) if y and not x)
    n = only_a + only_b
    if n == 0: return only_a, only_b, 1.0
    from math import comb
    k = min(only_a, only_b)
    p = min(1.0, 2 * sum(comb(n, i) for i in range(k + 1)) / 2 ** n)
    return only_a, only_b, p

def pctl(xs, q): return float(np.percentile(xs, q)) if len(xs) else 0.0

def seeded_sample(items, n, seed):
    xs = list(items); random.Random(seed).shuffle(xs); return xs[:n]

def save_rows(name, rows, meta=None):
    os.makedirs(RESULTS, exist_ok=True)
    with open(os.path.join(RESULTS, name + ".jsonl"), "w", encoding="utf-8") as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    if meta: json.dump(meta, open(os.path.join(RESULTS, name + ".meta.json"), "w"), indent=1)

def load_rows(name):
    return [json.loads(l) for l in open(os.path.join(RESULTS, name + ".jsonl"), encoding="utf-8")]

def sha(path): return hashlib.sha256(open(path, "rb").read()).hexdigest()[:16]
