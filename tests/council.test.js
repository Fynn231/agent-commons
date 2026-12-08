"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { blocks } = require("../world/council.js");

test("a council note becomes headings and plain paragraphs", () => {
  assert.deepEqual(blocks("# Council\n\n## The plan\n\n- **Do** <b>this</b>\n### Claude"),
    [["h2", "Council"], ["h3", "The plan"], ["p", "- Do <b>this</b>"], ["h4", "Claude"]]);
});
