import logging
import os

import anyio
from mcp.server.fastmcp import FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings

from dossier import case
from dossier.checks import MAX_NAME, MAX_QUESTION, MIN_QUESTION, BusyError, InputError, check_date, check_since, check_text, find_entity, need_date

log = logging.getLogger("dossier")

INSTRUCTIONS = (
    "Dossier answers know-your-customer questions and shows the source sentence for every answer, for analyst review. "
    "To check a customer, call screen_person with the name and the onboarding date: it returns the roles that person held on that date. "
    "If the name is not in the graph yet, Dossier reads the person's Wikipedia page, adds the dated roles to the graph, and then answers. "
    "Every answer comes with the dates and the exact source sentence, and each record says whether that sentence was found word for word "
    "in its source (quote_verified). When it cannot answer it says so and gives the reason. "
    "For a customer file built from the customer's own documents, use case_timeline, case_changes and case_ask. "
    "Dates are ISO (YYYY-MM-DD)."
)
FAILED = "The answer service failed. Try again."
LOCAL_HOSTS = ("localhost", "127.0.0.1", "[::1]")


def security_settings():
    configured = [h.strip() for h in os.environ.get("DOSSIER_ALLOWED_HOSTS", "").split(",") if h.strip()]
    hosts = [f"{h}:*" for h in LOCAL_HOSTS] + [x for h in configured for x in (h, f"{h}:*")]
    origins = [f"http://{h}:*" for h in LOCAL_HOSTS] + [f"{scheme}://{h}" for h in configured for scheme in ("https", "http")]
    return TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=hosts, allowed_origins=origins)


async def guarded(fn, *args):
    try:
        return await anyio.to_thread.run_sync(fn, *args)
    except InputError as exc:
        raise ToolError(str(exc))
    except LookupError:
        raise ToolError("No record for that name.")
    except BusyError as exc:
        raise ToolError(str(exc))
    except Exception:
        log.exception("mcp tool failed")
        raise ToolError(FAILED)


def role_on_date(core, name, date):
    name = check_text(name, MAX_NAME, "name")
    day = need_date(date)
    return core.ask(f"What position did {name} hold on {day}?", "role", day)


def media_question(core, question, as_of):
    question = check_text(question, MAX_QUESTION, "question", MIN_QUESTION)
    return core.ask(question, "media", check_date(as_of))


def timeline(core, name, as_of):
    name = check_text(name, MAX_NAME, "name")
    day = check_date(as_of)
    try:
        return find_entity(core, name, "role", day)
    except LookupError:
        return find_entity(core, name, "media", day)


def on_case(fn, case_id, *args):
    try:
        return fn(case_id, *args)
    except LookupError:
        raise InputError("No case found with that id.")


def changes_since(core, name, since):
    name = check_text(name, MAX_NAME, "name")
    return core.changes(name, check_since(since))


def build_mcp(core):
    mcp = FastMCP(
        "dossier",
        instructions=INSTRUCTIONS,
        streamable_http_path="/mcp",
        stateless_http=True,
        json_response=True,
        transport_security=security_settings(),
    )

    @mcp.tool()
    async def screen_person(name: str, date: str) -> dict:
        """Screen a customer: which roles did this person hold on a date (their onboarding date)? Returns status (held, none_on_date, no_dated_roles or not_found), the roles held on that date and the rest of their dated history, each with the exact source sentence and quote_verified. If the person is not in the graph yet, their Wikipedia page is read and added to the shared graph first (origin says which), so this tool can write."""
        return await guarded(core.screen, name, date)

    @mcp.tool()
    async def check_role(name: str, date: str) -> dict:
        """What position or role did this person or organisation hold on a date? Returns the answer, the graph path, and the dated source sentences with quote_verified. If no record covers the date it abstains and gives the reason in why."""
        return await guarded(role_on_date, core, name, date)

    @mcp.tool()
    async def ask_media(question: str, as_of: str | None = None) -> dict:
        """Ask a question that needs several news articles. Returns the answer, the articles used as the path, and their dated sentences with quote_verified. Set as_of to use only articles published up to that date."""
        return await guarded(media_question, core, question, as_of)

    @mcp.tool()
    async def entity_timeline(name: str, as_of: str | None = None) -> dict:
        """List every dated record for a person or organisation, oldest first, each with quote_verified. Set as_of to keep only the records in force on that date (people and organisations) or published up to it (news)."""
        return await guarded(timeline, core, name, as_of)

    @mcp.tool()
    async def changes(name: str, since: str) -> dict:
        """List what the graph learned about a person or organisation since a date or UTC timestamp (2026-12-01 or 2026-12-01T10:30:00Z): each record added in that time, with its tenure_id and changed_at. The time is when the graph recorded the record, not when the role began. Read-only."""
        return await guarded(changes_since, core, name, since)

    @mcp.tool()
    async def case_timeline(case_id: str, as_of: str | None = None, known_at: str | None = None) -> dict:
        """Read a customer file built from the customer's own documents: the dated timeline of roles with the exact source sentence and quote_verified, places where documents disagree on a date, roles that may be a public office (model-judged, for analyst review) and what the documents say was held on as_of. Set known_at (a UTC timestamp from history) to read the file as it stood at that time, before later documents arrived. It reads only the documents added to that file and checks no sanctions list, PEP list or adverse media. Read-only."""
        return await guarded(on_case, case.view, case_id, as_of, known_at)

    @mcp.tool()
    async def case_changes(case_id: str, since: str | None = None) -> dict:
        """List what each document changed in a customer file since a date or UTC timestamp (default: since the file was opened): the roles each document added, revised or retired, with the source sentence and the time the graph recorded it. Use it for periodic review. Read-only."""
        return await guarded(on_case, case.changes, case_id, since)

    @mcp.tool()
    async def case_ask(case_id: str, question: str, as_of: str | None = None) -> dict:
        """Ask a question about one customer file. First checks without a model whether the file covers the question's terms; if nothing in the file does, it says so and calls no model. Otherwise answers from the file's dated records only, with the records used. For analyst review."""
        return await guarded(on_case, case.ask, case_id, question, as_of)

    return mcp
