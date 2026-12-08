import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

from commons.outside_agents import CODEX_QUIET_SECONDS, OutsideAgents

NOW = datetime(2026, 12, 7, 12, 0).timestamp()


def iso(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat().replace("+00:00", "Z")


def write(path, *entries, at=NOW):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as f:
        for entry in entries:
            f.write(json.dumps(entry) + "\n")
    os.utime(path, (at, at))


def reply(message_id, output, model="claude-sonnet-5-5", at=NOW - 60, side=False):
    return {"type": "assistant", "timestamp": iso(at), "isSidechain": side,
            "message": {"id": message_id, "model": model, "content": [{"type": "text", "text": "SECRET WORDS"}],
                        "usage": {"input_tokens": 5, "cache_read_input_tokens": 1000, "output_tokens": output}}}


def codex(kind, at=NOW - 60, **payload):
    return {"type": "event_msg", "timestamp": iso(at), "payload": {"type": kind, **payload}}


def tokens(total, at=NOW - 60, used=40.0):
    return codex("token_count", at, info={"total_token_usage": {"output_tokens": total}, "last_token_usage": {"input_tokens": 900}},
                 rate_limits={"primary": {"used_percent": used, "window_minutes": 300, "resets_at": NOW + 3600}, "secondary": None})


class Outside(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.claude, self.codex = Path(self.tmp.name, "claude"), Path(self.tmp.name, "codex")
        self.living = {1, 2}
        self.reader = OutsideAgents(self.claude, self.codex, alive=lambda pid: pid in self.living)

    def session(self, pid, status, name):
        path = self.claude / "sessions" / f"{pid}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"pid": pid, "sessionId": f"s{pid}", "cwd": f"/home/x/{name}-folder",
                                    "name": name, "status": status, "updatedAt": NOW * 1000}))

    def agent(self, agent_id, now=NOW):
        return next(a for a in self.reader.read(now) if a["id"] == agent_id)

    def test_nothing_installed_adds_nobody(self):
        self.assertEqual(self.reader.read(NOW), [])

    def test_claude_shows_open_sessions_and_drops_dead_ones(self):
        self.session(1, "idle", "Tidy")
        self.session(2, "busy", "Paint")
        self.session(3, "busy", "Gone")
        write(self.claude / "projects/p/s2.jsonl", reply("a", 10), reply("a", 30), reply("b", 5, "claude-opus-5-5"),
              reply("h", 7, "claude-haiku-5-5", side=True))
        agent = self.agent("claude-code")
        self.assertEqual((agent["status"], agent["form"], agent["working"]), ("working", "full_power", 1))
        self.assertEqual([s["name"] for s in agent["sessions"]], ["Paint", "Tidy"])
        self.assertEqual((agent["sessions"][0]["model"], agent["sessions"][0]["context"]), ("claude-opus-5-5", 1005))
        self.assertEqual(agent["today"], {"claude-sonnet-5-5": 30, "claude-opus-5-5": 5, "claude-haiku-5-5": 7})
        self.assertNotIn("SECRET", json.dumps(agent))

    def test_new_lines_are_counted_once_and_half_written_ones_wait(self):
        self.session(1, "busy", "Paint")
        log = self.claude / "projects/p/s1.jsonl"
        write(log, reply("a", 10))
        self.assertEqual(self.agent("claude-code")["today"], {"claude-sonnet-5-5": 10})
        line = json.dumps(reply("b", 4))
        with log.open("a") as f:
            f.write(line[:30])
        os.utime(log, (NOW, NOW))
        self.assertEqual(self.agent("claude-code")["today"], {"claude-sonnet-5-5": 10})
        with log.open("a") as f:
            f.write(line[30:] + "\n")
        self.assertEqual(self.agent("claude-code")["today"], {"claude-sonnet-5-5": 14})

    def test_yesterday_is_not_today_and_no_sessions_means_asleep(self):
        (self.claude / "sessions").mkdir(parents=True)
        write(self.claude / "projects/p/old.jsonl", reply("a", 10, at=NOW - 86400))
        agent = self.agent("claude-code")
        self.assertEqual((agent["status"], agent["form"], agent["today"]), ("asleep", "kid", {}))

    def test_damaged_files_are_skipped(self):
        self.session(1, "busy", "Paint")
        (self.claude / "sessions" / "2.json").write_text("{ not json")
        write(self.claude / "projects/p/s1.jsonl", {"type": "assistant", "message": "usage"}, {"usage": 1})
        self.assertEqual(self.agent("claude-code")["working"], 1)

    def test_yesterdays_claude_replies_and_logs_are_not_kept(self):
        self.session(1, "busy", "Paint")
        open_log, done_log = self.claude / "projects/p/s1.jsonl", self.claude / "projects/p/done.jsonl"
        write(open_log, reply("a", 10))
        write(done_log, reply("b", 5))
        self.assertEqual(self.agent("claude-code")["today"], {"claude-sonnet-5-5": 15})
        self.assertEqual(set(self.reader.tail.offsets), {open_log, done_log})
        tomorrow = NOW + 86400
        agent = self.agent("claude-code", tomorrow)
        self.assertEqual((agent["today"], self.reader.replies), ({}, {}))
        self.assertEqual(set(self.reader.tail.offsets), {open_log})   # only the open session's log
        self.assertEqual(set(self.reader.latest), {open_log})
        self.assertEqual(agent["sessions"][0]["context"], 1005)
        write(done_log, reply("c", 4, at=tomorrow - 60), at=tomorrow)   # picked up again: today's only
        self.assertEqual(self.agent("claude-code", tomorrow)["today"], {"claude-sonnet-5-5": 4})
        self.assertEqual(list(self.reader.replies), ["c"])

    def rollout(self, name, *events, at=NOW - 30):
        write(self.codex / f"sessions/2026/12/07/rollout-{name}.jsonl",
              {"type": "session_meta", "payload": {"cwd": f"/home/x/{name}"}},
              {"type": "turn_context", "payload": {"model": "gpt-test"}}, *events, at=at)

    def test_codex_works_between_task_start_and_finish(self):
        self.rollout("song", codex("task_started"), tokens(100, at=NOW - 86400), tokens(250))
        agent = self.agent("codex")
        self.assertEqual((agent["status"], agent["sessions"][0]["name"], agent["sessions"][0]["model"]), ("working", "song", "gpt-test"))
        self.assertEqual(agent["today"], {"gpt-test": 150})
        self.assertEqual(agent["limits"]["windows"][0]["used"], 40.0)
        self.rollout("song", codex("task_complete"))
        self.assertEqual(self.agent("codex")["status"], "idle")

    def test_a_silent_codex_task_is_not_shown_as_working(self):
        self.rollout("song", codex("task_started"), at=NOW - CODEX_QUIET_SECONDS - 5)
        self.assertEqual(self.agent("codex")["status"], "idle")

    def test_old_codex_work_leaves_it_asleep_but_keeps_the_limits(self):
        self.rollout("song", codex("task_started"), tokens(100, at=NOW - 3 * 86400), at=NOW - 3 * 86400)
        agent = self.agent("codex")
        self.assertEqual((agent["status"], agent["sessions"], agent["today"]), ("asleep", [], {}))
        self.assertEqual(agent["limits"]["at"], round(NOW - 3 * 86400))

    def test_codex_logs_that_stop_mattering_are_forgotten(self):
        self.rollout("song", tokens(100), at=NOW - 30)
        self.rollout("beat", tokens(50), at=NOW - 10)
        self.assertEqual(self.agent("codex")["today"], {"gpt-test": 150})
        tomorrow = NOW + 86400
        self.agent("codex", tomorrow)
        self.assertEqual([log.name for log in self.reader.latest], ["rollout-beat.jsonl"])   # kept for the plan limits
        self.assertEqual(list(self.reader.tail.offsets), list(self.reader.latest))
        self.rollout("song", tokens(130, at=tomorrow - 60), at=tomorrow - 30)   # an old task resumed
        self.assertEqual(self.agent("codex", tomorrow)["today"], {"gpt-test": 30})


if __name__ == "__main__":
    unittest.main()
