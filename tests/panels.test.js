"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/panels.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../world/panels.js");

const NOW = 1_800_000_000;
const facts = panel => Object.fromEntries(panel.facts);

test("the indicator tells demo, live, Avion unreachable and a stopped game apart", () => {
  const says = (...args) => { const c = P.connectionText(...args, 4, NOW); return [c.text, c.tone]; };
  assert.deepEqual(says("demo", null), ["demo", "demo"]);
  assert.deepEqual(says("up", { ok: true, unreadable: [] }), ["live", "good"]);
  assert.deepEqual(says("up", undefined), ["live", "good"]);   // the prototype database
  assert.deepEqual(says("up", { ok: false, unreadable: [] }), ["Avion unreachable", "bad"]);
  assert.deepEqual(says("up", { ok: true, unreadable: ["x"] }), ["live, 1 board unreadable", "warn"]);
  assert.deepEqual(says("down", { ok: true, unreadable: [] }), ["game server stopped", "bad"]);
  assert.match(P.connectionText("up", { ok: true, unreadable: [], last_activity: NOW - 7200 }, 4, NOW).detail, /4 boards.*2 hours ago/);
});

test("polling slows down while nothing answers, and no further than ten seconds", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 5000].map(P.pollDelay), [1000, 2000, 4000, 8000, 10000, 10000, 10000]);
  assert.equal(P.pollDelay(0), P.POLL_MS);
});

test("a boss panel shows the real task", () => {
  const p = P.bossPanel({ title: "Ship it", boardName: "R&D", hermes_status: "running", stale: true, difficulty: "high", party: { curious: "attack" },
                          heartbeat_at: NOW - 3600, created_at: NOW - 86400, log: [{ kind: "claimed", at: NOW - 60 }, { kind: "brand_new_kind", at: NOW }] }, id => id.toUpperCase(), NOW);
  assert.deepEqual(facts(p), { Status: "Running, but no heartbeat", "Assigned to": "CURIOUS", Difficulty: "High", "Last heartbeat": "1 hour ago", Created: "1 day ago" });
  assert.deepEqual(p.log, [["Claimed", "1 minute ago"], ["Brand new kind", "just now"]]);
  const bare = facts(P.bossPanel({ name: "x", state: "open", difficulty: "low", heartbeat_at: null }, id => id, NOW));
  assert.deepEqual([bare["Assigned to"], bare["Last heartbeat"]], ["Nobody", "never"]);
});

test("a hero panel shows the current task and how many more there are", () => {
  const tasks = [{ task_id: 1, title: "One" }, { task_id: 2, title: "Two" }], level = { level: 2, into: 50, needed: 200 };
  const busy = facts(P.heroPanel({ status: "blocked", task_id: 2 }, { name: "Curious", level, tasks }, NOW));
  assert.deepEqual(busy, { Status: "Blocked", Level: "2 (50 of 200 XP)", "Working on": "Two", "Other open tasks": "1" });
  const resting = facts(P.heroPanel({ status: "asleep", task_id: null }, { name: "A", level: null, tasks: [] }, NOW));
  assert.deepEqual(resting, { Status: "Resting", "Working on": "Nothing" });
});

test("a hero panel lists chat sessions", () => {
  const sessions = [{ name: "Build", status: "working", model: "gpt-test", at: NOW - 60 }, { name: "Notes", status: "idle", model: null, at: NOW - 600 }];
  const p = P.heroPanel({ status: "working", task_id: null, sessions }, { name: "Avion", level: null, tasks: [] }, NOW);
  assert.deepEqual(p.facts.slice(2), [["Chat, working", "Build (gpt-test, 1 minute ago)"], ["Chat, idle", "Notes (unknown model, 10 minutes ago)"]]);
});

test("a quest's stage is what Hermes says, with no made-up percentage", () => {
  const at = (boss) => { const s = P.stageOf(boss); return [s.step, s.stuck, s.label]; };
  assert.deepEqual(at({ hermes_status: "ready" }), [1, false, "Waiting"]);
  assert.deepEqual(at({ hermes_status: "running" }), [2, false, "Working"]);
  assert.deepEqual(at({ hermes_status: "running", stale: true }), [2, true, "Working, but silent"]);
  assert.deepEqual(at({ hermes_status: "review" }), [3, false, "Review"]);
  assert.deepEqual(at({ hermes_status: "blocked" }), [1, true, "Blocked before starting"]);
  assert.deepEqual(at({ hermes_status: "blocked", history: [{ kind: "started" }] }), [2, true, "Blocked partway"]);
});

test("the quest list groups by board and follows the filter", () => {
  const boards = [{ slug: "a", name: "A" }, { slug: "b", name: "B" }], bosses = [{ task_id: 1, board: "b" }, { task_id: 2 }];
  const shape = filter => P.questList(bosses, boards, filter).map(g => [g.name, g.tasks.length]);
  assert.deepEqual(shape(""), [["A", 0], ["B", 1], ["Other", 1]]);
  assert.deepEqual(shape("b"), [["B", 1]]);
});

test("an outside agent's panel shows sessions, models, today's output and plan limits", () => {
  const hero = { id: "codex", status: "working", working: 1, today: { "claude-haiku-5-5": 900, "claude-opus-5-5": 1234567 },
    sessions: [{ name: "Paint the sign", project: "sign", status: "working", model: "claude-sonnet-5-5", context: 212041 },
               { name: "song", project: "song", status: "idle", model: "gpt-test" }],
    limits: { at: 1000, windows: [{ minutes: 300, used: 63, resets_at: 1500 }, { minutes: 10080, used: 41, resets_at: 9999 }] } };
  const panel = P.outsidePanel(hero, { name: "Codex", title: "ChatGPT Codex" }, 2000);
  const facts = Object.fromEntries(panel.facts);
  assert.equal(facts.Status, "Working in 1 of 2 open");
  assert.equal(facts["Written today"], "Opus 5.5: 1.2M, Haiku 5.5: 900");
  assert.match(facts["5-hour limit"], /^Reset since last seen/);
  assert.match(facts["7-day limit"], /^41% used/);
  assert.deepEqual(panel.log, [["Paint the sign", "Working", "sign · Sonnet 5.5 · 212k context"], ["song", "Idle", "gpt-test"]]);
  assert.equal(P.workingOn(hero), "Paint the sign");
  assert.equal(P.workingOn({ status: "idle", sessions: [] }), "");
});

test("a project boss shows its estimate and its tasks; the quest list opens the project", () => {
  const project = { task_id: "careeros", kind: "project", board: "careeros", title: "CareerOS", estimate: 40, done: 1, open: 2,
    hermes_status: "running", state: "in_battle", difficulty: "low", party: { claude: "attack" },
    tasks: [{ task_id: "careeros/t1", title: "Resume", hermes_status: "running", state: "in_battle", started: true, estimate: 35 },
            { task_id: "careeros/t2", title: "Tracker", hermes_status: "ready", state: "open", started: false, estimate: 0 }] };
  const panel = P.bossPanel(project, id => id, 0);
  assert.equal(panel.meter.value, 40);
  assert.match(panel.meter.label, /About 40% done \(an estimate/);
  assert.deepEqual(panel.log, [["Resume", "Working, counts as 35%"], ["Tracker", "Waiting, counts as 0%"]]);
  const [group] = P.questList([project], [{ slug: "careeros", name: "CareerOS", done: 1, total: 3 }], "");
  assert.deepEqual(group.tasks.map(t => [t.project, t.title]), [["careeros", "Resume"], ["careeros", "Tracker"]]);
  const goal = P.bossPanel({ kind: "goal", title: "35 applications today", count: 4, target: 35, period: "day", source: "Pipeline Records.json", as_of: "2026-10-15" }, id => id, 0);
  assert.equal(goal.meter.label, "4 of 35 today");
  assert.deepEqual(goal.facts[1], ["Counted from", "Pipeline Records.json, last updated 2026-10-15"]);
});
