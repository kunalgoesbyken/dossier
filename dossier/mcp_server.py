import anyio
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

INSTRUCTIONS = (
    "Dossier answers know-your-customer questions with receipts. Every answer comes with the graph path, "
    "the dates and the exact source sentence. Dates are ISO (YYYY-MM-DD)."
)


def _timeline(core, name, as_of):
    try:
        return core.entity(name, "role", as_of)
    except LookupError:
        return core.entity(name, "media", as_of)


def build_mcp(core):
    mcp = FastMCP(
        "dossier",
        instructions=INSTRUCTIONS,
        streamable_http_path="/mcp",
        stateless_http=True,
        json_response=True,
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )

    @mcp.tool()
    async def check_role(name: str, date: str) -> dict:
        """What role, team, employer or owner did this person or organisation hold on a date? Returns the answer, the path, and the dated source sentences."""
        question = f"What position did {name} hold on {date}?"
        return await anyio.to_thread.run_sync(core.ask, question, "role", date)

    @mcp.tool()
    async def ask_media(question: str, as_of: str | None = None) -> dict:
        """Ask a question that needs several news articles. Set as_of to use only articles published up to that date."""
        return await anyio.to_thread.run_sync(core.ask, question, "media", as_of)

    @mcp.tool()
    async def entity_timeline(name: str, as_of: str | None = None) -> dict:
        """List every dated record for a person or organisation, oldest first. Set as_of to hide records that start after that date."""
        return await anyio.to_thread.run_sync(_timeline, core, name, as_of)

    return mcp
