import logging
import os
import threading
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

import anyio.to_thread
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from dossier.checks import MAX_NAME, MAX_QUESTION, MAX_SOURCE, MAX_TITLE, MIN_QUESTION, BusyError, ConfigError, InputError, check_date, check_since, check_text, find_entity
from dossier import case, core, fetch, providers
from dossier.mcp_server import build_mcp

log = logging.getLogger("dossier")


WEB_DIR = Path(__file__).resolve().parent.parent / "web"
ASK_LIMIT = int(os.environ.get("DOSSIER_ASK_PER_MIN", "20"))
MCP_LIMIT = int(os.environ.get("DOSSIER_MCP_PER_MIN", "60"))
SOURCE_LIMIT = int(os.environ.get("DOSSIER_SOURCE_PER_MIN", "5"))
SCREEN_LIMIT = int(os.environ.get("DOSSIER_SCREEN_PER_MIN", "30"))
CASE_LIMIT = int(os.environ.get("DOSSIER_CASE_PER_MIN", "20"))
UPLOAD_SLACK = 100 * 1024
CASE_MISSING = {"case": "No case found with that id.", "provider": "No source with that name.", "results": "That source returned nothing for this name."}
MAX_SINCE = 40
TRUST_PROXY = bool(os.environ.get("DOSSIER_TRUST_PROXY"))
MAX_KEYS = 10000
THREADS = int(os.environ.get("DOSSIER_THREADS", "8"))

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
case_limiter = Limiter(CASE_LIMIT)


EXACT_LIMITERS = {"/api/ask": ask_limiter, "/api/sources": source_limiter, "/api/screen": screen_limiter}
PREFIX_LIMITERS = (("/api/case/", case_limiter), ("/mcp", mcp_limiter))


def limiter_for(path):
    return EXACT_LIMITERS.get(path) or next((limiter for prefix, limiter in PREFIX_LIMITERS if path.startswith(prefix)), None)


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


class CaseBody(BaseModel):
    case_id: Any = None
    subject: Any = None
    label: Any = None
    kind: Any = None


class CaseAskBody(BaseModel):
    question: str = Field(min_length=MIN_QUESTION, max_length=MAX_QUESTION)
    as_of: str | None = None


class CaseTextBody(CaseBody):
    text: Any = None


class CaseUrlBody(CaseBody):
    url: Any = None


class CaseWikiBody(BaseModel):
    case_id: Any = None
    title: Any = None


class CaseProviderBody(BaseModel):
    case_id: Any = None
    provider: Any = None


class SourceBody(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_TITLE)
    text: str = Field(min_length=1, max_length=MAX_SOURCE)


mcp = build_mcp(core)
mcp_app = mcp.streamable_http_app()


@asynccontextmanager
async def lifespan(app):
    anyio.to_thread.current_default_thread_limiter().total_tokens = THREADS
    threading.Thread(target=case.warm_sample, daemon=True).start()
    async with mcp.session_manager.run():
        yield


app = FastAPI(title="Dossier", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)


@app.middleware("http")
async def rate_limit(request: Request, call_next):
    path = request.url.path
    posting = request.method == "POST"
    limiter = limiter_for(path) if posting else None
    if limiter is not None and not limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "Too many requests. Try again in a minute."}, status_code=429, headers={"Retry-After": "60"})
    if posting and path == "/api/case/document/file":
        length = request.headers.get("content-length", "")
        if not length.isdigit():
            return JSONResponse({"detail": "The upload must say how large it is."}, status_code=411)
        if int(length) > fetch.MAX_BYTES + UPLOAD_SLACK:
            return JSONResponse({"detail": "That file is larger than 2 MB."}, status_code=413)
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


def run_case(fn, *args, missing=None):
    messages = {**CASE_MISSING, **(missing or {})}
    try:
        return fn(*args)
    except LookupError as exc:
        raise HTTPException(404, messages.get(str(exc.args[0]) if exc.args else "", "No record for that name."))
    except InputError as exc:
        raise HTTPException(422, str(exc))
    except ConfigError as exc:
        raise HTTPException(400, str(exc))
    except BusyError as exc:
        raise HTTPException(409 if str(exc) == case.BUSY else 429, str(exc))
    except Exception:
        log.exception("case call failed")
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


@app.get("/api/providers")
def api_providers():
    return [p.describe() for p in providers.PROVIDERS.values()]


@app.get("/api/case/sample")
def api_case_sample():
    return run_case(case.sample)


@app.post("/api/case/document")
def api_case_document(body: CaseTextBody):
    return run_case(case.add_document, body.case_id, body.subject, body.label, body.kind, body.text)


@app.post("/api/case/document/file")
def api_case_file(
    case_id: str | None = Form(None),
    subject: str | None = Form(None),
    label: str | None = Form(None),
    kind: str | None = Form(None),
    file: UploadFile | None = File(None),
):
    def add():
        if file is None:
            raise InputError("file is required")
        data = file.file.read(fetch.MAX_BYTES + 1)
        if len(data) > fetch.MAX_BYTES:
            raise InputError("That file is larger than 2 MB.")
        text, truncated = case.fit_text(fetch.read_upload(file.filename, data))
        return case.add_document(case_id, subject, label or file.filename, kind, text, "file", truncated)

    return run_case(add)


@app.post("/api/case/document/url")
def api_case_url(body: CaseUrlBody):
    def add():
        text, truncated = case.fit_text(fetch.fetch_url(body.url))
        return case.add_document(body.case_id, body.subject, body.label or urlsplit(body.url.strip()).hostname, body.kind, text, "url", truncated)

    return run_case(add)


@app.post("/api/case/wikipedia")
def api_case_wikipedia(body: CaseWikiBody):
    def add():
        title = check_text(body.title, MAX_NAME, "title") if body.title else None
        return case.add_from_provider(body.case_id, "wikipedia", title)

    return run_case(add, missing={"results": "No Wikipedia page found for this name."})


@app.post("/api/case/provider")
def api_case_provider(body: CaseProviderBody):
    return run_case(case.add_from_provider, body.case_id, body.provider)


@app.get("/api/case/{case_id}")
def api_case(case_id: str, as_of: str | None = None, known_at: str | None = Query(None, max_length=MAX_SINCE)):
    return run_case(case.view, case_id, as_of, known_at)


@app.get("/api/case/{case_id}/changes")
def api_case_changes(case_id: str, since: str | None = Query(None, max_length=MAX_SINCE)):
    return run_case(case.changes, case_id, since)


@app.post("/api/case/{case_id}/ask")
def api_case_ask(case_id: str, body: CaseAskBody):
    return run_case(case.ask, case_id, body.question, body.as_of)


@app.delete("/api/case/{case_id}")
def api_case_delete(case_id: str):
    return run_case(case.delete_case, case_id)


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
