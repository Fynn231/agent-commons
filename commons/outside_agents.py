"""Claude Code and Codex on this Mac, read-only: who is working, on what, with which model.

Only session names, folder names, statuses, model names and token counts are taken. Conversation
text is never kept, auth and key files are never opened, and nothing is written to ~/.claude or
~/.codex. These agents earn no XP and fight no bosses: nothing verifies that their work is done.

  Claude  ~/.claude/sessions/<pid>.json      status of each open session
          ~/.claude/projects/**/<id>.jsonl   model and token counts
  Codex   ~/.codex/sessions/**/rollout-*.jsonl   task start/finish, model, tokens, plan limits
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime
from pathlib import Path

CODEX_QUIET_SECONDS = 10 * 60   # a task that logs nothing this long isn't shown as working
CODEX_OPEN_SECONDS = 30 * 60    # after this long with no activity, Codex is resting
MAX_SESSIONS = 8


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)   # signal 0 only asks whether the process exists
    except PermissionError:
        return True
    except (OSError, OverflowError):
        return False
    return True


def _timestamp(text) -> float | None:
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return None


def _midnight(now: float) -> float:
    return datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def _mtime(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return 0


class _Tail:
    """Reads the lines a log has gained since last time, so polling every second stays cheap."""

    def __init__(self):
        self.offsets: dict[Path, int] = {}

    def lines(self, path: Path, wanted: tuple[bytes, ...]):
        try:
            size = path.stat().st_size
            offset = self.offsets.get(path, 0)
            if size == offset:
                return
            if size < offset:   # rewritten: start over
                offset = 0
            with path.open("rb") as log:
                log.seek(offset)
                for line in log:
                    if not line.endswith(b"\n"):   # still being written
                        break
                    offset += len(line)
                    if any(w in line for w in wanted):
                        try:
                            entry = json.loads(line)
                        except ValueError:
                            continue
                        if isinstance(entry, dict):
                            yield entry
            self.offsets[path] = offset
        except OSError:
            return


class OutsideAgents:
    def __init__(self, claude_home: str | Path = "~/.claude", codex_home: str | Path = "~/.codex", alive=_alive):
        self.claude = Path(claude_home).expanduser()
        self.codex = Path(codex_home).expanduser()
        self.alive = alive
        self.tail = _Tail()
        self.lock = threading.Lock()
        self.replies: dict[str, tuple[float, str, int]] = {}   # Claude message id -> (time, model, output tokens)
        self.latest: dict[Path, dict] = {}                     # log -> what it last said
        self.day = None                                        # the midnight `replies` is counted from

    def read(self, now: float | None = None) -> list[dict]:
        """Agent entries for the world feed. A source that isn't installed is simply left out."""
        now = time.time() if now is None else now
        agents = []
        with self.lock:
            for source, reader in ((self.claude / "sessions", self._claude), (self.codex / "sessions", self._codex)):
                if source.is_dir():
                    try:
                        agents.append(reader(now))
                    except (OSError, ValueError, TypeError, KeyError, AttributeError):
                        continue   # an unexpected format hides that agent; the world goes on
        return agents

    # ---------- Claude ----------
    def _claude(self, now: float) -> dict:
        midnight = _midnight(now)
        if midnight != self.day:   # a new day: yesterday's replies no longer count
            self.replies = {key: reply for key, reply in self.replies.items() if reply[0] >= midnight}
            self.day = midnight
        logs = list((self.claude / "projects").glob("**/*.jsonl"))
        read = {log for log in logs if _mtime(log) >= midnight}
        for log in read:
            self._read_claude_log(log, midnight)
        by_session = {log.stem: log for log in logs}

        sessions = []
        for file in (self.claude / "sessions").glob("*.json"):
            try:
                info = json.loads(file.read_text())
                if not self.alive(int(info["pid"])):
                    continue
                log = by_session.get(str(info["sessionId"]))
                if log:
                    self._read_claude_log(log, midnight)
                    read.add(log)
                said = self.latest.get(log, {})
                folder = Path(info.get("cwd") or "").name
                sessions.append({"id": str(info["sessionId"]), "name": str(info.get("name") or folder or "Session"), "project": folder,
                                 "status": {"busy": "working", "waiting": "blocked"}.get(info.get("status"), "idle"),
                                 "model": said.get("model"), "context": said.get("context"),
                                 "at": (info.get("updatedAt") or 0) / 1000})
            except (OSError, ValueError, KeyError, TypeError):
                continue

        self._forget(self.claude / "projects", read)
        today: dict[str, int] = {}
        for _, model, output in self.replies.values():
            today[model] = today.get(model, 0) + output
        return self._agent("claude-code", "claude", sessions, today)

    def _read_claude_log(self, log: Path, midnight: float) -> None:
        for entry in self.tail.lines(log, (b'"usage"',)):
            message = entry.get("message")
            if entry.get("type") != "assistant" or not isinstance(message, dict):
                continue
            model, usage, at = message.get("model"), message.get("usage"), _timestamp(entry.get("timestamp"))
            if not model or model.startswith("<") or not isinstance(usage, dict) or at is None:
                continue
            # One reply is logged once per content block; keep its largest count.
            key = message.get("id") or entry.get("uuid")
            output = usage.get("output_tokens") or 0
            if at >= midnight:
                self.replies[key] = (at, model, max(output, self.replies.get(key, (0, "", 0))[2]))
            if not entry.get("isSidechain"):   # a helper's model isn't the session's model
                context = sum(usage.get(k) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
                self.latest[log] = {"model": model, "context": context}

    # ---------- Codex ----------
    def _codex(self, now: float) -> dict:
        midnight = _midnight(now)
        logs = sorted((self.codex / "sessions").glob("**/rollout-*.jsonl"), key=_mtime, reverse=True)
        sessions, today, limits, read = [], {}, None, set()
        for i, log in enumerate(logs):
            changed = _mtime(log)
            if i and changed < midnight and now - changed > CODEX_OPEN_SECONDS:
                break   # older ones can't matter; the newest is always read for the plan limits
            said = self._read_codex_log(log, midnight)
            read.add(log)
            limits = limits or said.get("limits")
            if said.get("output_today"):
                model = said.get("model") or "unknown"
                today[model] = today.get(model, 0) + said["output_today"]
            if now - changed > CODEX_OPEN_SECONDS:
                continue
            working = said.get("running") and now - changed <= CODEX_QUIET_SECONDS
            folder = said.get("project") or ""
            sessions.append({"name": folder or "Task", "project": folder, "status": "working" if working else "idle",
                             "model": said.get("model"), "context": said.get("context"), "at": changed})
        self._forget(self.codex / "sessions", read)
        agent = self._agent("codex", "codex", sessions, today)
        if limits:
            agent["limits"] = limits
        return agent

    def _read_codex_log(self, log: Path, midnight: float) -> dict:
        said = self.latest.setdefault(log, {})
        if said.get("day") != midnight:   # a new day: count today's tokens afresh
            self.tail.offsets.pop(log, None)
            said.clear()
            said.update(day=midnight, total=0, output_today=0)
        for entry in self.tail.lines(log, (b'"session_meta"', b'"turn_context"', b'"task_started"', b'"task_complete"',
                                           b'"turn_aborted"', b'"token_count"')):
            payload, kind = entry.get("payload"), entry.get("type")
            if not isinstance(payload, dict):
                continue
            if kind in ("session_meta", "turn_context"):
                if payload.get("cwd"):
                    said["project"] = Path(payload["cwd"]).name
                if payload.get("model"):
                    said["model"] = payload["model"]
            elif kind != "event_msg":
                continue
            elif payload.get("type") == "task_started":
                said["running"] = True
            elif payload.get("type") in ("task_complete", "turn_aborted"):
                said["running"] = False
            elif payload.get("type") == "token_count":
                at = _timestamp(entry.get("timestamp"))
                info = payload.get("info") or {}
                total = (info.get("total_token_usage") or {}).get("output_tokens")
                if total is not None:   # the log gives a running total for the whole session
                    if at and at >= midnight:
                        said["output_today"] += max(0, total - said["total"])
                    said["total"] = total
                    said["context"] = (info.get("last_token_usage") or {}).get("input_tokens")
                rate = payload.get("rate_limits") or {}
                windows = [{"minutes": w.get("window_minutes"), "used": w.get("used_percent"), "resets_at": w.get("resets_at")}
                           for w in (rate.get("primary"), rate.get("secondary")) if isinstance(w, dict)]
                if windows:
                    said["limits"] = {"at": at, "windows": windows}
        return said

    # ---------- shared ----------
    def _forget(self, root: Path, read: set[Path]) -> None:
        """Drops what's cached about logs under `root` that this pass didn't need, so the caches
        don't grow for as long as the game runs. A log that matters again is read from the start."""
        for cache in (self.latest, self.tail.offsets):
            for log in [log for log in cache if log not in read and root in log.parents]:
                del cache[log]

    def _agent(self, agent_id: str, sprite: str, sessions: list[dict], today: dict[str, int]) -> dict:
        order = {"working": 0, "blocked": 1, "idle": 2}
        sessions.sort(key=lambda s: (order[s["status"]], -s["at"]))
        status = sessions[0]["status"] if sessions else "asleep"
        return {"id": agent_id, "profile": agent_id, "tier": "outside", "outside": True, "sprite": sprite,
                "status": status, "form": "full_power" if status in ("working", "blocked") else "kid",
                "guild_master": False, "task_id": None, "battle_role": None, "activity": [],
                "sessions": sessions[:MAX_SESSIONS], "working": sum(s["status"] == "working" for s in sessions),
                "today": today}
