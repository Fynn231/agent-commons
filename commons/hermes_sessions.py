"""Hermes chat sessions, read-only: when Avion or another profile is working outside the boards.

Only titles, models, folder names, times, and each last message's role and finish reason are read.
Message text and system prompts are never selected, and nothing is written. A chat earns no XP and
fights no boss: nothing verifies that its work is done.

  ~/.hermes/state.db                    Avion (the default profile)
  ~/.hermes/profiles/<name>/state.db    every other profile
"""

from __future__ import annotations

import sqlite3
import time
from contextlib import closing
from pathlib import Path

from commons.hermes_boards import agent_id_for_profile
from commons.store import form_for_status

QUIET_SECONDS = 5 * 60    # mid-turn but silent this long: not shown as working
OPEN_SECONDS = 30 * 60    # open sessions quiet this long aren't listed
MAX_SESSIONS = 8


def _profile_dbs(home: Path) -> list[tuple[str, Path]]:
    try:
        profiles = sorted((home / "profiles").iterdir())
    except OSError:
        profiles = []
    found = [("default", home / "state.db"), *((p.name, p / "state.db") for p in profiles)]
    return [(profile, db) for profile, db in found if db.is_file()]


def _sessions(db: Path, now: float) -> list[dict]:
    sessions = []
    with closing(sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1)) as conn:
        for key, title, model, cwd in conn.execute("SELECT id, title, model, cwd FROM sessions WHERE ended_at IS NULL"):
            last = conn.execute("SELECT role, finish_reason, timestamp FROM messages WHERE session_id = ? "
                                "AND role IN ('user', 'assistant', 'tool') ORDER BY id DESC LIMIT 1", (key,)).fetchone()
            if not last or now - last[2] > OPEN_SECONDS:
                continue
            role, finish, at = last
            replied = role == "assistant" and finish == "stop"   # the turn is over: waiting for the next message
            folder = Path(cwd or "").name
            sessions.append({"name": str(title or folder or "Chat")[:80], "project": folder, "model": model, "at": at,
                             "status": "idle" if replied or now - at > QUIET_SECONDS else "working"})
    return sessions


def read_sessions(hermes_home: str | Path, now: float | None = None) -> dict[str, tuple[str, list[dict]]]:
    """Agent id -> (profile, its recent open sessions: working first, then newest)."""
    now = time.time() if now is None else now
    found = {}
    for profile, db in _profile_dbs(Path(hermes_home).expanduser()):
        try:
            sessions = _sessions(db, now)
        except (sqlite3.Error, TypeError, ValueError):
            continue   # locked, damaged, or a newer Hermes layout: the boards still show
        if sessions:
            sessions.sort(key=lambda s: (s["status"] != "working", -s["at"]))
            found[agent_id_for_profile(profile)] = (profile, sessions[:MAX_SESSIONS])
    return found


def add_sessions(state: dict, found: dict[str, tuple[str, list[dict]]]) -> None:
    """Puts chat sessions on the heroes. Someone mid-turn powers up, unless they're already working
    a board task. Every hero gets both keys, so the page forgets a chat that has ended."""
    present = {agent["id"] for agent in state["agents"]}
    for agent_id, (profile, _) in found.items():
        if agent_id not in present:
            state["agents"].append({"id": agent_id, "profile": profile, "tier": "worker", "sprite": agent_id,
                                    "status": "asleep", "form": form_for_status("asleep"), "guild_master": False,
                                    "activity": [], "task_id": None, "battle_role": None})
    for agent in state["agents"]:
        _, sessions = found.get(agent["id"], (None, []))
        working = any(s["status"] == "working" for s in sessions)
        chatting = working and agent["status"] != "working"
        agent.update(sessions=sessions, chatting=chatting)
        if chatting:
            agent.update(status="working", form=form_for_status("working"), task_id=None, battle_role=None)
        elif sessions and agent["status"] == "asleep":
            agent.update(status="idle", form=form_for_status("idle"))
