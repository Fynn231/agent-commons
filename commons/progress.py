"""XP and progression: a small ledger in this repo's own progress.db (never in ~/.hermes).

XP comes only from verified completions: a closed task with a real Hermes `completed` event. Each
is written down once, keyed on board + task + event id, and a task pays only once ever, so
completing, reopening and completing it again can't farm XP. XP already earned is kept if a task is
reopened. Levels and achievements are always worked out from the ledger, never stored.

If progress.db is lost, the next launch rebuilds it from whatever completions Hermes still has.
"""

from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "progress.db"
XP = {"low": 100, "medium": 150, "high": 200}   # harder = the task was blocked or crashed more often
HERO_STEP, GUILD_STEP = 100, 250   # XP from level 1 to 2; each level after that takes one step more
DAY = 24 * 3600
RECENT = 20   # newest victories sent to the page

SCHEMA = """CREATE TABLE IF NOT EXISTS victories (
    board TEXT NOT NULL, task_id TEXT NOT NULL, event_id INTEGER NOT NULL,
    agent_id TEXT, profile TEXT,            -- NULL: nobody was assigned, so only the guild gains XP
    title TEXT NOT NULL, difficulty TEXT NOT NULL, xp INTEGER NOT NULL, completed_at INTEGER NOT NULL,
    PRIMARY KEY (board, task_id, event_id),
    UNIQUE (board, task_id))"""
COLUMNS = ("board", "task_id", "event_id", "agent_id", "profile", "title", "difficulty", "xp", "completed_at")


def level_for(xp: int, step: int = HERO_STEP) -> dict:
    level = 1
    while xp >= step * level * (level + 1) // 2:
        level += 1
    start = step * level * (level - 1) // 2
    return {"xp": xp, "level": level, "into": xp - start, "needed": step * level}


# id, name, how to earn it, and whether the victories so far (oldest first) have earned it.
ACHIEVEMENTS = (
    ("first_victory", "First Victory", "Complete a task", lambda v: len(v) >= 1),
    ("comeback", "Comeback", "Complete a task that had been blocked or crashed", lambda v: v[-1]["difficulty"] != "low"),
    ("giant_slayer", "Giant Slayer", "Complete a task that hit three or more setbacks", lambda v: v[-1]["difficulty"] == "high"),
    ("party_up", "Party Up", "Two different heroes complete a task", lambda v: len({x["agent_id"] for x in v} - {None}) >= 2),
    ("hat_trick", "Hat Trick", "Complete three tasks within 24 hours",
     lambda v: len(v) >= 3 and v[-1]["completed_at"] - v[-3]["completed_at"] <= DAY),
    ("world_tour", "World Tour", "Complete a task on four different boards", lambda v: len({x["board"] for x in v}) >= 4),
    ("monster_hunter", "Monster Hunter", "Complete 10 tasks", lambda v: len(v) >= 10),
    ("living_legend", "Living Legend", "Complete 50 tasks", lambda v: len(v) >= 50),
)


def summarize(victories: list[dict]) -> dict:
    """Pure function: the ledger -> levels, achievements and recent victories for the page."""
    victories = sorted(victories, key=lambda v: (v["completed_at"], v["board"], v["event_id"]))
    earned: dict[str, int] = {}
    heroes: dict[str, dict] = {}
    for i, victory in enumerate(victories):
        for key, _, _, test in ACHIEVEMENTS:
            if key not in earned and test(victories[:i + 1]):
                earned[key] = victory["completed_at"]
        if victory["agent_id"]:
            hero = heroes.setdefault(victory["agent_id"], {"profile": victory["profile"], "xp": 0, "victories": 0})
            hero["xp"] += victory["xp"]
            hero["victories"] += 1
    return {
        "heroes": {agent_id: {**hero, **level_for(hero["xp"])} for agent_id, hero in heroes.items()},
        "guild": {**level_for(sum(v["xp"] for v in victories), GUILD_STEP), "victories": len(victories)},
        "achievements": [{"id": key, "name": name, "how": how, "at": earned.get(key)} for key, name, how, _ in ACHIEVEMENTS],
        "recent": [{"id": f"{v['board']}/{v['task_id']}", "agent_id": v["agent_id"], "title": v["title"], "xp": v["xp"],
                    "at": v["completed_at"]} for v in reversed(victories[-RECENT:])],
    }


class Ledger:
    def __init__(self, path: str | Path = DEFAULT_PATH):
        self.path = Path(path)

    def record(self, completions: list[dict]) -> dict:
        """Writes down completions not seen before and returns the summary. Safe to call with the
        same completions forever, from several threads or several running worlds."""
        # A connection per call: sqlite connections shouldn't cross the server's threads.
        with closing(sqlite3.connect(self.path, timeout=5)) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute(SCHEMA)
            paid = {(r["board"], r["task_id"]) for r in conn.execute("SELECT board, task_id FROM victories")}
            new = [{**c, "xp": XP[c["difficulty"]]} for c in completions if (c["board"], c["task_id"]) not in paid]
            if new:
                with conn:
                    conn.executemany(f"INSERT OR IGNORE INTO victories ({', '.join(COLUMNS)}) "
                                     f"VALUES ({', '.join(':' + c for c in COLUMNS)})", new)
            return summarize([dict(r) for r in conn.execute("SELECT * FROM victories")])
