"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { blocks, taskFrom } = require("../world/council.js");

test("a verdict becomes a task for one agent; no verdict, no task", () => {
  const note = "# Council, 2026-12-09 22:58\n\n## The problem\n\nFix the login\n\n## Verdict (written by Claude)\n\nUse one session store.\n\n## After reading each other\n\n### Claude\n\nyes\n\n## First answers\n\n### Claude\n\nhm";
  const task = taskFrom(note);
  assert.match(task, /## The problem\n\nFix the login\n\n## The council's plan\n\nUse one session store\.\n\nBefore you start/);
  assert.doesNotMatch(task, /After reading|First answers|hm/);
  assert.equal(taskFrom("# Council\n\n## The problem\n\nX\n\n## Verdict\n\nNobody could write it up. The answers are below.\n"), null);
  assert.equal(taskFrom("# Council\n\n## The problem\n\nX\n\nOnly Claude answered, so nothing was debated.\n"), null);
  assert.equal(taskFrom(null), null);
});

test("a council note becomes headings and plain paragraphs", () => {
  assert.deepEqual(blocks("# Council\n\n## The plan\n\n- **Do** <b>this</b>\n### Claude"),
    [["h2", "Council"], ["h3", "The plan"], ["p", "- Do <b>this</b>"], ["h4", "Claude"]]);
});

const Room = require("../world/council_room.js");

test("everyone gets a seat inside the room, facing the middle", () => {
  for (const n of [1, 2, 4, 7]) {
    const seats = Room.seats(n);
    assert.equal(seats.length, n);
    assert.ok(seats.every(s => s.x > 0 && s.x < Room.W && s.y < Room.H && s.width > 60));
  }
  assert.deepEqual(Room.seats(2).map(s => s.facing), ["right", "left"]);
});

test("a speech bubble holds the first words, and says when there's more", () => {
  const measure = text => text.length;
  assert.deepEqual(Room.wrap("**Keep** a small suite", 12, 3, measure), ["Keep a small", "suite"]);
  assert.deepEqual(Room.wrap("one two three four five six", 9, 2, measure), ["one two", "thr…"]);
});

test("the room says which round it is, and names match their heroes", () => {
  assert.equal(Room.title(2, true), "Round 2: they read each other and push back");
  assert.equal(Room.title(3, false), "The council has spoken");
  assert.deepEqual(["Claude", "ChatGPT", "Avion", "Curious"].map(Room.profileOf), ["claude-code", "codex", "avion", "curious"]);
});
