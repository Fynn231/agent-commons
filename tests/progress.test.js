"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/progress.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../world/progress.js");
const S = require("../world/sprites.js");

const ledger = (xp, level, recent = [], trophies = []) => ({
  heroes: xp ? { curious: { xp, level } } : {}, guild: { xp, level: 1 },
  recent: recent.map(id => ({ id, agent_id: "curious", xp: 100, title: id })),
  achievements: ["a", "b"].map(id => ({ id, name: id, how: "", at: trophies.includes(id) ? 1 : null })),
});
const outfits = [{ level: 3, name: "Cape" }];
const news = (p, q) => P.news(p, q, id => id, () => outfits).map(n => n.text);

test("auras grow with the level", () => {
  assert.equal(P.auraFor(1), null);
  assert.deepEqual([2, 3, 4, 6, 99].map(l => P.auraFor(l).level), [2, 2, 4, 6, 6]);
  assert.equal(P.nextReward(2, outfits).name, "Cape");
  assert.equal(P.nextReward(99, outfits), null);
});

test("only changes are announced, and never on the first load", () => {
  const before = ledger(200, 2, ["x"], ["a"]), after = ledger(300, 3, ["y", "x"], ["a", "b"]);
  assert.deepEqual(news(null, after), []);
  assert.deepEqual(news(before, undefined), []);
  assert.deepEqual(news(before, before), []);
  assert.deepEqual(news(before, after), ["curious +100 XP", "curious reached level 3!", "Trophy: b"]);
  assert.equal(P.news(before, after, id => id, () => outfits)[1].detail, "Unlocked: Cape");
  assert.deepEqual(news(after, before), []);
});

test("outfits swap layers once the level is reached, and add up", () => {
  const form = { layers: ["assets/a.png", "assets/b.png"] };
  const list = [{ level: 3, name: "x", swap: { "assets/a.png": "assets/c.png" } }, { level: 5, name: "y", swap: { "assets/b.png": { src: "assets/b.png", tint: "#ffffff" } } }];
  assert.deepEqual(S.outfitLayers(form, list, 2), form.layers);
  assert.deepEqual(S.outfitLayers(form, list, 4), ["assets/c.png", "assets/b.png"]);
  assert.deepEqual(S.outfitLayers(form, list, 5), ["assets/c.png", { src: "assets/b.png", tint: "#ffffff" }]);
});
