import asyncio
import tempfile
import unittest
from pathlib import Path

from commons.dispatcher import AgentConfig, CommonsConfig, Dispatcher, build_prompt
from commons.server import build_server
from commons.store import CommonsError, CommonsStore, PermissionDenied


def make_store() -> CommonsStore:
    store = CommonsStore(":memory:")
    store.upsert_agent("opus", "claude", "opus", "lead", "vanguard")
    store.upsert_agent("haiku", "claude", "haiku", "worker", "warden")
    store.upsert_agent("scout", "ollama", "qwen", "scout", "lookout")
    return store


def battle(store, difficulty="high", defense=True) -> int:
    task = store.create_task("Fix export", "MIDI export drops notes", difficulty)
    store.assign(task, "opus", "lead")
    if defense:
        store.assign(task, "haiku", "defense")
    store.assign(task, "scout", "scout")
    store.start_battle(task)
    return task


class TierAndRoleRules(unittest.TestCase):
    def setUp(self):
        self.store = make_store()
        self.task = battle(self.store)

    def test_only_scouts_read_raw_feed(self):
        self.store.post_event("opus", self.task, "finding", "notes overlap at bar 4")
        self.assertEqual(len(self.store.read_events("scout", self.task)), 1)
        for expensive in ("opus", "haiku"):
            with self.assertRaises(PermissionDenied):
                self.store.read_events(expensive, self.task)

    def test_scout_role_requires_scout_tier_and_vice_versa(self):
        other = self.store.create_task("Other")
        with self.assertRaises(CommonsError):
            self.store.assign(other, "opus", "scout")
        with self.assertRaises(CommonsError):
            self.store.assign(other, "scout", "lead")

    def test_one_lead_per_boss(self):
        with self.assertRaises(CommonsError):
            self.store.assign(self.task, "haiku", "lead")  # haiku already defends; also lead is taken

    def test_only_lead_completes_and_only_defense_reviews(self):
        with self.assertRaises(PermissionDenied):
            self.store.complete_task("haiku", self.task, "done")
        self.store.complete_task("opus", self.task, "fixed")
        with self.assertRaises(PermissionDenied):
            self.store.submit_review("opus", self.task, True, "lgtm, says me")

    def test_non_member_cannot_post(self):
        self.store.upsert_agent("gemini", "gemini", "flash", "worker")
        with self.assertRaises(PermissionDenied):
            self.store.post_event("gemini", self.task, "finding", "hi")

    def test_state_kinds_cannot_be_forged_through_post_event(self):
        with self.assertRaises(CommonsError):
            self.store.post_event("opus", self.task, "done", "pretend finished")
        with self.assertRaises(CommonsError):
            self.store.post_event("opus", self.task, "nonsense", "x")


class BossFight(unittest.TestCase):
    def setUp(self):
        self.store = make_store()

    def boss(self, task):
        return next(b for b in self.store.world_state()["bosses"] if b["task_id"] == task)

    def test_progress_lowers_hp_but_never_finishes(self):
        task = battle(self.store)
        self.assertEqual(self.store.report_progress("opus", task, 40), 60)
        self.assertEqual(self.store.report_progress("opus", task, 250), 1)  # capped at 99%
        self.assertEqual(self.store.report_progress("opus", task, -5), 100)

    def test_reject_heals_boss_and_approve_finishes(self):
        task = battle(self.store)
        self.store.report_progress("opus", task, 90)
        self.assertEqual(self.store.complete_task("opus", task, "v1"), "in_review")
        self.assertEqual(self.boss(task)["hp"], 5)
        self.assertEqual(self.store.submit_review("haiku", task, False, "bar 4 still drops"), "in_battle")
        self.assertEqual(self.boss(task)["hp"], 30)
        self.store.complete_task("opus", task, "v2")
        self.assertEqual(self.store.submit_review("haiku", task, True, "verified"), "done")
        self.assertEqual(self.store._task(task)["progress"], 100)

    def test_no_defense_means_lead_finishes_directly(self):
        task = battle(self.store, defense=False)
        self.assertEqual(self.store.complete_task("opus", task, "done"), "done")

    def test_duplicate_completion_rejected(self):
        task = battle(self.store, defense=False)
        self.store.complete_task("opus", task, "done")
        with self.assertRaises(CommonsError):
            self.store.complete_task("opus", task, "done again")
        with self.assertRaises(CommonsError):
            self.store.report_progress("opus", task, 50)

    def test_failed_transaction_leaves_no_partial_state(self):
        task = battle(self.store, defense=False)
        self.store.conn.execute(  # make the event insert fail inside complete_task's transaction
            "CREATE TRIGGER block BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'nope'); END")
        with self.assertRaises(Exception):
            self.store.complete_task("opus", task, "done")
        self.assertEqual(self.store._task(task)["state"], "in_battle")

    def test_forms_and_battle_roles_in_world_state(self):
        task = battle(self.store)
        self.store.set_status("opus", "working")
        agents = {a["id"]: a for a in self.store.world_state()["agents"]}
        self.assertEqual((agents["opus"]["form"], agents["opus"]["battle_role"]), ("full_power", "attack"))
        self.assertEqual((agents["haiku"]["form"], agents["haiku"]["battle_role"]), ("kid", "defense"))
        self.assertEqual(agents["scout"]["battle_role"], "scouting")
        self.assertEqual(self.boss(task)["party"]["haiku"], "defense")

    def test_help_request_creates_child_task(self):
        task = battle(self.store)
        help_task = self.store.request_help("opus", task, "What PPQ does FL use?")
        self.assertEqual(self.store._task(help_task)["parent_task_id"], task)


class NotesAndDigests(unittest.TestCase):
    def setUp(self):
        self.store = make_store()
        self.task = battle(self.store)

    def test_search_is_injection_safe_and_truncated(self):
        self.store.write_note("opus", self.task, "FL PPQ", "x" * 2000, "own test", "midi")
        hits = self.store.search_notes("haiku", 'ppq" OR * NEAR(')
        self.assertEqual(len(hits), 1)
        self.assertEqual(len(hits[0]["body"]), 500)
        self.assertEqual(self.store.search_notes("haiku", "!!!"), [])

    def test_digest_needed_only_for_new_events(self):
        self.assertFalse(self.store.task_needs_digest(self.task))
        event = self.store.post_event("opus", self.task, "finding", "a")
        self.assertTrue(self.store.task_needs_digest(self.task))
        self.store.write_digest("scout", self.task, "summary", event)
        self.assertFalse(self.store.task_needs_digest(self.task))
        self.assertEqual(self.store.get_digest("opus", self.task), "summary")

    def test_scout_fallback_without_ollama(self):
        from commons import scout
        scout.OLLAMA_URL = "http://127.0.0.1:9/api/generate"  # nothing listens here
        self.store.post_event("opus", self.task, "error", "export crashed")
        self.assertTrue(scout.run_scout_pass(self.store, "scout", "qwen", self.task, timeout=1))
        self.assertIn("export crashed", self.store.get_digest("opus", self.task))
        self.assertEqual(self.store._agent("scout")["status"], "asleep")
        self.assertFalse(scout.run_scout_pass(self.store, "scout", "qwen", self.task, timeout=1))


class FakeProcess:
    def __init__(self):
        self.exit_code = None

    def poll(self):
        return self.exit_code


class DispatcherFlow(unittest.TestCase):
    def setUp(self):
        from commons import scout
        scout.OLLAMA_URL = "http://127.0.0.1:9/api/generate"
        self.store = CommonsStore(":memory:")
        agents = {a.id: a for a in [AgentConfig("opus", "claude", "opus", "lead"),
                                    AgentConfig("haiku", "claude", "haiku", "worker"),
                                    AgentConfig("scout", "ollama", "qwen", "scout")]}
        self.config = CommonsConfig(agents=agents, scout="scout", support="haiku", workdir=Path("."),
                                    routing={"high": {"lead": "opus", "defense": "haiku"},
                                             "low": {"lead": "haiku"}}, max_attempts=2)
        self.launches = []

        def launcher(agent, prompt, workdir):
            process = FakeProcess()
            self.launches.append((agent.id, prompt, process))
            return process

        self.dispatcher = Dispatcher(self.store, self.config, launcher)

    def test_agents_sleep_until_a_boss_appears(self):
        self.dispatcher.tick()
        self.assertEqual(self.launches, [])
        self.assertTrue(all(a["form"] == "kid" for a in self.store.world_state()["agents"]))

    def test_full_fight_lead_then_defense(self):
        task = self.store.create_task("Fix export", difficulty="high")
        self.dispatcher.tick()
        self.assertEqual([l[0] for l in self.launches], ["opus"])
        self.assertEqual(self.store._agent("opus")["status"], "working")
        self.dispatcher.tick()  # lead still running: no duplicate wake
        self.assertEqual(len(self.launches), 1)

        self.store.complete_task("opus", task, "fixed in export.py")
        self.launches[0][2].exit_code = 0
        self.dispatcher.tick()
        self.assertEqual(self.store._agent("opus")["status"], "asleep")
        self.assertEqual(self.launches[-1][0], "haiku")
        self.assertIn("fixed in export.py", self.launches[-1][1])

    def test_lead_retries_then_task_fails(self):
        task = self.store.create_task("Hard thing", difficulty="low")
        for _ in range(3):
            self.dispatcher.tick()
            if self.launches:
                self.launches[-1][2].exit_code = 1
        self.dispatcher.tick()
        self.assertEqual(len(self.launches), 2)
        self.assertEqual(self.store._task(task)["state"], "failed")

    def test_help_task_adds_support_to_parent_party(self):
        parent = self.store.create_task("Big fix", difficulty="high")
        self.dispatcher.tick()
        self.store.upsert_agent("gemini", "claude", "flash", "worker")
        self.dispatcher.config = CommonsConfig(**{**self.config.__dict__, "support": "gemini",
                                                  "agents": {**self.config.agents,
                                                             "gemini": AgentConfig("gemini", "claude", "flash", "worker")}})
        help_task = self.store.request_help("opus", parent, "PPQ?")
        self.dispatcher.tick()
        self.assertEqual(self.store.party(parent)["gemini"], "support")
        self.assertEqual(self.store.party(help_task)["gemini"], "lead")

    def test_scout_digest_reaches_prompt_but_raw_feed_does_not(self):
        task = self.store.create_task("Fix export", difficulty="high")
        self.dispatcher.tick()
        self.store.post_event("opus", task, "finding", "bar 4 overlap")
        prompt = build_prompt(self.store, "opus", task, "lead")
        self.assertIn("nothing yet", prompt)


class ServerToolExposure(unittest.TestCase):
    def tool_names(self, agent_id):
        server = build_server(make_store(), agent_id)
        tools = asyncio.run(server.list_tools())
        return {t.name for t in tools}

    def test_workers_never_see_scout_tools(self):
        names = self.tool_names("opus")
        self.assertNotIn("read_events", names)
        self.assertIn("complete_task", names)

    def test_scouts_get_only_scout_tools(self):
        self.assertEqual(self.tool_names("scout"),
                         {"read_events", "write_digest", "get_digest", "search_notes", "post_event"})

    def test_tool_errors_come_back_as_text(self):
        store = make_store()
        task = battle(store)
        server = build_server(store, "haiku")
        result = asyncio.run(server.call_tool("complete_task", {"task_id": task, "result": "x"}))
        self.assertIn("error", str(result))

    def test_file_database_shared_across_connections(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "c.db"
            writer, reader = CommonsStore(path), CommonsStore(path)
            writer.create_task("Shared boss")
            self.assertEqual(len(reader.world_state()["bosses"]), 1)
            writer.close(), reader.close()


if __name__ == "__main__":
    unittest.main()
