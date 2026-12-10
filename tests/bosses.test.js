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

test("every creature's frames are inside the shared sheet", () => {
  const png = fs.readFileSync(path.join(__dirname, "../world", B.filesOf()[0]));
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  for (const [species, s] of Object.entries(B.SPECIES)) {
    for (const a of Object.values(B.animationsOf(species))) {
      assert.ok((Math.max(...a.frames) + 1) * s.frame[0] <= width, species);
      assert.ok((a.row + 1) * s.frame[1] <= height, species);
    }
    assert.ok(s.variants.length > 1 && s.variants.every(v => v === "" || /^#[0-9a-f]{6}$/.test(v)), species);
  }
});
