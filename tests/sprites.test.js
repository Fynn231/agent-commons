"use strict";
// Run through tests/test_sprites.py, or directly: node --test tests/sprites.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const Sprites = require("../world/sprites.js");

const anim = { row: 0, frames: 4, fps: 4 };
const form = (...names) => ({
  layers: ["assets/pack/body.png"], frame: [32, 32], anchor: [16, 32], scale: 2, faces: "left",
  animations: Object.fromEntries(names.map(n => [n, { ...anim }])),
});
const manifest = () => ({ kid: form("idle", "walk", "sleep"), full_power: form("idle", "walk", "attack", "hurt", "victory") });

test("a complete manifest is valid", () => assert.deepEqual(Sprites.validateManifest(manifest()), []));

test("junk and missing forms are reported, not thrown", () => {
  for (const junk of [null, undefined, 3, "x", [], {}]) assert.equal(Sprites.validateManifest(junk).length, 2);
});

test("each bad field is caught", () => {
  const cases = [
    ["kid.layers", m => { m.kid.layers = []; }],
    ["kid.layers", m => { m.kid.layers = ["assets/../../secret.png"]; }],
    ["kid.layers", m => { m.kid.layers = ["https://example.com/a.png"]; }],
    ["kid.layers", m => { m.kid.layers = [{ src: "assets/a.png", tint: "gold" }]; }],
    ["kid.layers", m => { m.kid.layers = [null]; }],
    ["kid.frame", m => { m.kid.frame = [32, 0]; }],
    ["kid.anchor", m => { delete m.kid.anchor; }],
    ["kid.scale", m => { m.kid.scale = -1; }],
    ["kid.faces", m => { m.kid.faces = "up"; }],
    ["kid.animations.sleep", m => { delete m.kid.animations.sleep; }],
    ["full_power.animations.victory", m => { delete m.full_power.animations.victory; }],
    ["full_power.animations.attack", m => { m.full_power.animations.attack.frames = []; }],
    ["full_power.animations.attack", m => { m.full_power.animations.attack.row = -1; }],
    ["full_power.animations.attack", m => { m.full_power.animations.attack.fps = 0; }],
  ];
  for (const [where, breakIt] of cases) {
    const m = manifest(); breakIt(m);
    const errors = Sprites.validateManifest(m);
    assert.equal(errors.length, 1, where);
    assert.ok(errors[0].startsWith(where), errors[0]);
  }
});

test("animations outside the sheet are caught", () => {
  const f = form("idle", "walk");
  assert.deepEqual(Sprites.sheetErrors(f, 128, 32), []);
  f.animations.walk.row = 1;
  assert.equal(Sprites.sheetErrors(f, 128, 32).length, 1);
  f.animations.idle.frames = [4];
  assert.equal(Sprites.sheetErrors(f, 128, 64).length, 1);
});

test("status picks the form, then the animation", () => {
  const pick = (status, more) => [Sprites.formForStatus(status), Sprites.selectAnimation({ status, ...more })];
  assert.deepEqual(pick("asleep"), ["kid", "sleep"]);
  assert.deepEqual(pick("asleep", { moving: true }), ["kid", "walk"]);   // walking to bed
  assert.deepEqual(pick("idle"), ["kid", "idle"]);
  assert.deepEqual(pick("idle", { moving: true }), ["kid", "walk"]);
  assert.deepEqual(pick("working"), ["full_power", "idle"]);
  assert.deepEqual(pick("working", { moving: true }), ["full_power", "walk"]);
  assert.deepEqual(pick("blocked"), ["full_power", "idle"]);
  for (const action of ["attack", "hurt", "victory"])
    assert.deepEqual(pick("working", { action, moving: true }), ["full_power", action]);
});

test("kids never fight, and a finished agent still gets its victory", () => {
  assert.equal(Sprites.selectAnimation({ status: "idle", action: "attack" }), "idle");
  assert.equal(Sprites.selectAnimation({ status: "asleep", form: "full_power", action: "victory" }), "victory");
  assert.equal(Sprites.selectAnimation({ status: "asleep", form: "full_power" }), "idle");
  assert.equal(Sprites.selectAnimation({ status: "working", action: "nonsense" }), "idle");
});

test("recolored layers are valid", () => {
  const m = manifest(); m.kid.layers.push({ src: "assets/pack/hair.png", tint: "#B4bede" });
  assert.deepEqual(Sprites.validateManifest(m), []);
});

test("agents resolve by profile, then sprite, then the default character", () => {
  const registry = require("../world/characters.json"), all = registry.characters;
  const find = agent => Sprites.resolveCharacter(registry, agent);
  assert.equal(find({ profile: "default" }), all.avion);
  assert.equal(find({ profile: "curious", sprite: "curious" }), all.curious);
  assert.equal(find({ sprite: "warden" }), all.warden);   // demo agents have no profile
  for (const odd of ["brand-new-profile", "constructor", "__proto__", "", null, undefined])
    assert.equal(find({ profile: odd, sprite: odd }), all.adventurer);
});

test("loops wrap, one-shots hold their last frame, reduced motion holds one pose", () => {
  const once = { ...anim, frames: [5, 6, 7], loop: false };
  assert.deepEqual([0, .25, 1, 1.25].map(t => Sprites.frameAt(anim, t)), [0, 1, 0, 1]);
  assert.deepEqual([0, .5, 9].map(t => Sprites.frameAt(once, t)), [5, 7, 7]);
  assert.deepEqual([0, .3, 9].map(t => Sprites.frameAt(anim, t, true)), [0, 0, 0]);
  assert.equal(Sprites.frameAt(once, 0, true), 6);
  assert.equal(Sprites.duration(once), .75);
});

test("a transformation swaps forms halfway, at full glow", () => {
  assert.equal(Sprites.morphAt(0, "full_power").form, "kid");
  assert.equal(Sprites.morphAt(.5, "full_power").form, "full_power");
  assert.equal(Sprites.morphAt(.49, "kid").form, "full_power");
  assert.equal(Sprites.morphAt(1, "kid").form, "kid");
  assert.deepEqual([0, .5, 1].map(k => Sprites.morphAt(k, "kid").glow), [0, 1, 0]);
  assert.ok(Sprites.morphAt(.9, "full_power").ring > Sprites.morphAt(.1, "full_power").ring);
  assert.ok(Sprites.morphAt(.9, "kid").ring < Sprites.morphAt(.1, "kid").ring);
});
