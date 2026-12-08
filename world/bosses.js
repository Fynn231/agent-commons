"use strict";
// Boss designs: which creature lives in which region, how big it is, and how it leaves.
// The rules are pure functions (tests/bosses.test.js); loading stacks a creature's separate
// animation files into one sheet, so Sprites.draw can draw it like any character.

const Bosses = (() => {
  const PACK = "assets/fantasy-creatures-bundle/";
  // frame: one frame in the files. anchor: the point that stands on the ground. size: the creature
  // itself when idle. footprint: how much floor it needs (tails may hang over). All in sheet pixels.
  // scale: world units per sheet pixel at full size. lift: how far it floats.
  const SPECIES = {
    dragon: { dir: "Emberwing_Dragon", variants: ["venom", "ember", "frost", "void"], frame: [264, 184], anchor: [97, 150],
              size: [192, 115], footprint: 160, scale: 1, lift: 0, attack: ["fire_breath", 10] },
    fox:    { dir: "Spirit_Fox", variants: ["ember", "gold", "shadow", "spirit"], frame: [224, 144], anchor: [77, 138],
              size: [137, 108], footprint: 137, scale: 1, lift: 0, attack: ["foxfire", 8] },
    golem:  { dir: "Rune_Golem", variants: ["frost", "crystal", "magma", "void"], frame: [208, 184], anchor: [93, 180],
              size: [100, 155], footprint: 110, scale: .75, lift: 0, attack: ["slam", 8] },
    jelly:  { dir: "Abyss_Jelly", variants: ["aether", "ember", "toxic", "void"], frame: [176, 184], anchor: [88, 161],
              size: [97, 138], footprint: 110, scale: .8, lift: 10, attack: ["sting", 8] },
  };
  const HOME = { vale: "dragon", amber: "fox", frost: "golem", mine: "jelly" };   // region -> creature
  const TIERS = { low: 1, medium: 2, high: 3 };
  const TIER_SIZE = [.7, .85, 1];

  const tierOf = difficulty => TIERS[difficulty] || 1;

  // A region's own board gets the creature's first color; boards that moved in get one of the others.
  function lookFor(region, homeBoard, board, hash = 0) {
    const species = HOME[region], [first, ...others] = SPECIES[species].variants;
    return { species, variant: !board || board === homeBoard ? first : others[hash % others.length] };
  }

  // World size of a boss in a slot with `space` units of floor. A tight slot shrinks every tier
  // alike, so a harder boss is always bigger than an easier one beside it.
  function sizeFor(species, difficulty, space) {
    const s = SPECIES[species], fit = Math.min(1, space / (s.footprint * s.scale));
    const scale = s.scale * fit * TIER_SIZE[tierOf(difficulty) - 1];
    return { scale, w: s.size[0] * scale, h: s.size[1] * scale, lift: s.lift, reach: s.footprint * scale / 2 + 26 };
  }

  // Why a boss left the feed. Only a verified completion is a defeat: the feed lists completed
  // tasks. Only the demo has no such list; it brings HP to 0 on approval.
  const wasDefeated = (boss, completed) => completed ? completed.includes(boss.task_id) : boss.hp <= 0;

  // What a boss is doing, strongest first. A stale boss stands frozen: nobody is really fighting it.
  function moodOf(boss) {
    if (boss.stale) return "stale";
    return ["in_battle", "in_review", "blocked"].includes(boss.state) ? boss.state : "open";
  }

  const animationsOf = species => ({
    idle: { file: "idle", row: 0, frames: 8, fps: 7 },
    attack: { file: SPECIES[species].attack[0], row: 1, frames: SPECIES[species].attack[1], fps: 11, loop: false },
    hurt: { file: "hurt", row: 2, frames: 4, fps: 10, loop: false },
    death: { file: "death", row: 3, frames: 8, fps: 8, loop: false },
  });
  const filesOf = (species, variant) => Object.values(animationsOf(species))
    .map(a => `${PACK}${SPECIES[species].dir}/${variant}/${a.file}_sheet.png`);

  // ---------- loading (browser only) ----------
  const loaded = new Map();   // "species/variant" -> drawable form, or null while loading or if it failed
  function formOf({ species, variant }, loadImage) {
    const key = `${species}/${variant}`;
    if (!loaded.has(key)) {
      loaded.set(key, null);
      Promise.all(filesOf(species, variant).map(loadImage)).then(images => {
        const { frame, anchor } = SPECIES[species], sheet = document.createElement("canvas");
        sheet.width = Math.max(...images.map(i => i.width)); sheet.height = frame[1] * images.length;
        images.forEach((img, row) => sheet.getContext("2d").drawImage(img, 0, row * frame[1]));
        loaded.set(key, { sheet, frame, anchor, faces: "right", animations: animationsOf(species), tints: new Map() });
      }).catch(err => console.warn(`boss "${key}" skipped, using the drawn fallback:`, err.message));
    }
    return loaded.get(key);
  }

  return { SPECIES, HOME, tierOf, lookFor, sizeFor, wasDefeated, moodOf, animationsOf, filesOf, formOf };
})();

if (typeof module !== "undefined") module.exports = Bosses;
