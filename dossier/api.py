import logging
import os
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from dossier.checks import MAX_NAME, MAX_QUESTION, MAX_SOURCE, MAX_TITLE, MIN_QUESTION, BusyError, InputError, check_date, check_since, check_text, find_entity
from dossier import core
from dossier.mcp_server import build_mcp

log = logging.getLogger("dossier")


WEB_DIR = Path(__file__).resolve().parent.parent / "web"
ASK_LIMIT = int(os.environ.get("DOSSIER_ASK_PER_MIN", "20"))
MCP_LIMIT = int(os.environ.get("DOSSIER_MCP_PER_MIN", "60"))
SOURCE_LIMIT = int(os.environ.get("DOSSIER_SOURCE_PER_MIN", "5"))
SCREEN_LIMIT = int(os.environ.get("DOSSIER_SCREEN_PER_MIN", "30"))
MAX_SINCE = 40
TRUST_PROXY = bool(os.environ.get("DOSSIER_TRUST_PROXY"))
MAX_KEYS = 10000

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
        if len(self.hits) > MAX_KEYS:
            self.prune(now)
        return True

    def prune(self, now):
        live = {k: v for k, v in self.hits.items() if v and now - v[-1] <= self.window}
        if len(live) > MAX_KEYS:
            newest = sorted(live.items(), key=lambda item: item[1][-1], reverse=True)[:MAX_KEYS]
            live = dict(newest)
        self.hits = defaultdict(deque, live)


ask_limiter = Limiter(ASK_LIMIT)
mcp_limiter = Limiter(MCP_LIMIT)
source_limiter = Limiter(SOURCE_LIMIT)
screen_limiter = Limiter(SCREEN_LIMIT)


def client_ip(request):
    if TRUST_PROXY:
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            return forwarded.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"


class AskBody(BaseModel):
    question: str = Field(min_length=MIN_QUESTION, max_length=MAX_QUESTION)
    kind: Kind
    as_of: str | None = None

    @field_validator("as_of")
    @classmethod
    def valid_as_of(cls, value):
        return check_date(value)


class ScreenBody(BaseModel):
    name: Any = None
    as_of: Any = None


class SourceBody(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_TITLE)
    text: str = Field(min_length=1, max_length=MAX_SOURCE)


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
    elif path == "/api/sources" and request.method == "POST":
        limiter = source_limiter
    elif path == "/api/screen" and request.method == "POST":
        limiter = screen_limiter
    elif path.startswith("/mcp") and request.method == "POST":
        limiter = mcp_limiter
    if limiter is not None and not limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "Too many requests. Try again in a minute."}, status_code=429, headers={"Retry-After": "60"})
    return await call_next(request)


def run(fn, *args):
    try:
        return fn(*args)
    except LookupError:
        raise HTTPException(404, "No record for that name.")
    except InputError as exc:
        raise HTTPException(422, str(exc))
    except BusyError as exc:
        raise HTTPException(429, str(exc))
    except Exception:
        log.exception("core call failed")
        raise HTTPException(502, "The answer service failed. Try again.")


@app.post("/api/ask")
def api_ask(body: AskBody):
    def answer():
        return core.ask(check_text(body.question, MAX_QUESTION, "question", MIN_QUESTION), body.kind, body.as_of)

    return run(answer)


@app.post("/api/screen")
def api_screen(body: ScreenBody):
    return run(core.screen, body.name, body.as_of)


@app.get("/api/screen/examples")
def api_screen_examples():
    return run(core.screen_examples)


@app.get("/api/entity")
def api_entity(name: str = Query(min_length=1, max_length=MAX_NAME), kind: Kind = "role", as_of: str | None = None):
    def lookup():
        return find_entity(core, name.strip(), kind, check_date(as_of))

    return run(lookup)


@app.post("/api/sources")
def api_sources(body: SourceBody):
    def add():
        return core.add_source(check_text(body.title, MAX_TITLE, "title"), check_text(body.text, MAX_SOURCE, "text"))

    return run(add)


@app.get("/api/changes")
def api_changes(name: str = Query(min_length=1, max_length=MAX_NAME), since: str = Query(min_length=1, max_length=MAX_SINCE)):
    def lookup():
        return core.changes(check_text(name, MAX_NAME, "name"), check_since(since))

    return run(lookup)


@app.get("/api/examples")
def api_examples(kind: Kind = "role"):
    return run(core.examples, kind)


@app.get("/api/stats")
def api_stats():
    return run(core.stats)


@app.get("/api/health")
def api_health():
    return {"ok": True}


app.router.routes.extend(mcp_app.routes)
app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
