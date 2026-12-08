import sqlite3
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from commons import cli
from commons.hermes_boards import hermes_world_state
from commons.progress import Ledger, level_for, summarize
from tests.test_hermes_boards import NOW, HermesHome


def victory(n, agent="curious", board="rd", difficulty="low", at=0):
    return {"board": board, "task_id": f"t{n}", "event_id": n, "agent_id": agent, "profile": agent, "title": f"Task {n}",
            "difficulty": difficulty, "xp": 100, "completed_at": at}


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.home = HermesHome()
        self.addCleanup(self.home.close)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "progress.db"

    def progress(self):   # a new Ledger each time, like a restart
        return hermes_world_state(self.home.root, Ledger(self.path))["progress"]

    def change(self, db, sql):
        conn = sqlite3.connect(db)
        conn.execute(sql)
        conn.commit()
        conn.close()

    def done(self, task_id="t1", assignee="curious", **more):
        return {"id": task_id, "assignee": assignee, "status": "done", "completed_at": NOW - 50, **more}

    def test_xp_is_paid_once_across_rereads_restarts_and_threads(self):
        self.home.board("rd", tasks=[self.done()], events=[{"task": "t1", "kind": "completed"}])
        threads = [threading.Thread(target=self.progress) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        hero = self.progress()["heroes"]["curious"]
        self.assertEqual((hero["xp"], hero["level"], hero["victories"]), (100, 2, 1))

    def test_same_ids_on_another_board_are_another_victory(self):
        for slug in ("a", "b"):
            self.home.board(slug, tasks=[self.done()], events=[{"task": "t1", "kind": "completed"}])
        self.assertEqual(self.progress()["heroes"]["curious"]["xp"], 200)

    def test_a_task_completed_twice_in_the_log_pays_once(self):
        self.home.board("rd", tasks=[self.done()], events=[{"task": "t1", "kind": "completed"}] * 2)
        self.assertEqual(self.progress()["guild"]["xp"], 100)

    def test_reopening_keeps_the_xp_and_completing_again_pays_nothing(self):
        db = self.home.board("rd", tasks=[self.done()], events=[{"task": "t1", "kind": "completed"}])
        self.assertEqual(self.progress()["guild"]["xp"], 100)
        self.change(db, "UPDATE tasks SET status = 'ready', completed_at = NULL")
        self.assertEqual(self.progress()["guild"]["xp"], 100)
        self.change(db, f"INSERT INTO task_events (task_id, kind, created_at) VALUES ('t1', 'completed', {NOW})")
        self.change(db, f"UPDATE tasks SET status = 'done', completed_at = {NOW}")
        self.assertEqual(self.progress()["guild"]["xp"], 100)

    def test_a_task_reopened_before_the_game_saw_it_waits_for_the_real_finish(self):
        self.home.board("rd", tasks=[{"id": "t1", "assignee": "curious", "status": "ready"}],
                        events=[{"task": "t1", "kind": "completed"}])
        self.assertEqual(self.progress()["guild"]["xp"], 0)

    def test_nothing_but_a_verified_completion_pays(self):
        self.home.board("rd", tasks=[self.done("no_event"), {"id": "dropped", "assignee": "curious", "status": "archived"},
                                     {"id": "busy", "assignee": "curious", "status": "running"}],
                        events=[{"task": t, "kind": "worker_result"} for t in ("no_event", "dropped", "busy")])
        progress = self.progress()
        self.assertEqual((progress["guild"]["xp"], progress["heroes"]), (0, {}))

    def test_unknown_profiles_level_up_and_unassigned_work_only_helps_the_guild(self):
        self.home.board("rd", tasks=[self.done("t1", "stranger"), self.done("t2", None), self.done("t3", "default")],
                        events=[{"task": t, "kind": "completed"} for t in ("t1", "t2", "t3")])
        progress = self.progress()
        self.assertEqual({k: v["xp"] for k, v in progress["heroes"].items()}, {"stranger": 100, "avion": 100})
        self.assertEqual(progress["guild"]["xp"], 300)

    def test_harder_tasks_pay_more_but_only_for_setbacks_before_the_finish(self):
        self.home.board("rd", tasks=[self.done("easy"), self.done("hard")],
                        events=[{"task": "hard", "kind": k} for k in ("blocked", "crashed", "gave_up", "completed")]
                        + [{"task": "easy", "kind": k} for k in ("completed", "blocked")])
        self.assertEqual({v["title"]: v["xp"] for v in self.progress()["recent"]}, {"easy": 100, "hard": 200})

    def test_a_hero_with_no_open_task_sleeps_in_the_dorms(self):
        self.home.board("rd", tasks=[self.done()], events=[{"task": "t1", "kind": "completed"}])
        agents = {a["id"]: a for a in hermes_world_state(self.home.root, Ledger(self.path))["agents"]}
        self.assertEqual((agents["curious"]["status"], agents["curious"]["form"]), ("asleep", "kid"))

    def test_xp_survives_a_missing_board_and_a_damaged_ledger_does_not_stop_the_world(self):
        self.home.board("rd", tasks=[self.done()], events=[{"task": "t1", "kind": "completed"}])
        self.progress()
        self.assertEqual(hermes_world_state(self.home.root / "gone", Ledger(self.path))["progress"]["guild"]["xp"], 100)
        self.path.write_bytes(b"not a database, but long enough to be looked at" * 40)
        state = hermes_world_state(self.home.root, Ledger(self.path))
        self.assertNotIn("progress", state)
        self.assertTrue(state["agents"])

    def test_the_ledger_is_never_put_inside_hermes(self):
        argv = ["commons", "world", "--hermes-home", str(self.home.root), "--progress-db", str(self.home.root / "x.db")]
        with mock.patch.object(sys, "argv", argv), mock.patch("sys.stderr"), mock.patch.object(cli, "serve_world") as serve:
            self.assertRaises(SystemExit, cli.main)
        serve.assert_not_called()


class SummaryTests(unittest.TestCase):
    def earned(self, *victories):
        return {a["id"] for a in summarize(list(victories))["achievements"] if a["at"] is not None}

    def test_levels(self):
        self.assertEqual([level_for(xp)["level"] for xp in (0, 99, 100, 299, 300, 600, 1000)], [1, 1, 2, 2, 3, 4, 5])
        self.assertEqual(level_for(350), {"xp": 350, "level": 3, "into": 50, "needed": 300})

    def test_achievements(self):
        self.assertEqual(self.earned(), set())
        self.assertEqual(self.earned(victory(1)), {"first_victory"})
        self.assertEqual(self.earned(victory(1, difficulty="high")), {"first_victory", "comeback", "giant_slayer"})
        self.assertIn("party_up", self.earned(victory(1), victory(2, "avion")))
        self.assertNotIn("party_up", self.earned(victory(1), victory(2, None)))
        self.assertIn("hat_trick", self.earned(*(victory(n, at=n * 3600) for n in range(3))))
        self.assertNotIn("hat_trick", self.earned(*(victory(n, at=n * 50_000) for n in range(3))))
        self.assertIn("world_tour", self.earned(*(victory(n, board=f"b{n}", at=n * 90_000) for n in range(4))))
        self.assertIn("monster_hunter", self.earned(*(victory(n) for n in range(10))))


if __name__ == "__main__":
    unittest.main()
