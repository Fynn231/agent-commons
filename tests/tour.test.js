"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/tour.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../world/tour.js");
const B = require("../world/battles.js");
const M = require("../world/map.js");

test("the tour covers everything a newcomer needs", () => {
  const all = T.STEPS.map(s => `${s.title} ${s.text.join(" ")}`).join(" ");
  for (const word of ["Guild Hall", "Avion", "boss is a project", "estimate", "roles", "shield", "battle scene", "XP", "Click any hero or boss", "Help"]) assert.ok(all.includes(word), word);
  for (const { target } of T.STEPS) assert.ok(!target || target in M.ROOMS || ["boss", "blocked", "legend", "guild", "bar"].includes(target), target);
  assert.equal(T.STEPS.filter(s => s.example).length, 1);
});

test("the card is always fully on screen and doesn't cover its target when there's room", () => {
  const card = { w: 380, h: 220 };
  for (const view of [{ w: 1280, h: 736 }, { w: 1900, h: 700 }, { w: 600, h: 900 }, { w: 410, h: 300 }])
    for (const t of [null, { x: 0, y: 0, w: 100, h: 30 }, { x: view.w - 90, y: view.h - 90, w: 90, h: 90 }, { x: 0, y: 0, w: view.w, h: view.h }]) {
      const { x, y } = T.placeCard(t, card, view);
      assert.ok(x >= 0 && y >= 0 && x + card.w <= view.w && y + card.h <= view.h, JSON.stringify([view, t, x, y]));
      const overlaps = t && x < t.x + t.w && x + card.w > t.x && y < t.y + t.h && y + card.h > t.y;
      if (t && t.w <= 100 && view.h >= 700) assert.ok(!overlaps, JSON.stringify([view, t, x, y]));
    }
});

test("the example fight plays every kind of real scene and ends in a defeat", () => {
  const scene = B.newScene(T.exampleBoss, ["vanguard"], T.exampleBeats);
  assert.deepEqual(scene.beats.map(b => b.type), ["claim", "attack", "counter", "recover", "finisher"]);
});
