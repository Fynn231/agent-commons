"""Command line: create bosses, check the fight, run the dispatcher and the world feed.

  python -m commons.cli task "Fix the MIDI export" --difficulty high --body "..."
  python -m commons.cli status
  python -m commons.cli world             # the game at :8765, watching Avion's boards (read-only)
  python -m commons.cli world --source commons   # the prototype's own database instead
  python -m commons.cli dispatch          # prototype dispatcher: OFF unless run explicitly;
                                          # Avion is the real orchestrator, don't run both
"""

from __future__ import annotations

import argparse
import errno
import json
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote
from urllib.request import urlopen

from commons.council import Desk, past, past_note
from commons.dispatcher import CommonsConfig, Dispatcher, claude_code_launcher
from commons.hermes_boards import hermes_world_state
from commons.projects import add_goals, to_projects
from commons.hermes_sessions import add_sessions, read_sessions
from commons.outside_agents import OutsideAgents
from commons.progress import DEFAULT_PATH, Ledger
from commons.store import CommonsStore

WORLD_DIR = Path(__file__).resolve().parent.parent / "world"
LOCAL_HOSTS = ("localhost", "127.0.0.1")
# Names of this Mac on your own private network (Tailscale), one per line, so a phone can watch too.
# Not in git, and missing unless you set phone access up.
PHONE_HOSTS_FILE = WORLD_DIR.parent / "phone-hosts.txt"
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                 ".json": "application/json", ".png": "image/png", ".ogg": "audio/ogg"}


def world_file(route: str) -> Path | None:
    """The file in world/ that a URL path names, or None. Never reaches outside world/."""
    if "\0" in (name := unquote(route).lstrip("/") or "index.html"):
        return None
    path = (WORLD_DIR / name).resolve()   # resolves ".." and symlinks before the containment check
    if WORLD_DIR not in path.parents or path.suffix not in CONTENT_TYPES or not path.is_file():
        return None
    return path


def phone_hosts(path: Path = PHONE_HOSTS_FILE) -> tuple[str, ...]:
    try:
        lines = path.read_text().splitlines()
    except OSError:
        return ()
    return tuple(name for line in lines if (name := line.strip().lower()) and not name.startswith("#"))


def commons_state(db_path: Path) -> dict:
    # One connection per request: sqlite connections shouldn't cross threads.
    store = CommonsStore(db_path)
    try:
        return store.world_state()
    finally:
        store.close()


MAX_PROBLEM_BYTES = 40_000


def make_world_server(read_state, port: int, extra_hosts: tuple[str, ...] = (), desk=None) -> ThreadingHTTPServer:
    hosts = {*LOCAL_HOSTS, *extra_hosts}

    class WorldHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            # Only the game page may read the feed: no cross-origin header is ever sent, and refusing
            # other host names stops a website from pointing its own domain at this server.
            if self._host() not in hosts:
                self.send_error(403)
                return
            route = self.path.split("?", 1)[0]
            if route == "/council":
                if not desk or not self._on_this_mac():
                    self.send_error(404)
                    return
                self._send("application/json", json.dumps(desk.status()).encode())
                return
            if route == "/councils" or route.startswith("/councils/"):   # saved councils, also only here
                if not desk or not self._on_this_mac():
                    self.send_error(404)
                    return
                if route == "/councils":
                    self._send("application/json", json.dumps(past()).encode())
                    return
                note = past_note(unquote(route.removeprefix("/councils/")))
                if note is None:
                    self.send_error(404)
                    return
                self._send("application/json", json.dumps({"note": note}).encode())
                return
            if route == "/state":
                self._send("application/json", json.dumps(read_state()).encode())
                return
            path = world_file(route)
            if path is None:
                self.send_error(404)
                return
            self._send(CONTENT_TYPES[path.suffix], path.read_bytes())

        def do_POST(self):
            # The one thing the page can start, and it spends your Claude plan. So: only on this Mac
            # (not a phone), and only from the game's own page, which another website can't imitate:
            # a custom header needs a permission this server never gives.
            if self.path != "/council" or not desk:
                self.send_error(404)
                return
            origin = self.headers.get("Origin")
            if (not self._on_this_mac() or self.headers.get("X-Council") != "ask"
                    or (origin and origin != f"http://{self.headers.get('Host')}")):
                self.send_error(403)
                return
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not 0 < length <= MAX_PROBLEM_BYTES:
                    raise ValueError
                problem = json.loads(self.rfile.read(length))["problem"].strip()
                if not problem:
                    raise ValueError
            except (ValueError, KeyError, TypeError, AttributeError):
                self.send_error(400)
                return
            if not desk.start(problem):
                self.send_error(409)
                return
            self._send("application/json", json.dumps(desk.status()).encode())

        def _host(self):
            return self.headers.get("Host", "").rsplit(":", 1)[0].lower()

        def _on_this_mac(self):
            # Phone access comes through Tailscale, which marks what it passes on.
            return self._host() in LOCAL_HOSTS and "X-Forwarded-For" not in self.headers

        def _send(self, content_type, body):
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # the game polls every second; keep the terminal quiet
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), WorldHandler)


def world_is_running(port: int) -> bool:
    try:
        with urlopen(f"http://127.0.0.1:{port}/", timeout=2) as page:
            return b"<title>Agent Commons</title>" in page.read()
    except OSError:
        return False


def serve_world(read_state, port: int, open_browser: bool = False) -> None:
    url = f"http://localhost:{port}"
    try:
        server = make_world_server(read_state, port, phone_hosts(), Desk())
    except OSError as err:
        if err.errno != errno.EADDRINUSE:
            raise
        if not world_is_running(port):
            raise SystemExit(f"Another program is using port {port}. Try: world --port {port + 1}")
        print(f"The world is already running at {url}")
        if open_browser:
            webbrowser.open(url)
        return
    print(f"world on {url}  (leave this running while you watch; Ctrl-C stops it)", flush=True)
    if open_browser:
        webbrowser.open(url)   # the socket is already listening, so the page can't arrive too early
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nworld stopped")


def main() -> None:
    parser = argparse.ArgumentParser(prog="commons")
    parser.add_argument("--db", type=Path, default=Path("commons.db"))
    parser.add_argument("--config", type=Path, default=Path("agents.json"))
    sub = parser.add_subparsers(dest="command", required=True)

    task = sub.add_parser("task", help="create a task (a new boss)")
    task.add_argument("title")
    task.add_argument("--body", default="")
    task.add_argument("--difficulty", choices=["low", "high"], default="low")

    sub.add_parser("status", help="print the world state")
    sub.add_parser("dispatch", help="run the dispatcher loop")
    world = sub.add_parser("world", help="serve the game and its state feed")
    world.add_argument("--port", type=int, default=8765)
    world.add_argument("--source", choices=["hermes", "commons"], default="hermes",
                       help="hermes = watch Avion's real kanban boards (read-only); "
                            "commons = this repo's own prototype database")
    world.add_argument("--hermes-home", default="~/.hermes")
    world.add_argument("--progress-db", type=Path, default=DEFAULT_PATH, help="where XP is kept (default: progress.db in this repo)")
    world.add_argument("--claude-home", default="~/.claude", help="where Claude Code keeps its sessions (read-only)")
    world.add_argument("--codex-home", default="~/.codex", help="where Codex keeps its sessions (read-only)")
    world.add_argument("--open", action="store_true", help="open the game in your browser")

    args = parser.parse_args()
    db_path = args.db.resolve()

    if args.command == "world":
        if args.source == "hermes":
            progress_db, hermes_home = args.progress_db.resolve(), Path(args.hermes_home).expanduser().resolve()
            if hermes_home in progress_db.parents:
                parser.error("--progress-db can't be inside Hermes's folder: this project never writes there")
            outside = OutsideAgents(args.claude_home, args.codex_home)
            if any(home in progress_db.parents for home in (outside.claude.resolve(), outside.codex.resolve())):
                parser.error("--progress-db can't be inside Claude's or Codex's folder: this project never writes there")
            ledger = Ledger(progress_db)
            def read_state() -> dict:
                state = add_goals(to_projects(hermes_world_state(args.hermes_home, ledger)))   # projects and goals are the bosses
                add_sessions(state, read_sessions(args.hermes_home))
                state["agents"] += outside.read()
                return state

            serve_world(read_state, args.port, args.open)
        else:
            serve_world(lambda: commons_state(db_path), args.port, args.open)
        return

    store = CommonsStore(db_path)
    if args.command == "task":
        print(f"boss #{store.create_task(args.title, args.body, args.difficulty)} has appeared")
    elif args.command == "status":
        print(json.dumps(store.world_state(), indent=2))
    elif args.command == "dispatch":
        config = CommonsConfig.load(args.config)
        launcher = claude_code_launcher(db_path, log_dir=db_path.parent / "logs")
        print("dispatcher running; agents sleep until a boss appears")
        Dispatcher(store, config, launcher).run_forever()


if __name__ == "__main__":
    main()
