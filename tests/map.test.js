"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/map.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../world/map.js");

const ids = Object.keys(M.ROOMS);
const spots = ids.flatMap(id => M.span(id).map((x, i) => [x + (i ? -1 : 1), M.groundOf(id)]));
const board = slug => ({ slug, name: slug });
const boss = (task_id, state, slug) => ({ task_id, state, board: slug });

test("every room can be walked to from every other room", () => {
  for (const [x, g] of spots) for (const [tx, tg] of spots) {
    const path = M.findPath(M.cellAt(x, g), M.cellAt(tx, tg));
    assert.ok(path, `${x},${g} -> ${tx},${tg}`);
    for (const [c, r] of path) assert.ok(M.standable(c, r), `stands in a wall or the air at ${c},${r}`);
    path.slice(1).forEach(([c, r], i) => {
      const [pc, pr] = path[i];
      assert.equal(Math.abs(c - pc) + Math.abs(r - pr), 1);
      if (r !== pr) assert.ok(M.LADDERS.includes(c), "only climbs on ladders");
    });
  }
});

test("routes only ever move sideways or straight up and down, and end on the spot", () => {
  for (const [x, g] of spots) for (const [tx, tg] of spots) {
    const points = [[x, g], ...M.route(x, g, tx, tg)];
    assert.deepEqual(points[points.length - 1], [tx, tg]);
    points.slice(1).forEach(([px, pg], i) => assert.ok(px === points[i][0] || pg === points[i][1], JSON.stringify(points)));
  }
});

test("someone halfway up a ladder can change their mind", () => {
  const x = (M.LADDERS[0] + .5) * M.TILE, [tx, tg] = [300, M.groundOf("vale")];
  const points = M.route(x, 300, tx, tg);
  assert.deepEqual(points[0], [x, 300]);
  assert.deepEqual(points[points.length - 1], [tx, tg]);
});

test("walls and thin air are not reachable", () => {
  assert.equal(M.findPath([5, 6], [0, 0]), null);
  assert.equal(M.findPath([5, 6], [5, 3]), null);
  assert.equal(M.findPath([5, 6], [99, 99]), null);
});

test("Avion's boards have their own regions; new boards take a free one, then share", () => {
  const known = M.REGIONS.map(id => M.ROOMS[id].board);
  const all = M.assignRegions(known.map(board));
  assert.deepEqual(known.map(slug => all.get(slug)), M.REGIONS);
  const withNew = M.assignRegions([board("brand-new"), board("avion-rd")]);
  assert.equal(withNew.get("avion-rd"), "vale");
  assert.ok(M.REGIONS.includes(withNew.get("brand-new")) && withNew.get("brand-new") !== "vale");
  const crowded = M.assignRegions([...known, "a", "b"].map(x => board(x)));
  assert.ok(M.REGIONS.includes(crowded.get("a")) && M.REGIONS.includes(crowded.get("b")));
});

test("fought bosses go to the arena; the rest, and stale ones, wait in their region", () => {
  const regions = M.assignRegions([board("avion-rd"), board("career-track")]);
  const { places, hidden } = M.placeBosses([boss(1, "in_battle", "career-track"), boss(2, "blocked", "avion-rd"),
    boss(3, "open", "career-track"), boss(4, "open", undefined), { ...boss(5, "in_battle", "career-track"), stale: true }], regions);
  assert.deepEqual([1, 2, 3, 4, 5].map(id => places.get(id).room), ["arena", "vale", "frost", "vale", "frost"]);
  assert.equal(hidden.size, 0);
  const busy = M.placeBosses([1, 2, 3, 4].map(id => boss(id, "in_battle", "avion-rd")), regions).places;
  assert.deepEqual([1, 2, 3, 4].map(id => busy.get(id).room), ["arena", "arena", "arena", "vale"]);
});

test("a full region hides the extra bosses, but not one an agent is facing", () => {
  const regions = M.assignRegions([board("avion-rd")]), list = [1, 2, 3, 4, 5].map(id => boss(id, "blocked", "avion-rd"));
  const plain = M.placeBosses(list, regions);
  assert.deepEqual([...plain.places.keys()], [1, 2, 3]);
  assert.deepEqual(plain.hidden.get("vale").map(b => b.task_id), [4, 5]);
  assert.ok(M.placeBosses(list, regions, new Set([5])).places.has(5));
});

test("every boss and its attacker's lane fit inside the room without overlapping the next", () => {
  for (const slug of M.REGIONS.map(id => M.ROOMS[id].board)) for (const state of ["blocked", "in_battle"]) for (const n of [1, 2, 3]) {
    const list = Array.from({ length: n }, (_, i) => boss(i, state, slug));
    const places = [...M.placeBosses(list, M.assignRegions([board(slug)])).places.values()];
    let edge = M.span(places[0].room)[0];
    for (const p of places) {
      assert.ok(p.space >= 120, `${slug} ${n}: too narrow`);
      assert.ok(p.x - p.space / 2 - M.ATTACKER_LANE >= edge - .01, `${slug} ${n}: overlap`);
      edge = p.x + p.space / 2;
    }
    assert.ok(edge <= M.span(places[0].room)[1] + .01);
  }
});
