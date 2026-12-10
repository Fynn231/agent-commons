import contextlib
import http.client
import io
import json
import re
import shutil
import socket
import struct
import subprocess
import threading
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from commons.cli import WORLD_DIR, make_world_server, phone_hosts, serve_world, world_file

SPRITES = WORLD_DIR / "sprites"
# The character art can't be redistributed, so a shared copy of this project doesn't have it.
needs_art = unittest.skipUnless((WORLD_DIR / "assets" / "gandalfhardcore-characters").is_dir(), "the character art isn't installed")


def png_size(path: Path) -> tuple:
    return struct.unpack(">II", path.read_bytes()[16:24])


class SpriteRules(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "node is needed for the sprite and map tests")
    def test_browser_rules(self):
        for name in ("sprites.test.js", "map.test.js", "bosses.test.js", "battles.test.js",
                     "progress.test.js", "panels.test.js", "tour.test.js", "themes.test.js",
                     "sounds.test.js", "council.test.js"):
            with self.subTest(name):
                result = subprocess.run(["node", "--test", str(Path(__file__).with_name(name))],
                                        capture_output=True, text=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class Manifests(unittest.TestCase):
    def setUp(self):
        self.names = json.loads((SPRITES / "index.json").read_text())

    def test_index_lists_every_manifest(self):
        self.assertEqual(sorted(self.names), sorted(p.stem for p in SPRITES.glob("*.json") if p.stem != "index"))

    @unittest.skipUnless(shutil.which("node"), "node is needed to validate manifests")
    def test_shipped_manifests_are_valid(self):
        script = ("const S=require(process.argv[1]);for(const f of process.argv.slice(2))"
                  "for(const e of S.validateManifest(require(f)))console.log(f,e)")
        result = subprocess.run(["node", "-e", script, str(WORLD_DIR / "sprites.js"),
                                 *(str(SPRITES / f"{n}.json") for n in self.names)],
                                capture_output=True, text=True, timeout=60)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    @needs_art
    def test_every_layer_exists_and_animations_fit_the_sheet(self):
        for name in self.names:
            manifest = json.loads((SPRITES / f"{name}.json").read_text())
            for outfit in manifest.pop("outfits", []):
                for layer in outfit["swap"].values():
                    self.assertTrue((WORLD_DIR / (layer if isinstance(layer, str) else layer["src"])).is_file(), outfit["name"])
            for form_name, form in manifest.items():
                with self.subTest(character=name, form=form_name):
                    paths = [layer if isinstance(layer, str) else layer["src"] for layer in form["layers"]]
                    sizes = [png_size(WORLD_DIR / path) for path in paths]
                    width, height = max(w for w, _ in sizes), max(h for _, h in sizes)
                    for anim in form["animations"].values():
                        frames = anim["frames"]
                        last = max(frames) if isinstance(frames, list) else frames - 1
                        self.assertLessEqual((last + 1) * form["frame"][0], width)
                        self.assertLessEqual((anim["row"] + 1) * form["frame"][1], height)


class Registry(unittest.TestCase):
    def test_every_character_is_complete(self):
        registry = json.loads((WORLD_DIR / "characters.json").read_text())
        sprites = json.loads((SPRITES / "index.json").read_text())
        characters = registry["characters"]
        self.assertEqual(registry["profiles"]["default"], "avion")
        self.assertLessEqual({registry["default"], *registry["profiles"].values()}, set(characters))
        for key, character in characters.items():
            with self.subTest(character=key):
                self.assertTrue(character["title"])
                self.assertIn(character["sprite"], sprites)
                if key != registry["default"]:   # the default keeps its profile's name and gets its own color
                    self.assertTrue(character["name"])
                    self.assertRegex(character["accent"], re.compile(r"^#[0-9a-f]{6}$"))

    def test_avion_looks_like_nobody_else(self):
        looks = {p.stem: json.loads(p.read_text()) for p in SPRITES.glob("*.json") if p.stem != "index"}
        for form in ("kid", "full_power"):
            # Characters may share one sheet; what's drawn is the layers plus the frames picked from them.
            drawn = lambda look: (look[form]["layers"], look[form]["animations"]["idle"])
            others = [drawn(look) for name, look in looks.items() if name != "avion"]
            self.assertNotIn(drawn(looks["avion"]), others)


class WorldServer(unittest.TestCase):
    def setUp(self):
        self.server = make_world_server(lambda: {"agents": []}, 0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def get(self, path, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        self.addCleanup(conn.close)
        conn.request("GET", path, headers={"Host": host} if host else {})   # http.client sends ".." as is, unlike a browser
        response = conn.getresponse()
        self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))   # other websites can't read it
        return response.status, response.getheader("Content-Type"), response.read()

    def test_serves_page_state_and_sprites(self):
        self.assertEqual(self.get("/?demo=1")[:2], (200, "text/html; charset=utf-8"))
        self.assertEqual(self.get("/state"), (200, "application/json", b'{"agents": []}'))
        self.assertEqual(self.get("/sprites.js")[0], 200)

    @needs_art
    def test_serves_art_whose_names_have_spaces(self):
        layer = json.loads((SPRITES / "avion.json").read_text())["full_power"]["layers"][0]
        status, kind, body = self.get("/" + layer.replace(" ", "%20"))
        self.assertEqual((status, kind, body), (200, "image/png", (WORLD_DIR / layer).read_bytes()))

    def test_second_launch_just_opens_the_running_world(self):
        with mock.patch("commons.cli.webbrowser.open") as opened, contextlib.redirect_stdout(io.StringIO()):
            serve_world(dict, self.server.server_port, open_browser=True)
        opened.assert_called_once_with(f"http://localhost:{self.server.server_port}")

    def test_port_taken_by_something_else_is_explained(self):
        with socket.create_server(("127.0.0.1", 0)) as other, \
                mock.patch("commons.cli.world_is_running", return_value=False):
            with self.assertRaisesRegex(SystemExit, "Another program is using port"):
                serve_world(dict, other.getsockname()[1])

    def test_only_answers_to_local_host_names(self):
        for host, status in (("localhost:8765", 200), ("127.0.0.1", 200), ("evil.example:8765", 403),
                             ("localhost.evil.example", 403)):
            with self.subTest(host=host):
                self.assertEqual(self.get("/state", host)[0], status)

    def test_answers_to_a_phone_name_only_once_it_is_listed(self):
        self.assertEqual(self.get("/state", "my-mac:8765")[0], 403)
        with tempfile.TemporaryDirectory() as folder:
            listed = Path(folder, "phone-hosts.txt")
            self.assertEqual(phone_hosts(listed), ())
            listed.write_text("# my Mac\nMy-Mac\n\n my-mac.example.ts.net \n")
            server = make_world_server(lambda: {"agents": []}, 0, phone_hosts(listed))
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.server = server
        for host, status in (("my-mac:8765", 200), ("MY-MAC.example.ts.net", 200), ("localhost", 200),
                             ("other.example.ts.net", 403), ("my-mac.evil.example", 403)):
            with self.subTest(host=host):
                self.assertEqual(self.get("/state", host)[0], status)

    def test_only_the_game_page_on_this_mac_can_start_a_council(self):
        started = []
        desk = mock.Mock(start=lambda problem: not started.append(problem) and len(started) == 1,
                         status=lambda: {"running": True, "lines": [], "note": None})
        server = make_world_server(lambda: {"agents": []}, 0, ("my-mac",), desk)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.server = server
        local = f"localhost:{server.server_port}"

        def post(headers, body=b'{"problem": " plan the week "}'):
            conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            self.addCleanup(conn.close)
            conn.request("POST", "/council", body, {"Host": local, "X-Council": "ask", **headers})
            return conn.getresponse().status

        self.assertEqual(post({"X-Council": "no"}), 403)
        self.assertEqual(post({"Origin": "http://evil.example"}), 403)
        self.assertEqual(post({"Host": "evil.example"}), 403)
        self.assertEqual(post({"Host": "my-mac"}), 403)                  # a phone may watch, not spend
        self.assertEqual(post({"X-Forwarded-For": "100.1.2.3"}), 403)    # nor by claiming to be local
        self.assertEqual(post({}, b'{"problem": "  "}'), 400)
        self.assertEqual(post({}, b"nonsense"), 400)
        self.assertEqual(started, [])
        self.assertEqual(post({"Origin": f"http://{local}"}), 200)
        self.assertEqual(started, ["plan the week"])
        self.assertEqual(post({}), 409)                                  # one at a time
        self.assertEqual(self.get("/council", local)[0], 200)
        self.assertEqual(self.get("/council", "my-mac")[0], 404)
        with tempfile.TemporaryDirectory() as temp, mock.patch("commons.council.NOTES", Path(temp)):
            Path(temp, "2026-12-09 010000.md").write_text("# Council, 2026-12-09 01:00\n\n## The problem\n\nHi\n")
            self.assertEqual(self.get("/councils", local)[0], 200)
            self.assertEqual(self.get("/councils/2026-12-09%20010000", local)[0], 200)
            self.assertEqual(self.get("/councils/..%2fsecret", local)[0], 404)
            self.assertEqual(self.get("/councils", "my-mac")[0], 404)                 # a phone can't read them
            self.assertEqual(self.get("/councils/2026-12-09%20010000", "my-mac")[0], 404)

    def test_never_serves_anything_outside_world(self):
        for path in ("/../agents.json", "/%2e%2e/agents.json", "/assets/..%2f..%2fagents.json",
                     f"/{WORLD_DIR.parent}/agents.json", "//etc/hosts", "/%00", "/assets", "/assets/CREDITS.md",
                     "/nope.png"):
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 404)

    def test_symlinks_out_of_world_are_refused(self):
        link = WORLD_DIR / "test-link.json"
        link.symlink_to(WORLD_DIR.parent / "agents.json")
        self.addCleanup(link.unlink)
        self.assertIsNone(world_file("/test-link.json"))


if __name__ == "__main__":
    unittest.main()
