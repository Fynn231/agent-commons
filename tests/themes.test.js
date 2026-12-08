"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/themes.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { THEMES, pick, other } = require("../world/themes.js");

const luminance = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
  .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + .05) / (lo + .05); };

test("a saved choice wins, otherwise the system decides", () => {
  assert.equal(pick("light", true), "light");
  assert.equal(pick("dark", false), "dark");
  for (const bad of [null, undefined, "", "toString", "neon"]) { assert.equal(pick(bad, true), "dark"); assert.equal(pick(bad, false), "light"); }
  assert.equal(other("light"), "dark"); assert.equal(other("dark"), "light");
});

test("both themes define the same colors", () => {
  for (const part of ["ui", "world"]) assert.deepEqual(Object.keys(THEMES.light[part]), Object.keys(THEMES.dark[part]));
});

test("text is readable in both themes", () => {
  for (const [name, { ui }] of Object.entries(THEMES)) {
    const pairs = [["primary-text", ui.primary], ...["button-text", "good", "warn", "bad"].map(c => [c, ui.button])];
    for (const bg of ui.panel.match(/#\w{6}/g)) for (const c of ["text", "muted", "heading", "accent"]) pairs.push([c, bg]);
    for (const [color, bg] of pairs) assert.ok(contrast(ui[color], bg) >= 4.5, `${name}: ${color} on ${bg} is ${contrast(ui[color], bg).toFixed(1)}`);
  }
});

test("the page only uses variables the themes define", () => {
  const html = fs.readFileSync(path.join(__dirname, "../world/index.html"), "utf8");
  const used = new Set([...html.matchAll(/var\(--([\w-]+)\)/g)].map(m => m[1]));
  assert.ok(used.size > 10);
  for (const v of used) assert.ok(v in THEMES.light.ui, v);
});
