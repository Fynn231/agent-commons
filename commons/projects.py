"""Projects and goals as bosses (decided with Fynn, Dec 9, 2026).

Each Avion board is one project, and one boss. Its HP is an estimate of how far the project has got,
worked out from what Hermes records, never from a worker's own report:

  a task waiting, or blocked before anyone started    0%
  a task being worked on, or blocked partway          35%
  a task in review                                    75%
  a task verified completed                           100%

A project's estimate is the average over its tasks, done ones included, and its HP is 100 minus that.
The board's tasks are listed inside the project. XP still comes only from verified completions
(commons/hermes_boards.verified_completions); this only changes what the bosses show.

Goals (goals.json, optional) are bosses too: "35 applications today" loses HP for each one counted.
They read their source read-only and are counted, not estimated.
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

STAGE_SHARE = {"waiting": 0, "working": 35, "review": 75}
GOALS_FILE = Path(__file__).resolve().parent.parent / "goals.json"
GOALS_BOARD = "goals"
LOG_LENGTH = 8


def _started(task: dict) -> bool:
    return any(e.get("kind") == "started" for e in task.get("history", []))


def task_share(task: dict) -> int:
    """How far one open task has got, in percent, by its stage on the board."""
    status = task.get("hermes_status") or task.get("state")
    if status in ("review", "in_review"):
        return STAGE_SHARE["review"]
    if status in ("running", "in_battle") or (status == "blocked" and _started(task)):
        return STAGE_SHARE["working"]
    return STAGE_SHARE["waiting"]


def _project_state(tasks: list[dict]) -> tuple[str, str]:
    states = {t["state"] for t in tasks}
    for state, status in (("in_battle", "running"), ("in_review", "review")):
        if state in states:
            return state, status
    return ("blocked", "blocked") if states == {"blocked"} else ("open", "ready")


def to_projects(state: dict) -> dict:
    """Task bosses -> one boss per board. Pure: returns a new state, the input is left alone."""
    tasks_by_board: dict[str, list[dict]] = {}
    for boss in state["bosses"]:   # already in priority order: active fights first
        tasks_by_board.setdefault(boss["board"], []).append(boss)

    project_of = {}
    projects, cleared = [], []
    for board in state["boards"]:
        tasks = tasks_by_board.get(board["slug"], [])
        if not tasks:
            if board["done"]:
                cleared.append(board["slug"])
            continue
        shares = [task_share(t) for t in tasks]
        estimate = round((board["done"] * 100 + sum(shares)) / (board["done"] + len(tasks)))
        boss_state, status = _project_state(tasks)
        party = {}
        for t in tasks:
            party.update(t.get("party") or {})
            project_of[t["task_id"]] = board["slug"]
        working = [t for t in tasks if t["state"] == "in_battle"]
        log = sorted(({**e, "title": t["title"]} for t in tasks for e in t.get("log", [])), key=lambda e: e["at"], reverse=True)
        projects.append({
            "task_id": board["slug"], "kind": "project", "board": board["slug"],
            "title": board["name"], "name": board["name"],
            "estimate": estimate, "hp": 100 - estimate, "done": board["done"], "open": len(tasks),
            "state": boss_state, "hermes_status": status,
            "stale": bool(working) and all(t["stale"] for t in working),
            "difficulty": max((t["difficulty"] for t in tasks), key=["low", "medium", "high"].index),
            "assignee": None, "party": party,
            "created_at": min((t["created_at"] for t in tasks if t.get("created_at")), default=None),
            "log": log[:LOG_LENGTH],
            "history": tasks[0].get("history", []),   # the fight that matters most right now
            "tasks": [{"task_id": t["task_id"], "title": t["title"], "state": t["state"], "hermes_status": t.get("hermes_status"),
                       "stale": t["stale"], "started": _started(t), "estimate": share} for t, share in zip(tasks, shares)],
        })

    open_projects = {p["task_id"] for p in projects}
    events = []
    for event in state["recent_events"]:
        slug = event["task_id"].split("/", 1)[0]
        event = {**event, "task_id": slug}
        if event["content"] == "completed" and slug in open_projects:
            event["content"] = "task_completed"   # one task done: a hit, not the end of the project
        events.append(event)
    agents = [{**a, "task_id": project_of.get(a.get("task_id"), a.get("task_id"))} for a in state["agents"]]
    return {**state, "agents": agents, "bosses": projects, "recent_events": events,
            "completed": [*state["completed"], *cleared]}


# ---------- goals ----------

def count_vault_applications(source: Path, today: date) -> tuple[int, str | None]:
    """Applications recorded as sent today in the vault's Pipeline Records.json, and when the file
    says it was last brought up to date. Its daily metrics count user-confirmed applications;
    records count by their submitted date. The larger of the two, so nothing is counted twice."""
    data = json.loads(source.read_text(encoding="utf-8"))
    day = today.isoformat()
    metrics = data.get("daily_metrics") or {}
    from_metrics = int(metrics.get("applied_user_confirmed") or 0) if metrics.get("date") == day else 0
    from_records = sum(str(r.get("submitted_at") or "").startswith(day) for r in data.get("records") or [])
    return max(from_metrics, from_records), data.get("as_of")


COUNTERS = {"vault_applications": count_vault_applications}


def read_goals(path: Path = GOALS_FILE, today: date | None = None) -> tuple[list[dict], list[str]]:
    """Goal bosses, and the ids of goals already met today. No goals.json means no goals."""
    today = today or date.today()
    try:
        goals = json.loads(path.read_text(encoding="utf-8")).get("goals", [])
    except (OSError, ValueError):
        return [], []
    bosses, met = [], []
    for goal in goals:
        boss_id = f"{GOALS_BOARD}/{goal['id']}"
        try:
            count, as_of = COUNTERS[goal["count"]](Path(goal["source"]).expanduser(), today)
        except (OSError, ValueError, KeyError, TypeError):
            count, as_of = None, None   # unreadable source: shown as unknown, never as progress
        target = max(1, int(goal["target"]))
        if count is not None and count >= target:
            met.append(boss_id)
            continue
        bosses.append({
            "task_id": boss_id, "kind": "goal", "board": GOALS_BOARD, "title": goal["name"], "name": goal["name"],
            "count": count, "target": target, "period": goal.get("period", "day"), "as_of": as_of,
            "source": Path(goal["source"]).name,
            "hp": 100 - round(100 * (count or 0) / target), "state": "open", "hermes_status": "goal",
            "stale": False, "difficulty": "medium", "assignee": None, "party": {}, "log": [], "history": [],
        })
    return bosses, met


def add_goals(state: dict, path: Path = GOALS_FILE, today: date | None = None) -> dict:
    bosses, met = read_goals(path, today)
    if not bosses and not met:
        return state
    return {**state, "bosses": [*state["bosses"], *bosses], "completed": [*state["completed"], *met],
            "boards": [*state["boards"], {"slug": GOALS_BOARD, "name": "Goals", "done": 0, "total": 0}]}
