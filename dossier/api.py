import importlib
import logging
import os
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from dossier.mcp_server import build_mcp

log = logging.getLogger("dossier")

STUB = bool(os.environ.get("DOSSIER_STUB"))
core = importlib.import_module("dossier.stub_core" if STUB else "dossier.core")

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
ASK_LIMIT = int(os.environ.get("DOSSIER_ASK_PER_MIN", "20"))
MCP_LIMIT = int(os.environ.get("DOSSIER_MCP_PER_MIN", "60"))
TRUST_PROXY = bool(os.environ.get("DOSSIER_TRUST_PROXY"))
MAX_QUESTION = 1000

Kind = Literal["role", "media"]


class Limiter:
    def __init__(self, limit, window=60.0):
        self.limit = limit
        self.window = window
        self.hits = defaultdict(deque)

    def allow(self, key):
        now = time.monotonic()
        queue = self.hits[key]
        while queue and now - queue[0] > self.window:
            queue.popleft()
        if len(queue) >= self.limit:
            return False
        queue.append(now)
        if len(self.hits) > 10000:
            self.hits = defaultdict(deque, {k: v for k, v in self.hits.items() if v})
        return True


ask_limiter = Limiter(ASK_LIMIT)
mcp_limiter = Limiter(MCP_LIMIT)


def client_ip(request):
    if TRUST_PROXY:
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            return forwarded.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"


def check_date(value):
    if value is None or value == "":
        return None
    try:
        date.fromisoformat(value)
    except ValueError:
        raise ValueError("as_of must be a date like 2019-06-30")
    return value


class AskBody(BaseModel):
    question: str = Field(min_length=3, max_length=MAX_QUESTION)
    kind: Kind
    as_of: str | None = None

    @field_validator("as_of")
    @classmethod
    def valid_as_of(cls, value):
        return check_date(value)


mcp = build_mcp(core)
mcp_app = mcp.streamable_http_app()


@asynccontextmanager
async def lifespan(app):
    async with mcp.session_manager.run():
        yield


app = FastAPI(title="Dossier", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)


@app.middleware("http")
async def rate_limit(request: Request, call_next):
    path = request.url.path
    limiter = None
    if path == "/api/ask" and request.method == "POST":
        limiter = ask_limiter
    elif path.startswith("/mcp") and request.method == "POST":
        limiter = mcp_limiter
    if limiter is not None and not limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "Too many requests. Try again in a minute."}, status_code=429, headers={"Retry-After": "60"})
    return await call_next(request)


def run(fn, *args):
    try:
        return fn(*args)
    except LookupError as exc:
        raise HTTPException(404, f"No record for {exc}")
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    except Exception:
        log.exception("core call failed")
        raise HTTPException(502, "The answer service failed. Try again.")


@app.post("/api/ask")
def api_ask(body: AskBody):
    return run(core.ask, body.question.strip(), body.kind, body.as_of)


@app.get("/api/entity")
def api_entity(name: str = Query(min_length=1, max_length=200), kind: Kind = "role", as_of: str | None = None):
    try:
        as_of = check_date(as_of)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    return run(core.entity, name, kind, as_of)


@app.get("/api/examples")
def api_examples(kind: Kind = "role"):
    return run(core.examples, kind)


@app.get("/api/stats")
def api_stats():
    return run(core.stats)


@app.get("/api/health")
def api_health():
    return {"ok": True, "stub": STUB}


app.router.routes.extend(mcp_app.routes)
app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
