"""MCP server that one agent process talks to over stdio.

The dispatcher launches it with COMMONS_AGENT_ID set, so the identity comes from the
launcher, not from anything the model says. Only the tools the agent's tier allows are
registered at all (a worker never even sees read_events), and the store re-checks every
call, so a misconfigured client still can't get past the tier rules.
"""

from __future__ import annotations

import functools
import os
import threading

try:  # mcp >= 2
    from mcp.server.mcpserver import MCPServer as _Server
except ImportError:  # mcp 1.x
    from mcp.server.fastmcp import FastMCP as _Server

from commons.store import CommonsError, CommonsStore


def build_server(store: CommonsStore, agent_id: str):
    server = _Server("commons")
    store_lock = threading.Lock()  # one SQLite connection, tool calls arrive on worker threads

    def guarded(fn):
        # Return errors as text so the model can read them and adjust instead of crashing.
        @functools.wraps(fn)  # keeps the signature, which the MCP library turns into the tool schema
        def wrapper(*args, **kwargs):
            try:
                with store_lock:
                    return fn(*args, **kwargs)
            except CommonsError as exc:
                return f"error: {exc}"
        return wrapper

    def post_event(task_id: int, kind: str, content: str) -> str:
        """Log activity on a task. kind: started | finding | error."""
        return f"event {store.post_event(agent_id, task_id, kind, content)} posted"

    def report_progress(task_id: int, percent: int, summary: str = "") -> str:
        """Lead only: report how far along the task is (0-99). Lowers the boss's HP."""
        return f"boss HP now {store.report_progress(agent_id, task_id, percent, summary)}"

    def complete_task(task_id: int, result: str) -> str:
        """Lead only: finish the task with a summary of what was done and where outputs are."""
        return f"task is now {store.complete_task(agent_id, task_id, result)}"

    def submit_review(task_id: int, approved: bool, comments: str) -> str:
        """Defense only: approve the lead's result, or reject it with concrete fixes needed."""
        return f"task is now {store.submit_review(agent_id, task_id, approved, comments)}"

    def request_help(task_id: int, question: str) -> str:
        """Ask a support agent a focused question. Creates a small help task."""
        return f"help task {store.request_help(agent_id, task_id, question)} created"

    def write_note(title: str, body: str, source: str, tags: str = "", task_id: int | None = None) -> str:
        """Save durable knowledge for other agents. Always give a source (URL, file, or 'own test')."""
        return f"note {store.write_note(agent_id, task_id, title, body, source, tags)} saved"

    def search_notes(query: str) -> list[dict] | str:
        """Search shared notes before redoing work. Returns up to 5 previews."""
        return store.search_notes(agent_id, query)

    def get_digest(task_id: int) -> str:
        """Get the scout's short summary of what has happened on a task so far."""
        return store.get_digest(agent_id, task_id) or "no digest yet"

    def read_events(task_id: int, since_id: int = 0) -> list[dict] | str:
        """Scout only: read the raw activity feed for a task."""
        return store.read_events(agent_id, task_id, since_id)

    def write_digest(task_id: int, body: str, covers_events_through: int) -> str:
        """Scout only: store a short summary covering events up to the given id."""
        return f"digest {store.write_digest(agent_id, task_id, body, covers_events_through)} saved"

    tools = [post_event, report_progress, complete_task, submit_review, request_help,
             write_note, search_notes, get_digest, read_events, write_digest]
    allowed = store.allowed_tools(agent_id)
    for tool in tools:
        if tool.__name__ in allowed:
            server.add_tool(guarded(tool))
    return server


def main() -> None:
    agent_id = os.environ.get("COMMONS_AGENT_ID")
    if not agent_id:
        raise SystemExit("COMMONS_AGENT_ID is not set; the dispatcher sets it when launching an agent")
    store = CommonsStore(os.environ.get("COMMONS_DB", "commons.db"))
    build_server(store, agent_id).run()


if __name__ == "__main__":
    main()
