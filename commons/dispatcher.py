"""Dispatcher: plain code, no AI. Forms battle parties and wakes agents only when there is work.

Each tick:
  1. reap agent processes that exited and put those agents back to sleep (kid form),
  2. give every new task (boss) a party based on its difficulty,
  3. for each boss, wake whoever's turn it is: the lead to attack, or defense to review.
The scout pass runs right before any wake, so the woken model starts from a fresh digest
instead of reading the raw feed.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Protocol

from commons.scout import run_scout_pass
from commons.store import BATTLE_ROLE_LABELS, CommonsStore

PROJECT_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class AgentConfig:
    id: str
    provider: str
    model: str
    tier: str
    sprite: str = ""


@dataclass(frozen=True)
class CommonsConfig:
    agents: dict[str, AgentConfig]
    routing: dict[str, dict[str, str]]   # difficulty -> {role: agent_id}
    scout: str
    support: str
    workdir: Path
    max_attempts: int = 3

    @classmethod
    def load(cls, path: str | Path) -> "CommonsConfig":
        raw = json.loads(Path(path).read_text())
        agents = {a["id"]: AgentConfig(**a) for a in raw["agents"]}
        referenced = {raw["scout"], raw["support"]} | {
            agent_id for roles in raw["routing"].values() for agent_id in roles.values()
        }
        missing = referenced - agents.keys()
        if missing:
            raise ValueError(f"config references undefined agents: {sorted(missing)}")
        return cls(agents=agents, routing=raw["routing"], scout=raw["scout"], support=raw["support"],
                   workdir=Path(raw.get("workdir", ".")).expanduser(),
                   max_attempts=raw.get("max_attempts", 3))


class Process(Protocol):
    def poll(self) -> int | None: ...


Launcher = Callable[[AgentConfig, str, Path], Process]


def claude_code_launcher(db_path: Path, log_dir: Path) -> Launcher:
    """Runs one headless Claude Code session per wake, with only the commons MCP server attached."""

    def launch(agent: AgentConfig, prompt: str, workdir: Path) -> Process:
        mcp_config = {"mcpServers": {"commons": {
            "command": sys.executable,
            "args": ["-m", "commons.server"],
            "env": {"COMMONS_AGENT_ID": agent.id, "COMMONS_DB": str(db_path),
                    "PYTHONPATH": str(PROJECT_ROOT)},
        }}}
        log_dir.mkdir(parents=True, exist_ok=True)
        log = open(log_dir / f"{agent.id}-{int(time.time())}.log", "w")
        command = ["claude", "-p", prompt, "--model", agent.model,
                   "--mcp-config", json.dumps(mcp_config), "--strict-mcp-config",
                   # Headless sessions can't answer permission prompts, so anything not listed
                   # here is denied. File tools let agents do real work inside workdir; shell
                   # access is left off on purpose; add e.g. "Bash(python3 -m pytest:*)" to allow tests.
                   # Variadic flag goes last so it can't swallow other arguments.
                   "--allowedTools", "mcp__commons", "Read", "Edit", "Write", "Glob", "Grep"]
        return subprocess.Popen(command, cwd=workdir, stdout=log, stderr=subprocess.STDOUT)

    return launch


def build_prompt(store: CommonsStore, agent_id: str, task_id: int, role: str) -> str:
    task = store._task(task_id)
    digest = store.get_digest(agent_id, task_id) or "(nothing yet: you're first in)"
    role_rules = {
        "lead": ("Do the task. Search notes first. Log findings and errors with post_event, call "
                 "report_progress as you go, and finish with complete_task, saying what you did "
                 "and where the outputs are. Save reusable knowledge with write_note (with a source)."),
        "defense": ("Check the lead's result critically: run it or test it where you can. Then call "
                    "submit_review: approve only if it truly works, otherwise reject with specific fixes."),
    }[role]
    lead_result = f"\nLead's submitted result:\n{task['result']}\n" if role == "defense" else ""
    return (f"You are {agent_id}, playing {BATTLE_ROLE_LABELS[role]} against boss #{task_id}: "
            f"{task['title']}\n\nTask:\n{task['body'] or task['title']}\n{lead_result}\n"
            f"Scout's digest of the fight so far:\n{digest}\n\n{role_rules}\n"
            f"Use task_id={task_id} with the commons tools.")


class Dispatcher:
    def __init__(self, store: CommonsStore, config: CommonsConfig, launcher: Launcher):
        self.store, self.config, self.launch = store, config, launcher
        self.running: dict[str, tuple[Process, int]] = {}   # agent_id -> (process, task_id)
        self.review_attempts: dict[int, int] = {}
        for agent in config.agents.values():
            store.upsert_agent(agent.id, agent.provider, agent.model, agent.tier, agent.sprite)

    def tick(self) -> None:
        self._reap_finished()
        self._form_parties()
        self._advance_battles()

    def run_forever(self, interval: float = 2.0) -> None:
        while True:
            self.tick()
            time.sleep(interval)

    def _reap_finished(self) -> None:
        for agent_id, (process, _task_id) in list(self.running.items()):
            if process.poll() is not None:
                del self.running[agent_id]
                self.store.set_status(agent_id, "asleep")   # back to kid form

    def _form_parties(self) -> None:
        for task in self.store.tasks_in_state("open"):
            if task["parent_task_id"] is not None:
                # Help task: the support agent leads it, and joins the parent fight as support.
                self.store.assign(task["id"], self.config.support, "lead")
                if self.config.support not in self.store.party(task["parent_task_id"]):
                    self.store.assign(task["parent_task_id"], self.config.support, "support")
            else:
                for role, agent_id in self.config.routing[task["difficulty"]].items():
                    self.store.assign(task["id"], agent_id, role)
            self.store.assign(task["id"], self.config.scout, "scout")
            self.store.start_battle(task["id"])

    def _advance_battles(self) -> None:
        for task in self.store.tasks_in_state("in_battle"):
            lead = self._member_with_role(task["id"], "lead")
            if lead is None or lead in self.running:
                continue
            if task["attempts"] >= self.config.max_attempts:
                self.store.fail_task(task["id"], f"lead gave up after {task['attempts']} attempts")
                continue
            self.store.record_lead_attempt(task["id"])
            self._wake(lead, task["id"], "lead")

        for task in self.store.tasks_in_state("in_review"):
            defender = self._member_with_role(task["id"], "defense")
            if defender is None or defender in self.running:
                continue
            attempts = self.review_attempts.get(task["id"], 0)
            if attempts >= self.config.max_attempts:
                self.store.fail_task(task["id"], "defense never submitted a review")
                continue
            self.review_attempts[task["id"]] = attempts + 1
            self._wake(defender, task["id"], "defense")

    def _member_with_role(self, task_id: int, role: str) -> str | None:
        return next((a for a, r in self.store.party(task_id).items() if r == role), None)

    def _wake(self, agent_id: str, task_id: int, role: str) -> None:
        scout = self.config.agents[self.config.scout]
        run_scout_pass(self.store, scout.id, scout.model, task_id)
        prompt = build_prompt(self.store, agent_id, task_id, role)
        self.store.set_status(agent_id, "working")          # full-power form
        try:
            process = self.launch(self.config.agents[agent_id], prompt, self.config.workdir)
        except OSError:
            self.store.set_status(agent_id, "asleep")
            raise
        self.running[agent_id] = (process, task_id)
