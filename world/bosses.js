"use strict";
// Boss designs: which creature lives in which region, how big it is, and how it leaves.
// The rules are pure functions (tests/bosses.test.js); loading stacks a creature's separate
// animation files into one sheet, so Sprites.draw can draw it like any character.

const Bosses = (() => {
  // Kenney's Pixel Platformer (CC0): one sheet, 24-pixel frames. cols: three frames of one creature.
  // Each variant is a tint ("" = its own colors), so bosses from other boards look different.
  const PACK = "assets/kenney-pixel-platformer/tilemap-characters_packed.png";
  const SPECIES = {
    robot: { row: 2, cols: [3, 4, 5], variants: ["", "#e0604a", "#9a6be0", "#4fc07a"], frame: [24, 24], anchor: [12, 24],
             size: [22, 20], footprint: 22, scale: 5, lift: 0 },
    bat:   { row: 2, cols: [6, 7, 8], variants: ["", "#5a8be0", "#e0c040", "#c050a0"], frame: [24, 24], anchor: [12, 24],
             size: [22, 16], footprint: 22, scale: 4.5, lift: 30 },
    drill: { row: 1, cols: [6, 7, 8], variants: ["", "#4aa0e0", "#50c080", "#e0a040"], frame: [24, 24], anchor: [12, 24],
             size: [18, 20], footprint: 20, scale: 5, lift: 0 },
    jelly: { row: 2, cols: [0, 1, 2], variants: ["", "#e05a8a", "#60d060", "#e0b040"], frame: [24, 24], anchor: [12, 24],
             size: [16, 16], footprint: 18, scale: 5.5, lift: 0 },
  };
  const HOME = { vale: "robot", amber: "bat", frost: "drill", mine: "jelly" };   // region -> creature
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

  const animationsOf = species => {
    const { row, cols: [a, b, c] } = SPECIES[species];
    return { idle: { row, frames: [a, b], fps: 3 }, attack: { row, frames: [b, c, b, c], fps: 10, loop: false },
             hurt: { row, frames: [c, c], fps: 8, loop: false }, death: { row, frames: [a, c, a, c], fps: 6, loop: false } };
  };
  const filesOf = () => [PACK];

  // ---------- loading (browser only) ----------
  const loaded = new Map();   // "species/variant" -> drawable form, or null while loading or if it failed
  function formOf({ species, variant }, loadImage) {
    const key = `${species}/${variant}`;
    if (!loaded.has(key)) {
      loaded.set(key, null);
      loadImage(PACK).then(img => {
        const { frame, anchor } = SPECIES[species], sheet = document.createElement("canvas"), g = sheet.getContext("2d");
        sheet.width = img.width; sheet.height = img.height;
        g.drawImage(img, 0, 0);
        if (variant) {   // keep the shading, take the tint's hue
          g.globalCompositeOperation = "color"; g.fillStyle = variant; g.fillRect(0, 0, sheet.width, sheet.height);
          g.globalCompositeOperation = "destination-in"; g.drawImage(img, 0, 0);
        }
        loaded.set(key, { sheet, frame, anchor, faces: "right", animations: animationsOf(species), tints: new Map() });
      }).catch(err => console.warn(`boss "${key}" skipped, using the drawn fallback:`, err.message));
    }
    return loaded.get(key);
  }

  return { SPECIES, HOME, tierOf, lookFor, sizeFor, wasDefeated, moodOf, animationsOf, filesOf, formOf };
})();

if (typeof module !== "undefined") module.exports = Bosses;
