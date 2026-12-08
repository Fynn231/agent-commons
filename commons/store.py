"""SQLite-backed shared state, with tier and battle-role checks on every agent action.

Permission model:
  * tier (per agent) is the cost class and decides WHICH tools exist for it.
    Only scout-tier agents may read the raw event feed; everyone else gets digests.
  * role (per task) decides WHAT an agent may do to a specific boss:
    only the lead finishes the attack, only defense approves or rejects it.
"""

from __future__ import annotations

import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = (Path(__file__).with_name("schema.sql")).read_text()

TIER_PERMISSIONS: dict[str, frozenset[str]] = {
    "scout": frozenset({"read_events", "write_digest", "get_digest", "search_notes", "post_event"}),
    "worker": frozenset({"get_digest", "search_notes", "post_event", "write_note",
                         "report_progress", "complete_task", "submit_review", "request_help"}),
}
TIER_PERMISSIONS["lead"] = TIER_PERMISSIONS["worker"]

# How the game labels each role in a boss fight.
BATTLE_ROLE_LABELS = {"lead": "attack", "defense": "defense", "scout": "scouting", "support": "support"}

MAX_EVENT_CHARS = 4000
MAX_DIGEST_CHARS = 2500   # roughly 350 words: keeps what big models read small
NOTE_PREVIEW_CHARS = 500
REJECTED_PROGRESS_CAP = 70  # a rejected review "heals" the boss back to at least 30 HP


class CommonsError(Exception):
    """An action that is invalid in the current state (wrong task state, unknown id...)."""


class PermissionDenied(CommonsError):
    """The agent's tier or battle role does not allow this action."""


def form_for_status(status: str) -> str:
    """Resting agents appear as kid sprites; working ones power up."""
    return "kid" if status in ("asleep", "idle") else "full_power"


def _fts_query(raw: str) -> str:
    # Quote every word so user text can't inject FTS5 syntax (AND, NEAR, "*", stray quotes).
    terms = re.findall(r"\w+", raw.lower())
    return " OR ".join(f'"{term}"' for term in terms)


class CommonsStore:
    def __init__(self, db_path: str | Path):
        # Autocommit mode; multi-statement changes use _transaction() explicitly.
        # check_same_thread=False because the MCP library runs tool calls on worker
        # threads; callers that share a store across threads must serialize access
        # (server.py does this with a lock).
        self.conn = sqlite3.connect(str(db_path), timeout=10, isolation_level=None,
                                    check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        # WAL lets the world server and dispatcher read while an agent process writes.
        self.conn.execute("PRAGMA journal_mode = WAL")
        self.conn.executescript(SCHEMA)

    def close(self) -> None:
        self.conn.close()

    @contextmanager
    def _transaction(self):
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            yield
        except BaseException:
            self.conn.execute("ROLLBACK")
            raise
        self.conn.execute("COMMIT")

    # ---------- lookups and guards ----------

    def _agent(self, agent_id: str) -> sqlite3.Row:
        row = self.conn.execute("SELECT * FROM agents WHERE id = ?", (agent_id,)).fetchone()
        if row is None:
            raise CommonsError(f"unknown agent {agent_id!r}")
        return row

    def _task(self, task_id: int) -> sqlite3.Row:
        row = self.conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if row is None:
            raise CommonsError(f"unknown task {task_id}")
        return row

    def _role(self, task_id: int, agent_id: str) -> str | None:
        row = self.conn.execute(
            "SELECT role FROM task_party WHERE task_id = ? AND agent_id = ?", (task_id, agent_id)
        ).fetchone()
        return row["role"] if row else None

    def allowed_tools(self, agent_id: str) -> frozenset[str]:
        return TIER_PERMISSIONS[self._agent(agent_id)["tier"]]

    def _require_tool(self, agent_id: str, tool: str) -> None:
        if tool not in self.allowed_tools(agent_id):
            raise PermissionDenied(f"{agent_id} ({self._agent(agent_id)['tier']} tier) may not {tool}")

    def _require_member(self, task_id: int, agent_id: str, role: str | None = None) -> None:
        self._task(task_id)
        actual = self._role(task_id, agent_id)
        if actual is None:
            raise PermissionDenied(f"{agent_id} is not in the party for task {task_id}")
        if role is not None and actual != role:
            raise PermissionDenied(f"{agent_id} is {actual} on task {task_id}; this needs {role}")

    def _insert_event(self, agent_id: str, task_id: int, kind: str, content: str) -> int:
        cur = self.conn.execute(
            "INSERT INTO events (agent_id, task_id, kind, content) VALUES (?, ?, ?, ?)",
            (agent_id, task_id, kind, content[:MAX_EVENT_CHARS]),
        )
        return cur.lastrowid

    # ---------- dispatcher / human operations (no agent permission checks) ----------

    def upsert_agent(self, agent_id: str, provider: str, model: str, tier: str, sprite: str = "") -> None:
        if tier not in TIER_PERMISSIONS:
            raise CommonsError(f"unknown tier {tier!r}")
        # Status is left alone on update so re-registering doesn't wake or sleep anyone.
        self.conn.execute(
            """INSERT INTO agents (id, provider, model, tier, sprite) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, model = excluded.model,
                                             tier = excluded.tier, sprite = excluded.sprite""",
            (agent_id, provider, model, tier, sprite),
        )

    def set_status(self, agent_id: str, status: str) -> None:
        self._agent(agent_id)
        self.conn.execute("UPDATE agents SET status = ? WHERE id = ?", (status, agent_id))

    def create_task(self, title: str, body: str = "", difficulty: str = "low",
                    parent_task_id: int | None = None) -> int:
        if not title.strip():
            raise CommonsError("task title is empty")
        cur = self.conn.execute(
            "INSERT INTO tasks (title, body, difficulty, parent_task_id) VALUES (?, ?, ?, ?)",
            (title.strip(), body, difficulty, parent_task_id),
        )
        return cur.lastrowid

    def assign(self, task_id: int, agent_id: str, role: str) -> None:
        self._task(task_id)
        agent = self._agent(agent_id)
        if role == "scout" and agent["tier"] != "scout":
            # Keeps the "only cheap models read the feed" guarantee tied to roles too.
            raise CommonsError("only scout-tier agents can take the scout role")
        if role != "scout" and agent["tier"] == "scout":
            raise CommonsError("scout-tier agents can only take the scout role")
        try:
            self.conn.execute(
                "INSERT INTO task_party (task_id, agent_id, role) VALUES (?, ?, ?)",
                (task_id, agent_id, role),
            )
        except sqlite3.IntegrityError as exc:
            raise CommonsError(f"cannot assign {agent_id} as {role} on task {task_id}: {exc}") from exc

    def party(self, task_id: int) -> dict[str, str]:
        """agent_id -> role for a task."""
        rows = self.conn.execute(
            "SELECT agent_id, role FROM task_party WHERE task_id = ?", (task_id,)
        ).fetchall()
        return {r["agent_id"]: r["role"] for r in rows}

    def tasks_in_state(self, *states: str) -> list[sqlite3.Row]:
        marks = ",".join("?" * len(states))
        return self.conn.execute(
            f"SELECT * FROM tasks WHERE state IN ({marks}) ORDER BY id", states
        ).fetchall()

    def start_battle(self, task_id: int) -> None:
        cur = self.conn.execute(
            "UPDATE tasks SET state = 'in_battle' WHERE id = ? AND state = 'open'", (task_id,)
        )
        if cur.rowcount == 0:
            raise CommonsError(f"task {task_id} is not open")

    def record_lead_attempt(self, task_id: int) -> int:
        self.conn.execute("UPDATE tasks SET attempts = attempts + 1 WHERE id = ?", (task_id,))
        return self._task(task_id)["attempts"]

    def fail_task(self, task_id: int, reason: str) -> None:
        self.conn.execute(
            "UPDATE tasks SET state = 'failed', result = ? WHERE id = ? AND state NOT IN ('done', 'failed')",
            (reason, task_id),
        )

    def task_needs_digest(self, task_id: int) -> bool:
        latest_event = self.conn.execute(
            "SELECT MAX(id) AS m FROM events WHERE task_id = ?", (task_id,)
        ).fetchone()["m"]
        if latest_event is None:
            return False
        covered = self.conn.execute(
            "SELECT MAX(covers_events_through) AS m FROM digests WHERE task_id = ?", (task_id,)
        ).fetchone()["m"]
        return covered is None or covered < latest_event

    # ---------- agent tools (tier + role checked) ----------

    def post_event(self, agent_id: str, task_id: int, kind: str, content: str) -> int:
        self._require_tool(agent_id, "post_event")
        self._require_member(task_id, agent_id)
        if kind in ("done", "review", "progress", "help"):
            # These kinds are written by the dedicated tools so state and feed can't disagree.
            raise CommonsError(f"use the dedicated tool instead of posting a {kind!r} event")
        try:
            return self._insert_event(agent_id, task_id, kind, content)
        except sqlite3.IntegrityError as exc:
            raise CommonsError(f"invalid event kind {kind!r}") from exc

    def report_progress(self, agent_id: str, task_id: int, percent: int, summary: str = "") -> int:
        self._require_tool(agent_id, "report_progress")
        self._require_member(task_id, agent_id, role="lead")
        if self._task(task_id)["state"] != "in_battle":
            raise CommonsError(f"task {task_id} is not in battle")
        # Cap below 100: only complete_task (and review) may finish a boss.
        percent = max(0, min(99, int(percent)))
        with self._transaction():
            self.conn.execute("UPDATE tasks SET progress = ? WHERE id = ?", (percent, task_id))
            self._insert_event(agent_id, task_id, "progress", f"{percent}% {summary}".strip())
        return 100 - percent

    def complete_task(self, agent_id: str, task_id: int, result: str) -> str:
        self._require_tool(agent_id, "complete_task")
        self._require_member(task_id, agent_id, role="lead")
        if self._task(task_id)["state"] != "in_battle":
            raise CommonsError(f"task {task_id} is not in battle (already finished or under review?)")
        has_defense = "defense" in self.party(task_id).values()
        # With a defender, the boss is only staggered until the review lands the final hit.
        new_state, progress = ("in_review", 95) if has_defense else ("done", 100)
        with self._transaction():
            self.conn.execute(
                "UPDATE tasks SET state = ?, progress = ?, result = ? WHERE id = ?",
                (new_state, progress, result, task_id),
            )
            self._insert_event(agent_id, task_id, "done", result)
        return new_state

    def submit_review(self, agent_id: str, task_id: int, approved: bool, comments: str) -> str:
        self._require_tool(agent_id, "submit_review")
        self._require_member(task_id, agent_id, role="defense")
        task = self._task(task_id)
        if task["state"] != "in_review":
            raise CommonsError(f"task {task_id} is not awaiting review")
        if approved:
            new_state, progress = "done", 100
        else:
            new_state, progress = "in_battle", min(task["progress"], REJECTED_PROGRESS_CAP)
        verdict = "approved" if approved else "rejected"
        with self._transaction():
            self.conn.execute(
                "UPDATE tasks SET state = ?, progress = ? WHERE id = ?", (new_state, progress, task_id)
            )
            self._insert_event(agent_id, task_id, "review", f"{verdict}: {comments}")
        return new_state

    def request_help(self, agent_id: str, task_id: int, question: str) -> int:
        self._require_tool(agent_id, "request_help")
        self._require_member(task_id, agent_id)
        with self._transaction():
            help_task = self.create_task(f"Help: {question[:80]}", question, "low", parent_task_id=task_id)
            self._insert_event(agent_id, task_id, "help", f"task {help_task}: {question}")
        return help_task

    def write_note(self, agent_id: str, task_id: int | None, title: str, body: str,
                   source: str = "", tags: str = "") -> int:
        self._require_tool(agent_id, "write_note")
        if task_id is not None:
            self._require_member(task_id, agent_id)
        with self._transaction():
            cur = self.conn.execute(
                "INSERT INTO notes (author, task_id, title, body, source, tags) VALUES (?, ?, ?, ?, ?, ?)",
                (agent_id, task_id, title, body, source, tags),
            )
            self.conn.execute(
                "INSERT INTO notes_fts (title, body, tags, note_id) VALUES (?, ?, ?, ?)",
                (title, body, tags, cur.lastrowid),
            )
        return cur.lastrowid

    def search_notes(self, agent_id: str, query: str, limit: int = 5) -> list[dict]:
        self._require_tool(agent_id, "search_notes")
        match = _fts_query(query)
        if not match:
            return []
        rows = self.conn.execute(
            """SELECT n.id, n.author, n.title, n.body, n.source
               FROM notes_fts f JOIN notes n ON n.id = f.note_id
               WHERE notes_fts MATCH ? ORDER BY bm25(notes_fts) LIMIT ?""",
            (match, max(1, min(limit, 5))),
        ).fetchall()
        return [
            {**dict(r), "body": r["body"][:NOTE_PREVIEW_CHARS]} for r in rows
        ]

    def read_events(self, agent_id: str, task_id: int, since_id: int = 0, limit: int = 200) -> list[dict]:
        self._require_tool(agent_id, "read_events")
        rows = self.conn.execute(
            """SELECT id, agent_id, kind, content, created_at FROM events
               WHERE task_id = ? AND id > ? ORDER BY id LIMIT ?""",
            (task_id, since_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]

    def write_digest(self, agent_id: str, task_id: int, body: str, covers_events_through: int) -> int:
        self._require_tool(agent_id, "write_digest")
        self._task(task_id)
        cur = self.conn.execute(
            "INSERT INTO digests (task_id, body, covers_events_through) VALUES (?, ?, ?)",
            (task_id, body[:MAX_DIGEST_CHARS], covers_events_through),
        )
        return cur.lastrowid

    def get_digest(self, agent_id: str, task_id: int) -> str:
        self._require_tool(agent_id, "get_digest")
        row = self.conn.execute(
            "SELECT body FROM digests WHERE task_id = ? ORDER BY id DESC LIMIT 1", (task_id,)
        ).fetchone()
        return row["body"] if row else ""

    # ---------- world view (read-only, no model content beyond short snippets) ----------

    def world_state(self, recent_events: int = 20) -> dict:
        agents = []
        for a in self.conn.execute("SELECT * FROM agents ORDER BY id").fetchall():
            engagement = self.conn.execute(
                """SELECT p.task_id, p.role FROM task_party p JOIN tasks t ON t.id = p.task_id
                   WHERE p.agent_id = ? AND t.state IN ('in_battle', 'in_review')
                   ORDER BY p.task_id DESC LIMIT 1""",
                (a["id"],),
            ).fetchone()
            agents.append({
                "id": a["id"], "tier": a["tier"], "sprite": a["sprite"], "status": a["status"],
                "form": form_for_status(a["status"]),
                "task_id": engagement["task_id"] if engagement else None,
                "battle_role": BATTLE_ROLE_LABELS[engagement["role"]] if engagement else None,
            })
        bosses = [
            {"task_id": t["id"], "name": t["title"], "difficulty": t["difficulty"], "state": t["state"],
             "hp": 100 - t["progress"],
             "party": {aid: BATTLE_ROLE_LABELS[role] for aid, role in self.party(t["id"]).items()}}
            for t in self.tasks_in_state("open", "in_battle", "in_review")
        ]
        # Short snippets only: the game animates on event kinds (hits, errors, reviews).
        events = [
            {**dict(r), "content": r["content"][:120]}
            for r in self.conn.execute(
                "SELECT id, agent_id, task_id, kind, content FROM events ORDER BY id DESC LIMIT ?",
                (recent_events,),
            ).fetchall()
        ]
        completed = [t["id"] for t in self.tasks_in_state("done")][-50:]   # approved in review: really defeated
        return {"agents": agents, "bosses": bosses, "recent_events": events, "completed": completed}
