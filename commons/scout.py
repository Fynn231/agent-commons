"""Scout pass: turns a task's raw event feed into a short digest for the expensive models.

Runs on a local Ollama model (free). If Ollama isn't running, it falls back to a plain
extractive digest with no model at all, so a missing scout never blocks the lead.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from commons.store import MAX_DIGEST_CHARS, CommonsStore

OLLAMA_URL = "http://localhost:11434/api/generate"

SCOUT_PROMPT = """You are the scout for a team of AI agents. Summarize the activity log below
for the agent who works on this task next. Under 250 words. Keep: what was tried, what worked,
open problems, review feedback, file paths. Drop chatter. Do not invent anything.

Previous digest:
{previous}

New events:
{events}
"""


def _format_events(events: list[dict]) -> str:
    return "\n".join(f"[{e['id']}] {e['agent_id']} {e['kind']}: {e['content']}" for e in events)


def _extractive_digest(previous: str, events: list[dict]) -> str:
    # Most recent events matter most to whoever picks the task up, so keep the tail.
    lines = [f"{e['agent_id']} {e['kind']}: {e['content'][:200]}" for e in events]
    text = (previous + "\n" if previous else "") + "\n".join(lines)
    return text[-MAX_DIGEST_CHARS:]


def _ask_ollama(model: str, prompt: str, timeout: float) -> str:
    payload = json.dumps({"model": model, "prompt": prompt, "stream": False}).encode()
    request = urllib.request.Request(OLLAMA_URL, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read())["response"].strip()


def run_scout_pass(store: CommonsStore, scout_id: str, model: str, task_id: int,
                   timeout: float = 120) -> bool:
    """Write a fresh digest if new events exist. Returns True when a digest was written."""
    if not store.task_needs_digest(task_id):
        return False
    previous = store.get_digest(scout_id, task_id)
    covered = store.conn.execute(
        "SELECT COALESCE(MAX(covers_events_through), 0) AS m FROM digests WHERE task_id = ?", (task_id,)
    ).fetchone()["m"]
    events = store.read_events(scout_id, task_id, since_id=covered)
    if not events:
        return False

    store.set_status(scout_id, "working")
    try:
        try:
            body = _ask_ollama(model, SCOUT_PROMPT.format(previous=previous or "(none)",
                                                         events=_format_events(events)), timeout)
        except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError):
            body = _extractive_digest(previous, events)
        store.write_digest(scout_id, task_id, body, covers_events_through=events[-1]["id"])
    finally:
        store.set_status(scout_id, "asleep")
    return True
