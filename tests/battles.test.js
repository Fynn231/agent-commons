"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/battles.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../world/battles.js");

const boss = (task_id, more) => ({ task_id, hp: 100, state: "in_battle", ...more });
const ev = (kind, content = "", more) => ({ kind, content, agent_id: "curious", ...more });
const beat = (kind, content) => B.beatFor(ev(kind, content));
const types = scene => scene.beats.map(b => b.type);
const WON = ["done", "completed"], LOST = ["error", "blocked"];

function play(queue, each = () => {}) {   // runs everything to the end; returns task ids in order
  const order = [];
  for (let i = 0; i < 20000; i++) {
    const s = B.advance(queue, 1 / 30);
    if (!s && !queue.waiting.length) return order;
    if (s) { each(s); if (order[order.length - 1] !== s.boss.task_id) order.push(s.boss.task_id); }
  }
  assert.fail("the queue never ends");
}

test("events become the right beats", () => {
  for (const [kind, content, type] of [["started", "claimed", "claim"], ["progress", "worker_result", "attack"], [...WON, "finisher"],
    ["done", "I think I fixed it", "attack"], ["review", "approved: ok", "finisher"], ["review", "rejected: no", "counter"],
    ["error", "crashed", "counter"], ["parked", "blocked", "shield"], ["help", "unblocked", "recover"]])
    assert.equal(beat(kind, content).type, type, `${kind} ${content}`);
  for (const [kind, content] of [["report", "worker_result"], ["finding", "commented"], ["help", "task 3: how?"], ["new_kind", ""]])
    assert.equal(beat(kind, content), null);
});

test("HP drops only when a finisher lands", () => {
  const q = B.newQueue();
  for (const b of [["started", "claimed"], ["progress", "worker_result"], LOST, ["help", "unblocked"], WON]) B.enqueue(q, boss(1), [], beat(...b));
  let last = 100;
  play(q, s => {
    if (s.beats[s.index].type !== "finisher") assert.equal(B.hpAt(s), 100);
    last = B.hpAt(s);
  });
  assert.equal(last, 0);
});

test("scenes play one after another, and news joins a fight that's still on", () => {
  const q = B.newQueue();
  B.enqueue(q, boss(1), [], beat("started")); B.enqueue(q, boss(2), [], beat("started"));
  B.advance(q, .1);
  B.enqueue(q, boss(1), [], beat("progress")); B.enqueue(q, boss(2), [], beat(...LOST));
  assert.deepEqual([types(q.scene), types(q.waiting[0])], [["claim", "attack"], ["claim", "counter"]]);
  assert.deepEqual(play(q), [1, 2]);
});

test("one setback logged twice is one counterattack, and nothing follows a defeat", () => {
  const s = B.newScene(boss(1), [], [beat("error", "crashed"), beat("error", "gave_up"), beat(...WON), beat("progress")]);
  assert.deepEqual(types(s), ["counter", "finisher"]);
  assert.equal(s.beats[0].content, "gave_up");
});

test("a pile-up drops the oldest scenes but keeps the defeat", () => {
  const q = B.newQueue();
  B.enqueue(q, boss(0), [], beat(...WON));
  for (let id = 1; id < 9; id++) B.enqueue(q, boss(id), [], beat("started"));
  assert.deepEqual(q.waiting.map(s => s.boss.task_id), [0, 6, 7, 8]);
  for (let i = 0; i < 30; i++) B.enqueue(q, boss(8), [], beat("progress"));
  B.enqueue(q, boss(8), [], beat(...WON));
  assert.equal(q.waiting[3].beats.length, B.MAX_BEATS + 1);
});

test("skip ends one scene, clear ends them all", () => {
  const q = B.newQueue();
  for (const id of [1, 2, 3]) B.enqueue(q, boss(id), [], beat("started"));
  B.advance(q, .1); B.skip(q);
  assert.equal(B.advance(q, .1).boss.task_id, 2);
  B.clear(q);
  assert.equal(B.advance(q, .1), null);
});

test("watching replays the recorded fight; live news never mixes into it", () => {
  const q = B.newQueue(), b = boss(1, { history: [ev("started"), ev("progress"), ev("error", "blocked")] });
  assert.ok(B.watch(q, b, []));
  assert.equal(B.watch(q, b, []), false);
  B.enqueue(q, b, [], beat("help", "unblocked"));
  assert.deepEqual([types(q.scene), types(q.waiting[0])], [["claim", "attack", "counter"], ["recover"]]);
  const quiet = B.newQueue();
  B.watch(quiet, boss(2), []);
  assert.deepEqual(types(quiet.scene), ["standoff"]);
});

test("the shield goes up when blocked and comes down when unblocked", () => {
  const end = (...beats) => {
    const s = B.newScene(boss(1), [], beats.map(b => beat(...b)));
    return B.shieldAt({ ...s, phase: "outro", index: s.beats.length - 1 });
  };
  assert.equal(end(LOST), 1);
  assert.equal(end(["parked", "blocked"]), 1);
  assert.equal(end(["error", "crashed"]), 0);
  assert.equal(end(LOST, ["help", "unblocked"]), 0);
  assert.equal(end(LOST, WON), 0);
  assert.equal(B.shieldAt(B.newScene(boss(1), [], [beat("help", "unblocked")])), 1);
});

test("with reduced motion nobody moves", () => {
  for (const type of Object.keys(B.SECONDS))
    assert.equal(new Set([0, .2, .4, .6, 1].map(k => JSON.stringify(B.heroPose(type, k, true, 700)))).size, 1, type);
});

test("only new events play: not the first load, not twice, not the distant past", () => {
  const at = (seconds, n, task_id) => ({ id: seconds * 1_000_000 + n, task_id }), m = B.newMemory();
  assert.deepEqual(B.freshEvents(m, [at(5000, 7, "a/1")]), []);
  const late = at(5000, 3, "b/1"), twin = at(5000, 7, "b/2"), next = at(5001, 8, "a/1");
  assert.deepEqual(B.freshEvents(m, [next, twin, late, at(5000, 7, "a/1")]), [late, twin, next]);
  assert.deepEqual(B.freshEvents(m, [next, at(100, 1, "a/1")]), []);
  const empty = B.newMemory();
  B.freshEvents(empty, []);
  assert.equal(B.freshEvents(empty, [{ id: 1, task_id: 1 }]).length, 1);
});
