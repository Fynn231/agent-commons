"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/bosses.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const B = require("../world/bosses.js");
const M = require("../world/map.js");

test("every region has its own creature", () => {
  assert.deepEqual(Object.keys(B.HOME).sort(), [...M.REGIONS].sort());
  assert.equal(new Set(Object.values(B.HOME)).size, M.REGIONS.length);
});

const noArt = !fs.existsSync(path.join(__dirname, "../world/assets/fantasy-creatures-bundle")) && "the creature art isn't installed";
test("every animation file exists and holds its frames", { skip: noArt }, () => {
  for (const [species, s] of Object.entries(B.SPECIES)) for (const variant of s.variants) {
    const animations = Object.values(B.animationsOf(species));
    B.filesOf(species, variant).forEach((file, i) => {
      const png = fs.readFileSync(path.join(__dirname, "../world", file));
      assert.equal(png.readUInt32BE(16), animations[i].frames * s.frame[0], file);
      assert.equal(png.readUInt32BE(20), s.frame[1], file);
    });
  }
});

test("a board that moved into a region gets another color of the same creature", () => {
  const home = B.lookFor("vale", "avion-rd", "avion-rd");
  assert.deepEqual(B.lookFor("vale", "avion-rd", undefined), home);
  for (let hash = 0; hash < 5; hash++) {
    const guest = B.lookFor("vale", "avion-rd", "new-board", hash);
    assert.equal(guest.species, home.species);
    assert.notEqual(guest.variant, home.variant);
  }
});

test("harder bosses are bigger, and every boss fits its slot", () => {
  for (const [species, s] of Object.entries(B.SPECIES)) for (const space of [120, 136, 180, 600]) {
    const [low, medium, high] = ["low", "medium", "high"].map(d => B.sizeFor(species, d, space));
    assert.ok(low.h < medium.h && medium.h < high.h);
    assert.ok(high.scale * s.footprint <= space + .01);
    assert.ok(high.h + high.lift <= 130, `${species} leaves no room for its name plate`);
  }
  assert.deepEqual(B.sizeFor("fox", "unheard-of", 200), B.sizeFor("fox", "low", 200));
});

test("only a verified completion is a defeat", () => {
  assert.equal(B.wasDefeated({ task_id: "rd/1", hp: 100 }, ["rd/1"]), true);
  assert.equal(B.wasDefeated({ task_id: "rd/1", hp: 100 }, ["rd/2"]), false);   // archived, or the board went missing
  assert.equal(B.wasDefeated({ task_id: 1, hp: 0 }, []), false);                 // self-reported progress isn't proof
  assert.equal(B.wasDefeated({ task_id: 1, hp: 0 }, undefined), true);          // the demo
  assert.equal(B.wasDefeated({ task_id: 1, hp: 5 }, undefined), false);
});

test("a boss with no heartbeat is stale, whatever its state", () => {
  assert.equal(B.moodOf({ state: "in_battle", stale: true }), "stale");
  assert.deepEqual(["in_battle", "in_review", "blocked", "open", "approved"].map(state => B.moodOf({ state })),
                   ["in_battle", "in_review", "blocked", "open", "open"]);
});
