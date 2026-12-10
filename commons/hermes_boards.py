"""Read-only adapter: Avion's Hermes kanban boards -> the world's /state JSON.

Avion (Hermes) is the real orchestrator. This module only *watches* its boards at
~/.hermes/kanban/boards/<slug>/kanban.db and never writes to them.

Mapping (Hermes -> game):
  board               -> a region of the world (boss name is prefixed with the board name)
  task (open)         -> a boss; status ready/blocked/running/... -> boss state
  task assignee       -> the party member fighting it, as team lead ("attack"); powered up only
                         while it's running with a fresh heartbeat
  profile 'default'   -> Avion itself; Avion is always present as the guild master
  task_events         -> animations (claimed=powers up, worker_result=attack, completed=finisher,
                         blocked/crashed=boss counterattack, commented=speech bubble), plus each
                         boss's own history for replaying its fight

Honesty rule: Hermes records no progress percentage, and a worker_result is the worker's own
report. So a task boss's HP stays full until it is actually `completed`. The game shows projects, not
tasks: commons/projects.py turns these into one boss per board, whose HP is an estimate from each
task's stage, labelled as such. Bosses are never invented from self-reports.

Two more honest signals:
  difficulty  -> how often the task has really been blocked, crashed or given up on, not a guess
  completed   -> ids of tasks Hermes logged as `completed`. Only these bosses are defeated; a boss
                 that leaves any other way (archived, cancelled, unreadable board) just fades out
"""

from __future__ import annotations

import json
import sqlite3
import time
from collections import Counter
from pathlib import Path

from commons.progress import Ledger
from commons.store import BATTLE_ROLE_LABELS, form_for_status

GUILD_MASTER_ID = "avion"
AVION_PROFILES = frozenset({"default", "avion"})   # Hermes profiles that are Avion itself

# Task statuses that mean the boss is gone. Anything else (including statuses this adapter
# has never seen) counts as an open boss, so new Hermes states show up instead of vanishing.
CLOSED_STATUSES = frozenset({"done", "archived", "cancelled", "canceled", "deleted"})
BOSS_STATE = {"running": "in_battle", "blocked": "blocked"}   # everything else open -> "open"

# Hermes event kind -> world animation kind. Unlisted kinds (heartbeat, assigned, spawned...)
# are bookkeeping noise and are not animated.
EVENT_KINDS = {
    "claimed": "started",
    "worker_result": "progress",
    "completed": "done",
    "blocked": "error",
    "crashed": "error",
    "gave_up": "error",
    "block_loop_detected": "error",
    "timed_out": "error",
    "commented": "finding",
    "unblocked": "help",
}

SETBACK_KINDS = tuple(kind for kind, animation in EVENT_KINDS.items() if animation == "error")
OUTCOME_KINDS = frozenset({"completed", *SETBACK_KINDS})
STORY_KINDS = ("claimed", "worker_result", "unblocked", *OUTCOME_KINDS)   # the events of a fight
HISTORY_LENGTH = 6          # story events kept per boss, for replaying its fight
SAME_SETBACK_SECONDS = 5    # Hermes logs "crashed" and "gave_up" together; that's one setback
LOG_LENGTH = 8              # latest events shown in a boss's or hero's info panel
MAX_COMPLETED = 50   # newest completed ids sent, so the page can tell a defeat from a withdrawal
HEARTBEAT_FRESH_SECONDS = 15 * 60   # a running task with no heartbeat for this long is stale


def agent_id_for_profile(profile: str | None) -> str | None:
    if not profile:
        return None
    return GUILD_MASTER_ID if profile.lower() in AVION_PROFILES else profile


def _connect_read_only(db_path: Path) -> sqlite3.Connection:
    # mode=ro never modifies the database. If the WAL index can't be opened read-only
    # (permissions), fall back to immutable=1, which skips WAL and may miss the newest writes.
    for flags in ("mode=ro", "mode=ro&immutable=1"):
        conn = sqlite3.connect(f"file:{db_path}?{flags}", uri=True, timeout=2)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("SELECT 1 FROM tasks LIMIT 1")
            return conn
        except sqlite3.DatabaseError:   # also covers corrupt files ("file is not a database")
            conn.close()
    raise sqlite3.DatabaseError(f"cannot read {db_path}")


def _board_name(board_dir: Path) -> str:
    try:
        return json.loads((board_dir / "board.json").read_text()).get("name") or board_dir.name
    except (OSError, ValueError):
        return board_dir.name


def find_boards(hermes_home: str | Path) -> list[Path] | None:
    """Every board folder, or None if Hermes's boards can't be reached at all."""
    try:
        return sorted(p for p in (Path(hermes_home).expanduser() / "kanban" / "boards").iterdir() if (p / "kanban.db").is_file())
    except OSError:   # missing, or not ours to read
        return None


def read_boards(hermes_home: str | Path, recent_events: int = 40) -> list[dict]:
    """Snapshot every readable board. Unreadable or malformed boards are skipped, not fatal."""
    snapshots = []
    for board_dir in find_boards(hermes_home) or []:
        try:
            conn = _connect_read_only(board_dir / "kanban.db")
        except sqlite3.DatabaseError:
            continue
        try:
            tasks = [dict(r) for r in conn.execute(
                "SELECT id, title, assignee, status, created_at, started_at, completed_at, "
                "last_heartbeat_at FROM tasks")]
            counts = {r["task_id"]: r for r in conn.execute(
                f"SELECT task_id, COUNT(*) AS setbacks FROM task_events WHERE kind IN ({','.join('?' * len(SETBACK_KINDS))}) "
                "GROUP BY task_id", SETBACK_KINDS)}
            for task in tasks:
                task["setbacks"] = counts[task["id"]]["setbacks"] if task["id"] in counts else 0
            events = [dict(r) for r in conn.execute(
                "SELECT e.id, e.task_id, e.kind, e.created_at, t.assignee FROM task_events e "
                "LEFT JOIN tasks t ON t.id = e.task_id ORDER BY e.id DESC LIMIT ?", (recent_events,))]
            log = [dict(r) for r in conn.execute(
                "SELECT id, task_id, kind, created_at FROM task_events WHERE kind != 'heartbeat' ORDER BY id")]
        except sqlite3.DatabaseError:
            continue   # missing table/column: a board from an older or newer Hermes schema
        finally:
            conn.close()
        snapshots.append({"slug": board_dir.name, "name": _board_name(board_dir),
                          "tasks": tasks, "events": events, "log": log,
                          "story": [e for e in log if e["kind"] in STORY_KINDS]})
    return snapshots


def _boss_priority(task: dict) -> tuple:
    # Show what matters first: active fights, then stuck ones, then waiting ones; newest first.
    rank = {"running": 0, "blocked": 1}.get(task["status"], 2)
    return (rank, -(task["created_at"] or 0))


def _tell_story(events: list[dict]) -> dict[str, list[dict]]:
    """Task id -> its fight so far, oldest first, as {id, kind, content, at}.

    Hermes usually logs worker_result a few seconds *after* the run's outcome. That's the closing
    report of a fight already over, so it's a "report", not another attack. A task blocked before
    anyone claimed it was "parked": nobody was fighting, so the boss has nobody to strike.
    """
    stories: dict[str, list[dict]] = {}
    for event in events:
        story = stories.setdefault(event["task_id"], [])
        kind = EVENT_KINDS[event["kind"]]
        if event["kind"] == "worker_result" and story and story[-1]["content"] in OUTCOME_KINDS:
            kind = "report"
        elif event["kind"] == "blocked" and not any(e["kind"] == "started" for e in story):
            kind = "parked"
        story.append({"id": event["id"], "kind": kind, "content": event["kind"], "at": event["created_at"]})
    return stories


def _history(story: list[dict]) -> list[dict]:
    """The current fight, ready to replay: closing reports go before their outcome, as the attack
    they report on, and one setback logged twice counts once. A reopened task starts afresh."""
    fight: list[dict] = []
    for event in story:
        beat = {k: event[k] for k in ("kind", "content", "at")}
        last = fight[-1] if fight else None
        if event["content"] == "completed":
            fight = []
        elif event["kind"] == "report":
            if last and last["kind"] == "error":
                fight.insert(-1, {**beat, "kind": "progress", "at": last["at"]})
        elif last and beat["kind"] == last["kind"] == "error" and beat["at"] - last["at"] <= SAME_SETBACK_SECONDS:
            fight[-1] = beat
        else:
            fight.append(beat)
    return fight[-HISTORY_LENGTH:]


def _task_logs(board: dict) -> dict[str, list[dict]]:
    """Task id -> its latest events, newest first. Only what happened and when, never the contents."""
    logs: dict[str, list[dict]] = {}
    for event in reversed(board["log"]):
        log = logs.setdefault(event["task_id"], [])
        if len(log) < LOG_LENGTH:
            log.append({"kind": event["kind"], "at": event["created_at"]})
    return logs


def hero_activity(boards: list[dict]) -> dict[str, list[dict]]:
    """Agent id -> the latest events on the tasks assigned to them, newest first."""
    activity: dict[str, list[dict]] = {}
    for board in boards:
        tasks = {task["id"]: task for task in board["tasks"]}
        for event in board["log"]:
            task = tasks.get(event["task_id"])
            agent_id = agent_id_for_profile(task["assignee"]) if task else None
            if agent_id and event["kind"] in EVENT_KINDS:
                activity.setdefault(agent_id, []).append({"kind": event["kind"], "at": event["created_at"], "title": task["title"]})
    return {agent_id: sorted(events, key=lambda e: e["at"], reverse=True)[:LOG_LENGTH] for agent_id, events in activity.items()}


def _difficulty(setbacks: int) -> str:
    return "high" if setbacks >= 3 else "medium" if setbacks else "low"


def _completed_ids(boards: list[dict]) -> list[str]:
    done = sorted(verified_completions(boards), key=lambda c: c["completed_at"], reverse=True)
    return [f"{c['board']}/{c['task_id']}" for c in done[:MAX_COMPLETED]]


def verified_completions(boards: list[dict]) -> list[dict]:
    """Every task that is closed, not reopened, and has a real `completed` event: what XP is paid for."""
    found = []
    for board in boards:
        events: dict[str, list[dict]] = {}
        for event in board["story"]:
            events.setdefault(event["task_id"], []).append(event)
        for task in board["tasks"]:
            history = events.get(task["id"], [])
            wins = [e for e in history if e["kind"] == "completed"]
            if task["status"] not in ("done", "archived") or not task["completed_at"] or not wins:
                continue
            setbacks = sum(e["kind"] in SETBACK_KINDS and e["id"] < wins[-1]["id"] for e in history)
            found.append({"board": board["slug"], "task_id": task["id"], "event_id": wins[-1]["id"], "title": task["title"],
                          "agent_id": agent_id_for_profile(task["assignee"]), "profile": task["assignee"] or None,
                          "difficulty": _difficulty(setbacks), "completed_at": wins[-1]["created_at"]})
    return found


def build_world_state(boards: list[dict], now: float | None = None) -> dict:
    """Pure function: board snapshots -> the same /state shape the world client already reads."""
    now = time.time() if now is None else now
    agents: dict[str, dict] = {GUILD_MASTER_ID: {
        "id": GUILD_MASTER_ID, "profile": "default", "tier": "guild_master", "sprite": "avion", "status": "idle",
        "guild_master": True, "task_id": None, "battle_role": None}}

    stories = {board["slug"]: _tell_story(board["story"]) for board in boards}
    logs = {board["slug"]: _task_logs(board) for board in boards}
    open_tasks = []
    for board in boards:
        for task in board["tasks"]:
            if task["status"] in CLOSED_STATUSES:
                continue
            open_tasks.append({**task, "board": board})
            agent_id = agent_id_for_profile(task["assignee"])
            if agent_id and agent_id not in agents:
                agents[agent_id] = {"id": agent_id, "profile": task["assignee"], "tier": "worker", "sprite": agent_id,
                                    "status": "asleep", "guild_master": False,
                                    "task_id": None, "battle_role": None}

    bosses = []
    for task in sorted(open_tasks, key=_boss_priority):
        boss_id = f"{task['board']['slug']}/{task['id']}"
        agent_id = agent_id_for_profile(task["assignee"])
        stale = (task["status"] == "running" and task["last_heartbeat_at"] is not None
                 and now - task["last_heartbeat_at"] > HEARTBEAT_FRESH_SECONDS)
        bosses.append({
            "task_id": boss_id,
            "board": task["board"]["slug"],
            "title": task["title"],
            "name": f"{task['board']['name']}: {task['title']}",
            "difficulty": _difficulty(max(task["setbacks"], task["status"] == "blocked")),
            "state": BOSS_STATE.get(task["status"], "open"),
            "hermes_status": task["status"],
            "stale": stale,
            "assignee": task["assignee"] or None,
            "created_at": task["created_at"],
            "heartbeat_at": task["last_heartbeat_at"],
            "log": logs[task["board"]["slug"]].get(task["id"], []),
            "hp": 100,   # see module docstring: no verified progress signal exists
            "history": _history(stories[task["board"]["slug"]].get(task["id"], [])),
            "party": {agent_id: BATTLE_ROLE_LABELS["lead"]} if agent_id else {},
        })
        # The guild master leaves his hall only for a task he's really running, not for parked ones.
        if agent_id and (agent_id != GUILD_MASTER_ID or task["status"] == "running"):
            agent = agents[agent_id]
            # Strongest state wins when an agent has several tasks: working > blocked > idle.
            status = {"running": "working", "blocked": "blocked"}.get(task["status"], "idle")
            if stale:
                status = "blocked"
            if _status_rank(status) > _status_rank(agent["status"]):
                agent.update(status=status, task_id=boss_id, battle_role=BATTLE_ROLE_LABELS["lead"])

    activity = hero_activity(boards)
    for agent in agents.values():
        agent["activity"] = activity.get(agent["id"], [])
        # Only someone really working powers up: a blocked or silent task has nobody fighting it.
        agent["form"] = form_for_status("idle" if agent["status"] == "blocked" else agent["status"])

    events = []
    for board in boards:
        told = {e["id"]: e["kind"] for story in stories[board["slug"]].values() for e in story}
        for event in board["events"]:
            kind = told.get(event["id"]) or EVENT_KINDS.get(event["kind"])
            if kind is None:
                continue
            events.append({
                # Globally ordered numeric id across boards (the client animates ids it hasn't
                # seen yet): timestamp first, then the board-local id to break ties.
                "id": int(event["created_at"]) * 1_000_000 + event["id"] % 1_000_000,
                "agent_id": agent_id_for_profile(event["assignee"]) or GUILD_MASTER_ID,
                "task_id": f"{board['slug']}/{event['task_id']}",
                "kind": kind,
                "content": event["kind"],
            })
    events.sort(key=lambda e: e["id"], reverse=True)

    return {"agents": list(agents.values()), "bosses": bosses, "recent_events": events[:20],
            "completed": _completed_ids(boards),
            "boards": _board_totals(boards, bosses)}


def _board_totals(boards: list[dict], bosses: list[dict]) -> list[dict]:
    """Each board with how many of its quests are done. Only verified completions count as done;
    a task that was archived or cancelled is neither done nor still to do."""
    done = Counter(c["board"] for c in verified_completions(boards))
    left = Counter(b["board"] for b in bosses)
    return [{"slug": b["slug"], "name": b["name"], "done": done[b["slug"]], "total": done[b["slug"]] + left[b["slug"]]}
            for b in boards]


def _status_rank(status: str) -> int:
    return {"asleep": 0, "idle": 1, "blocked": 2, "working": 3}[status]


def hermes_world_state(hermes_home: str | Path = "~/.hermes", ledger: Ledger | None = None) -> dict:
    boards = read_boards(hermes_home)
    state = build_world_state(boards)
    state["connection"] = _connection(find_boards(hermes_home), boards)
    if ledger:
        try:
            state["progress"] = ledger.record(verified_completions(boards))
        except sqlite3.Error:   # a locked or damaged ledger hides XP for now; the world goes on
            return state
        add_resting_heroes(state, hero_activity(boards))
    return state


def _connection(found: list[Path] | None, boards: list[dict]) -> dict:
    """Whether the boards can be read. It can't tell if Avion is running, only when a board last changed."""
    unreadable = sorted({p.name for p in found or []} - {b["slug"] for b in boards})
    return {"ok": found is not None and not (unreadable and not boards), "unreadable": unreadable,
            "last_activity": max((e["created_at"] for b in boards for e in b["events"]), default=None)}


def add_resting_heroes(state: dict, activity: dict[str, list[dict]]) -> None:
    """Heroes who have earned XP but have no open task still live here: they're asleep in the dorms."""
    present = {agent["id"] for agent in state["agents"]}
    for agent_id, hero in state["progress"]["heroes"].items():
        if agent_id not in present:
            state["agents"].append({"id": agent_id, "profile": hero["profile"], "tier": "worker", "sprite": agent_id,
                                    "status": "asleep", "form": form_for_status("asleep"), "guild_master": False,
                                    "activity": activity.get(agent_id, []),
                                    "task_id": None, "battle_role": None})
