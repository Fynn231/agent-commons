import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

from commons.projects import add_goals, read_goals, task_share, to_projects


def task(board, tid, state, status, started=False, stale=False, difficulty="low", party=None):
    return {"task_id": f"{board}/{tid}", "board": board, "title": tid, "state": state, "hermes_status": status,
            "stale": stale, "difficulty": difficulty, "party": party or {}, "created_at": 10, "log": [{"kind": "claimed", "at": 5}],
            "history": [{"kind": "started", "content": "claimed", "at": 5}] if started else []}


def world(bosses, boards, events=(), completed=()):
    return {"agents": [{"id": "claude", "task_id": "cos/t1"}, {"id": "avion", "task_id": None}], "bosses": bosses,
            "boards": boards, "recent_events": list(events), "completed": list(completed)}


class ProjectsTest(unittest.TestCase):
    def test_a_task_counts_by_its_stage(self):
        self.assertEqual(task_share(task("b", "t", "open", "ready")), 0)
        self.assertEqual(task_share(task("b", "t", "blocked", "blocked")), 0)               # blocked before starting
        self.assertEqual(task_share(task("b", "t", "blocked", "blocked", started=True)), 35)
        self.assertEqual(task_share(task("b", "t", "in_battle", "running")), 35)
        self.assertEqual(task_share(task("b", "t", "in_review", "review")), 75)

    def test_each_board_becomes_one_project_whose_hp_is_its_estimate(self):
        state = world([task("cos", "t1", "in_battle", "running", started=True, party={"claude": "attack"}),
                       task("cos", "t2", "open", "ready", difficulty="high"),
                       task("rd", "t3", "blocked", "blocked")],
                      [{"slug": "cos", "name": "CareerOS", "done": 2, "total": 4},
                       {"slug": "rd", "name": "R&D", "done": 0, "total": 1},
                       {"slug": "old", "name": "Old", "done": 3, "total": 3},
                       {"slug": "empty", "name": "Empty", "done": 0, "total": 0}])
        out = to_projects(state)
        cos, rd = out["bosses"]
        self.assertEqual((cos["task_id"], cos["title"], cos["kind"]), ("cos", "CareerOS", "project"))
        self.assertEqual(cos["estimate"], round((200 + 35 + 0) / 4))
        self.assertEqual(cos["hp"], 100 - cos["estimate"])
        self.assertEqual((cos["state"], cos["difficulty"], cos["party"]), ("in_battle", "high", {"claude": "attack"}))
        self.assertEqual([t["estimate"] for t in cos["tasks"]], [35, 0])
        self.assertEqual((rd["state"], rd["hp"]), ("blocked", 100))
        self.assertEqual(out["agents"][0]["task_id"], "cos")
        self.assertIn("old", out["completed"])          # every task done: the project is beaten
        self.assertNotIn("empty", out["completed"])     # nothing done is nothing beaten
        self.assertEqual(len(state["bosses"]), 3)       # the input is left alone

    def test_a_finished_task_is_a_hit_unless_it_was_the_last(self):
        events = [{"id": 2, "task_id": "cos/t9", "kind": "done", "content": "completed", "agent_id": "claude"},
                  {"id": 1, "task_id": "old/t1", "kind": "done", "content": "completed", "agent_id": "claude"}]
        out = to_projects(world([task("cos", "t1", "open", "ready")], [{"slug": "cos", "name": "C", "done": 1, "total": 2},
                                {"slug": "old", "name": "O", "done": 1, "total": 1}], events))
        self.assertEqual([(e["task_id"], e["content"]) for e in out["recent_events"]],
                         [("cos", "task_completed"), ("old", "completed")])


class GoalsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.records = self.folder / "Pipeline Records.json"
        self.goals = self.folder / "goals.json"
        self.goals.write_text(json.dumps({"goals": [{"id": "apps", "name": "3 applications today", "target": 3, "period": "day",
                                                     "count": "vault_applications", "source": str(self.records)}]}))

    def write(self, metrics_date, confirmed, submitted=()):
        self.records.write_text(json.dumps({"as_of": "2026-12-09", "daily_metrics": {"date": metrics_date, "applied_user_confirmed": confirmed},
                                            "records": [{"submitted_at": s} for s in submitted]}))

    def test_counts_only_today_and_loses_hp_per_application(self):
        self.write("2026-12-08", 9, ["2026-12-09T10:00", "2026-12-08T10:00"])
        [goal], met = read_goals(self.goals, date(2026, 12, 9))
        self.assertEqual((goal["count"], goal["target"], goal["hp"], goal["as_of"], met), (1, 3, 67, "2026-12-09", []))
        self.write("2026-12-09", 2)
        self.assertEqual(read_goals(self.goals, date(2026, 12, 9))[0][0]["count"], 2)

    def test_a_met_goal_is_beaten_and_an_unreadable_one_is_unknown(self):
        self.write("2026-12-09", 3)
        self.assertEqual(read_goals(self.goals, date(2026, 12, 9)), ([], ["goals/apps"]))
        self.records.write_text("not json")
        [goal], _ = read_goals(self.goals, date(2026, 12, 9))
        self.assertEqual((goal["count"], goal["hp"]), (None, 100))

    def test_no_goals_file_changes_nothing(self):
        state = world([], [])
        self.assertIs(add_goals(state, self.folder / "missing.json"), state)
        self.write("2026-12-09", 0)
        out = add_goals(state, self.goals, date(2026, 12, 9))
        self.assertEqual([b["task_id"] for b in out["bosses"]], ["goals/apps"])
        self.assertEqual(out["boards"][-1]["slug"], "goals")


if __name__ == "__main__":
    unittest.main()
