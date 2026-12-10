import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from commons import council


EVERYONE = ("Claude", "ChatGPT", "Avion", "Curious")


class Fake:
    def __init__(self, broken=()):
        self.broken, self.prompts = set(broken), []

    def __call__(self, name, prompt, folder):
        self.prompts.append((name, prompt))
        if name in self.broken:
            raise council.NoAnswer("not signed in")
        return f"{name} says {len(self.prompts)}"


def hold(asker):
    return council.hold("Plan the week", Path("."), asker=asker, say=lambda line: None, members=EVERYONE)


class PastTest(unittest.TestCase):
    def test_saved_councils_are_listed_newest_first_and_only_they_can_be_read(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp, "councils")
            self.assertEqual(council.past(folder=folder), [])
            folder.mkdir()
            Path(temp, "secret.md").write_text("not a council")
            (folder / "2026-12-08 010000.md").write_text("# Council, 2026-12-08 01:00\n\n## The problem\n\nPlan\nthe week\n\n## Verdict\n\nRest.\n")
            (folder / "2026-12-09 010000.md").write_text("# Council, 2026-12-09 01:00\n\n## The problem\n\n" + "x" * 200 + "\n\nOnly Claude answered.\n")
            listed = council.past(folder=folder)
            self.assertEqual([c["id"] for c in listed], ["2026-12-09 010000", "2026-12-08 010000"])
            self.assertEqual(listed[1], {"id": "2026-12-08 010000", "when": "2026-12-08 01:00", "problem": "Plan the week"})
            self.assertEqual(len(listed[0]["problem"]), 161)
            self.assertIn("Rest.", council.past_note("2026-12-08 010000", folder=folder))
            for bad in ("../secret", "secret", "2026-12-08 010000.md", "", "/etc/hosts"):
                self.assertIsNone(council.past_note(bad, folder=folder), bad)


class CouncilTest(unittest.TestCase):
    def test_everyone_answers_then_reads_the_others_then_one_writes_up(self):
        fake = Fake()
        note = hold(fake)
        self.assertEqual(len(fake.prompts), 9)
        second = dict(fake.prompts[4:8])
        self.assertIn('<answer from="Avion">', second["Claude"])
        self.assertNotIn('<answer from="Claude">', second["Claude"])
        self.assertIn("## Verdict (written by Claude)", note)
        self.assertNotIn("## Missing", note)

    def test_a_member_who_fails_is_named_and_left_out(self):
        fake = Fake(broken=["Claude"])
        note = hold(fake)
        self.assertIn("- Claude: not signed in", note)
        self.assertIn("## Verdict (written by ChatGPT)", note)
        self.assertEqual([n for n, _ in fake.prompts].count("Claude"), 1)

    def test_one_answer_is_not_called_a_debate(self):
        fake = Fake(broken=["Claude", "ChatGPT", "Curious"])
        note = hold(fake)
        self.assertIn("Only Avion answered, so nothing was debated.", note)
        self.assertNotIn("Verdict", note)
        self.assertEqual(len(fake.prompts), 4)

    def test_nobody_answering_is_said_plainly(self):
        self.assertIn("Nobody answered", hold(Fake(broken=EVERYONE)))

    def test_every_member_is_started_without_the_power_to_change_things(self):
        claude, codex = council.MEMBERS["Claude"], council.MEMBERS["ChatGPT"]
        self.assertEqual(claude[claude.index("--tools") + 1], "")
        self.assertIn("--strict-mcp-config", claude)
        self.assertEqual(codex[codex.index("-s") + 1], "read-only")
        self.assertIn("--ignore-user-config", codex)
        with tempfile.TemporaryDirectory() as profiles:
            Path(profiles, "curious").mkdir()
            found = council.find_members(Path(profiles), which=lambda command: command)
        self.assertEqual(tuple(found), EVERYONE)
        for name in ("Avion", "Curious"):
            command = found[name]
            self.assertEqual(command[command.index("-t") + 1], "no_mcp")
            self.assertNotIn("--yolo", command)

    def test_only_installed_agents_join(self):
        only_claude = council.find_members(Path("/nowhere"), which=lambda command: command == "claude")
        self.assertEqual(tuple(only_claude), ("Claude",))
        self.assertIn("No agents found", council.hold("x", Path("."), members=()))

    def test_paid_api_keys_are_not_passed_on(self):
        seen = {}

        def run(command, **kwargs):
            seen.update(kwargs["env"])
            return mock.Mock(returncode=0, stdout="fine", stderr="")

        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test", "OPENAI_API_KEY": "test"}), \
                mock.patch.object(council, "find_members", lambda: council.MEMBERS), mock.patch("subprocess.run", run), \
                tempfile.TemporaryDirectory() as temp:
            self.assertEqual(council.ask("Claude", "hi", Path(temp)), "fine")
        self.assertNotIn("ANTHROPIC_API_KEY", seen)
        self.assertNotIn("OPENAI_API_KEY", seen)

    def test_an_error_is_not_taken_for_an_answer(self):
        failed = mock.Mock(returncode=1, stdout="Not logged in · Please run /login\n", stderr="")
        with mock.patch.object(council, "find_members", lambda: council.MEMBERS), mock.patch("subprocess.run", return_value=failed):
            with self.assertRaisesRegex(council.NoAnswer, "Not logged in"):
                council.ask("Claude", "hi", Path("."))

    def test_the_games_desk_runs_one_council_at_a_time(self):
        go, done = threading.Event(), threading.Event()

        def runner(problem, say, on):
            say("Round 1")
            go.wait(5)
            return f"note on {problem}", Path("x")

        desk = council.Desk(runner)
        self.assertTrue(desk.start("a"))
        self.assertFalse(desk.start("b"))
        go.set()
        for _ in range(500):
            if not desk.status()["running"]:
                break
            done.wait(.01)
        self.assertEqual(desk.status(), {"running": False, "lines": ["Round 1"], "note": "note on a", "round": 0, "seats": []})

    def test_the_room_hears_who_is_thinking_speaking_and_missing(self):
        desk, seen = council.Desk(), []

        def on(*event):
            desk._on(*event)
            seen.append((desk.status()["round"], {s["name"]: s["state"] for s in desk.status()["seats"]}))

        fake = Fake(broken=["Curious"])
        council.hold("Plan", Path("."), asker=fake, say=lambda line: None, members=EVERYONE, on=on)
        self.assertEqual(seen[0], (1, dict.fromkeys(EVERYONE, "thinking")))
        self.assertIn((3, {"Claude": "writing", "ChatGPT": "spoke", "Avion": "spoke", "Curious": "missing"}), seen)
        seats = {s["name"]: s for s in desk.status()["seats"]}
        self.assertTrue(seats["Claude"]["text"].startswith("Claude says"))   # not replaced by the verdict
        self.assertEqual((seats["Claude"]["state"], seats["Curious"]["text"]), ("spoke", ""))

    def test_a_pasted_problem_ends_at_an_empty_line(self):
        lines = iter(["", "First line", "second line", "", "ignored"])
        self.assertEqual(council.read_problem(lambda: next(lines)), "First line\nsecond line")


if __name__ == "__main__":
    unittest.main()
