"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/sounds.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../world/sounds.js");
const B = require("../world/battles.js");

test("every kind of battle beat has a sound", () => {
  assert.deepEqual(Object.keys(S.CUES).sort(), Object.keys(B.SECONDS).sort());
});

test("a beat sounds once, when its moment comes, and never in the intro or outro", () => {
  const scene = B.newScene({ task_id: 1 }, [], [{ type: "attack" }, { type: "finisher" }]);
  assert.equal(S.due(scene, 1), null);   // intro
  scene.phase = "beat";
  assert.equal(S.due(scene, .1), null);
  assert.equal(S.due(scene, .5), "knifeSlice");
  assert.equal(S.due(scene, .9), null);
  scene.index = 1;
  assert.equal(S.due(scene, .5), "knifeSlice2");
  scene.phase = "outro";
  assert.equal(S.due(scene, 1), null);
});

test("every sound that can play is in the repo, with its license", () => {
  const world = path.join(__dirname, "..", "world");
  for (const name of S.FILES) assert.ok(fs.existsSync(path.join(world, S.pathOf(name))), name);
  assert.match(fs.readFileSync(path.join(world, "assets/kenney-rpg-audio/LICENSE.txt"), "utf8"), /Creative Commons Zero/);
});
