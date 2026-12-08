import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from commons.hermes_boards import GUILD_MASTER_ID, build_world_state, hermes_world_state, read_boards

# The subset of Hermes's kanban schema this adapter reads (Hermes 0.23.x has more columns).
SCHEMA = """
CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, assignee TEXT, status TEXT NOT NULL,
    created_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, last_heartbeat_at INTEGER);
CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id INTEGER,
    kind TEXT NOT NULL, payload TEXT, created_at INTEGER NOT NULL);
"""
NOW = 1_800_000_000


class HermesHome:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def board(self, slug, name=None, tasks=(), events=()):
        board_dir = self.root / "kanban" / "boards" / slug
        board_dir.mkdir(parents=True)
        if name:
            (board_dir / "board.json").write_text(json.dumps({"slug": slug, "name": name}))
        conn = sqlite3.connect(board_dir / "kanban.db")
        conn.executescript(SCHEMA)
        for t in tasks:
            conn.execute("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?)",
                         (t["id"], t.get("title", t["id"]), t.get("assignee"), t["status"],
                          t.get("created_at", NOW - 100), None, t.get("completed_at"), t.get("heartbeat")))
        for e in events:
            conn.execute("INSERT INTO task_events (task_id, kind, created_at) VALUES (?,?,?)",
                         (e["task"], e["kind"], e.get("at", NOW - 50)))
        conn.commit()
        conn.close()
        return board_dir / "kanban.db"

    def state(self):
        return build_world_state(read_boards(self.root), now=NOW)

    def close(self):
        self.tmp.cleanup()


class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.home = HermesHome()

    def tearDown(self):
        self.home.close()

    def agents(self, state):
        return {a["id"]: a for a in state["agents"]}

    def test_no_hermes_home_means_only_the_guild_master(self):
        state = build_world_state(read_boards(self.home.root / "missing"), now=NOW)
        self.assertEqual([a["id"] for a in state["agents"]], [GUILD_MASTER_ID])
        self.assertEqual(state["bosses"], [])
        self.assertEqual(self.agents(state)["avion"]["form"], "kid")

    def test_avion_working_becomes_full_power_team_lead(self):
        self.home.board("rd", "Avion R&D", tasks=[
            {"id": "t1", "title": "Ship it", "assignee": "default", "status": "running", "heartbeat": NOW - 30}])
        state = self.home.state()
        avion = self.agents(state)["avion"]
        self.assertEqual((avion["status"], avion["form"], avion["task_id"]), ("working", "full_power", "rd/t1"))
        boss = state["bosses"][0]
        self.assertEqual((boss["name"], boss["state"], boss["hp"]), ("Avion R&D: Ship it", "in_battle", 100))
        self.assertEqual(boss["party"], {"avion": "attack"})
        self.assertEqual((boss["board"], boss["title"], avion["profile"]), ("rd", "Ship it", "default"))

    def test_parked_tasks_do_not_pull_avion_out_of_the_guild_hall(self):
        self.home.board("rd", tasks=[{"id": "t1", "assignee": "default", "status": "blocked"},
                                     {"id": "t2", "assignee": "default", "status": "ready"}])
        state = self.home.state()
        avion = self.agents(state)["avion"]
        self.assertEqual((avion["status"], avion["form"], avion["task_id"]), ("idle", "kid", None))
        self.assertEqual(state["bosses"][0]["party"], {"avion": "attack"})

    def test_blocked_task_shields_boss_and_blocks_agent(self):
        self.home.board("rd", tasks=[{"id": "t1", "assignee": "curious", "status": "blocked"}])
        state = self.home.state()
        self.assertEqual(state["bosses"][0]["state"], "blocked")
        self.assertEqual(self.agents(state)["curious"]["status"], "blocked")
        self.assertEqual(self.agents(state)["curious"]["form"], "kid")   # not fighting: no battle form

    def test_closed_tasks_are_not_bosses_and_unknown_status_is_open(self):
        self.home.board("rd", tasks=[
            {"id": "done", "status": "done"}, {"id": "old", "status": "archived"},
            {"id": "new", "status": "triage_v2"}])
        bosses = self.home.state()["bosses"]
        self.assertEqual([(b["task_id"], b["state"]) for b in bosses], [("rd/new", "open")])

    def test_unassigned_task_has_empty_party(self):
        self.home.board("rd", tasks=[{"id": "t1", "assignee": None, "status": "ready"}])
        state = self.home.state()
        self.assertEqual(state["bosses"][0]["party"], {})
        self.assertEqual(len(state["agents"]), 1)

    def test_strongest_status_wins_across_tasks(self):
        self.home.board("a", tasks=[{"id": "t1", "assignee": "curious", "status": "ready"},
                                    {"id": "t2", "assignee": "curious", "status": "running", "heartbeat": NOW}])
        self.home.board("b", tasks=[{"id": "t3", "assignee": "curious", "status": "blocked"}])
        curious = self.agents(self.home.state())["curious"]
        self.assertEqual((curious["status"], curious["task_id"]), ("working", "a/t2"))

    def test_stale_running_task_is_shown_as_blocked(self):
        self.home.board("rd", tasks=[{"id": "t1", "assignee": "curious", "status": "running",
                                      "heartbeat": NOW - 3600}])
        state = self.home.state()
        self.assertTrue(state["bosses"][0]["stale"])
        self.assertEqual(self.agents(state)["curious"]["status"], "blocked")
        self.assertEqual(self.agents(state)["curious"]["form"], "kid")   # not fighting: no battle form

    def test_bosses_prioritise_active_then_blocked_and_show_every_open_task(self):
        self.home.board("rd", tasks=[
            {"id": "ready1", "status": "ready", "created_at": NOW - 10},
            {"id": "blocked1", "status": "blocked", "created_at": NOW - 900},
            {"id": "run1", "status": "running", "created_at": NOW - 999, "heartbeat": NOW},
            {"id": "ready2", "status": "ready", "created_at": NOW - 5}])
        ids = [b["task_id"] for b in self.home.state()["bosses"]]
        self.assertEqual(ids, ["rd/run1", "rd/blocked1", "rd/ready2", "rd/ready1"])

    def test_difficulty_comes_from_real_setbacks(self):
        self.home.board("rd", tasks=[{"id": t, "status": "ready"} for t in ("fresh", "stuck_once", "cursed")]
                        + [{"id": "blocked_silently", "status": "blocked"}],
                        events=[{"task": "fresh", "kind": "worker_result"}, {"task": "stuck_once", "kind": "blocked"}]
                        + [{"task": "cursed", "kind": k} for k in ("blocked", "crashed", "gave_up")])
        self.assertEqual({b["task_id"]: b["difficulty"] for b in self.home.state()["bosses"]},
                         {"rd/fresh": "low", "rd/stuck_once": "medium", "rd/cursed": "high", "rd/blocked_silently": "medium"})

    def test_only_tasks_hermes_logged_as_completed_count_as_defeated(self):
        done = {"status": "done", "completed_at": NOW - 5}
        self.home.board("rd", tasks=[
            {"id": "won", **done}, {"id": "won_then_archived", "status": "archived", "completed_at": NOW - 9},
            {"id": "no_event", **done}, {"id": "dropped", "status": "archived"}, {"id": "reopened", "status": "ready"}],
            events=[{"task": t, "kind": "completed"} for t in ("won", "won_then_archived", "reopened")])
        self.assertEqual(self.home.state()["completed"], ["rd/won", "rd/won_then_archived"])

    def test_events_map_kinds_drop_noise_and_order_across_boards(self):
        self.home.board("a", tasks=[{"id": "t1", "assignee": "default", "status": "running", "heartbeat": NOW}],
                        events=[{"task": "t1", "kind": "heartbeat", "at": NOW - 9},
                                {"task": "t1", "kind": "worker_result", "at": NOW - 5}])
        self.home.board("b", tasks=[{"id": "t2", "assignee": "curious", "status": "done"}],
                        events=[{"task": "t2", "kind": "completed", "at": NOW - 7},
                                {"task": "t2", "kind": "brand_new_kind", "at": NOW - 6}])
        events = self.home.state()["recent_events"]
        self.assertEqual([(e["agent_id"], e["kind"]) for e in events], [("avion", "progress"), ("curious", "done")])
        self.assertEqual(len({e["id"] for e in events}), len(events))
        self.assertGreater(events[0]["id"], events[1]["id"])

    def fight(self, *kinds, status="blocked"):
        home = HermesHome()
        self.addCleanup(home.close)
        home.board("rd", tasks=[{"id": "t1", "assignee": "curious", "status": status}],
                   events=[{"task": "t1", "kind": k, "at": NOW - 900 + at} for k, at in kinds])
        state = home.state()
        return ([e["kind"] for e in reversed(state["recent_events"])],
                [(e["kind"], e["content"]) for e in state["bosses"][0]["history"]])

    def test_a_report_after_the_outcome_is_not_another_attack(self):
        live, history = self.fight(("claimed", 0), ("blocked", 60), ("worker_result", 66))
        self.assertEqual(live, ["started", "error", "report"])
        self.assertEqual(history, [("started", "claimed"), ("progress", "worker_result"), ("error", "blocked")])

    def test_a_report_during_the_fight_is_an_attack_and_a_double_setback_counts_once(self):
        live, history = self.fight(("claimed", 0), ("worker_result", 5), ("crashed", 60), ("gave_up", 60))
        self.assertEqual(live, ["started", "progress", "error", "error"])
        self.assertEqual(history, [("started", "claimed"), ("progress", "worker_result"), ("error", "gave_up")])

    def test_a_task_blocked_before_anyone_claimed_it_was_parked(self):
        self.assertEqual(self.fight(("blocked", 0)), (["parked"], [("parked", "blocked")]))

    def test_a_reopened_task_starts_a_new_history(self):
        _, history = self.fight(("claimed", 0), ("completed", 9), ("worker_result", 12), ("claimed", 100), status="running")
        self.assertEqual(history, [("started", "claimed")])

    def test_panels_get_task_details_and_a_log_without_heartbeats(self):
        self.home.board("rd", tasks=[{"id": "t1", "title": "Ship it", "assignee": "curious", "status": "running", "heartbeat": NOW - 30}],
                        events=[{"task": "t1", "kind": k, "at": NOW - 90 + i} for i, k in
                                enumerate(["created", "claimed", "heartbeat", "commented"])])
        state = self.home.state()
        boss = state["bosses"][0]
        self.assertEqual((boss["assignee"], boss["heartbeat_at"]), ("curious", NOW - 30))
        self.assertEqual([e["kind"] for e in boss["log"]], ["commented", "claimed", "created"])
        self.assertEqual(self.agents(state)["curious"]["activity"][0], {"kind": "commented", "at": NOW - 87, "title": "Ship it"})
        self.assertEqual(self.agents(state)["avion"]["activity"], [])

    def test_connection_tells_missing_broken_and_empty_apart(self):
        connection = lambda home: hermes_world_state(home)["connection"]
        self.assertFalse(connection(self.home.root / "missing")["ok"])
        (self.home.root / "kanban" / "boards").mkdir(parents=True)
        self.assertTrue(connection(self.home.root)["ok"])   # Hermes is there, it just has no boards yet
        bad = self.home.root / "kanban" / "boards" / "broken"
        bad.mkdir()
        (bad / "kanban.db").write_bytes(b"not a database")
        self.assertFalse(connection(self.home.root)["ok"])
        self.home.board("ok", tasks=[{"id": "t1", "status": "ready"}], events=[{"task": "t1", "kind": "created", "at": NOW}])
        self.assertEqual(connection(self.home.root), {"ok": True, "unreadable": ["broken"], "last_activity": NOW})

    def test_boards_we_may_not_read_are_not_a_crash(self):
        self.home.board("rd")
        folder = self.home.root / "kanban" / "boards"
        folder.chmod(0)
        try:
            self.assertFalse(hermes_world_state(self.home.root)["connection"]["ok"])
        finally:
            folder.chmod(0o700)

    def test_malformed_board_is_skipped_not_fatal(self):
        bad = self.home.root / "kanban" / "boards" / "broken"
        bad.mkdir(parents=True)
        (bad / "kanban.db").write_bytes(b"not a database")
        self.home.board("ok", tasks=[{"id": "t1", "status": "ready"}])
        self.assertEqual([b["slug"] for b in self.home.state()["boards"]], ["ok"])

    def test_board_name_falls_back_to_slug(self):
        self.home.board("career-track", tasks=[{"id": "t1", "status": "ready"}])
        self.assertTrue(self.home.state()["bosses"][0]["name"].startswith("career-track: "))

    def test_reading_never_modifies_the_database(self):
        db = self.home.board("rd", tasks=[{"id": "t1", "assignee": "default", "status": "running"}],
                             events=[{"task": "t1", "kind": "claimed"}])
        before = hashlib.sha256(db.read_bytes()).hexdigest()
        for _ in range(3):
            self.home.state()
        self.assertEqual(hashlib.sha256(db.read_bytes()).hexdigest(), before)


if __name__ == "__main__":
    unittest.main()
