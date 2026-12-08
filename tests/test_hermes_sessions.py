import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from commons.hermes_sessions import QUIET_SECONDS, OPEN_SECONDS, add_sessions, read_sessions

NOW = 1_800_000_000


class Chats(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)

    def db(self, *sessions, profile=None):
        """Each session: (title, last message's role, finish reason, seconds ago, ended)."""
        folder = self.home / "profiles" / profile if profile else self.home
        folder.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(folder / "state.db")
        conn.execute("CREATE TABLE sessions (id TEXT, title TEXT, model TEXT, cwd TEXT, ended_at REAL, system_prompt TEXT)")
        conn.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, finish_reason TEXT, timestamp REAL)")
        for i, (title, role, finish, ago, ended) in enumerate(sessions):
            conn.execute("INSERT INTO sessions VALUES (?, ?, 'gpt-test', '/home/x/proj', ?, 'SECRET PROMPT')",
                         (f"s{i}", title, NOW if ended else None))
            conn.execute("INSERT INTO messages (session_id, role, content, finish_reason, timestamp) VALUES (?, ?, 'SECRET WORDS', ?, ?)",
                         (f"s{i}", role, finish, NOW - ago))
        conn.commit()
        conn.close()
        return folder / "state.db"

    def statuses(self, agent_id="avion"):
        return [(s["name"], s["status"]) for s in read_sessions(self.home, NOW).get(agent_id, (None, []))[1]]

    def test_mid_turn_is_working_and_a_finished_reply_is_not(self):
        self.db(("Done", "assistant", "stop", 10, False), ("Asked", "user", None, 20, False),
                ("Tooling", "assistant", "tool_calls", 30, False))
        self.assertEqual(self.statuses(), [("Asked", "working"), ("Tooling", "working"), ("Done", "idle")])

    def test_silent_turns_go_idle_then_drop_off_and_ended_sessions_never_show(self):
        self.db(("Stuck", "tool", None, QUIET_SECONDS + 5, False), ("Old", "tool", None, OPEN_SECONDS + 5, False),
                ("Closed", "user", None, 5, True))
        self.assertEqual(self.statuses(), [("Stuck", "idle")])

    def test_no_message_text_is_taken_and_nothing_is_written(self):
        db = self.db(("Plan", "user", None, 5, False))
        before = hashlib.sha256(db.read_bytes()).hexdigest()
        self.assertNotIn("SECRET", json.dumps(read_sessions(self.home, NOW)))
        self.assertEqual(hashlib.sha256(db.read_bytes()).hexdigest(), before)

    def test_other_profiles_count_and_damaged_files_are_skipped(self):
        (self.home / "state.db").write_text("not a database")
        self.db(("Research", "user", None, 5, False), profile="curious")
        self.assertEqual(self.statuses("curious"), [("Research", "working")])
        self.assertEqual(self.statuses(), [])

    def test_a_chat_powers_a_hero_up_without_a_boss_and_a_board_fight_wins(self):
        self.db(("Build", "user", None, 5, False))
        self.db(("Research", "user", None, 5, False), profile="curious")
        hero = lambda **extra: {"id": "x", "status": "idle", "form": "kid", "task_id": None, "battle_role": None, **extra}
        state = {"agents": [hero(id="avion"), hero(id="curious", status="working", form="full_power", task_id="b/t", battle_role="attack")]}
        add_sessions(state, read_sessions(self.home, NOW))
        avion, curious = state["agents"]
        self.assertEqual((avion["status"], avion["form"], avion["chatting"], avion["task_id"]), ("working", "full_power", True, None))
        self.assertEqual((curious["chatting"], curious["task_id"]), (False, "b/t"))
        add_sessions(state, {})
        self.assertEqual((state["agents"][0]["sessions"], state["agents"][0]["chatting"]), ([], False))

    def test_a_profile_with_no_task_still_appears_while_chatting(self):
        self.db(("Research", "user", None, 5, False), profile="curious")
        state = {"agents": []}
        add_sessions(state, read_sessions(self.home, NOW))
        self.assertEqual([(a["id"], a["profile"], a["form"]) for a in state["agents"]], [("curious", "curious", "full_power")])


if __name__ == "__main__":
    unittest.main()
