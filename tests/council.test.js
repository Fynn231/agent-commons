"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { blocks } = require("../world/council.js");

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
