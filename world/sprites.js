"use strict";
// Sprite engine: character manifests -> ready-to-draw sheets, plus the rules for which animation
// plays. The rules are pure functions so tests/sprites.test.js can run them without a browser.
//
// A manifest (world/sprites/<name>.json) has two forms, "kid" and "full_power". Each form has:
//   layers      images drawn on top of each other, back to front (body, clothes, hair...): a path,
//               or { src, tint: "#rrggbb" } to recolor one layer and keep its shading
//   frame       [width, height] of one frame in the sheet
//   anchor      [x, y] inside the frame that stands on the ground
//   scale       how many world units one sheet pixel takes
//   faces       "left" or "right": the way the art is drawn; it's mirrored for the other way
//   animations  name -> { row, frames: count or list of columns, fps, loop (default true),
//               rotate (degrees, e.g. to lay a standing frame down for sleep) }
// Optional "outfits" for full power, earned by level: [{ level, name, swap: { old layer path: new layer } }].
// Characters must also be listed in world/sprites/index.json. Anything missing or invalid falls
// back to the procedural drawing in index.html.

const Sprites = (() => {
  const REQUIRED = {
    kid: ["idle", "walk", "sleep"],
    full_power: ["idle", "walk", "attack", "hurt", "victory"],
  };
  const MORPH_SECONDS = 0.9;
  const MAX_QUEUED_ACTIONS = 4;   // a burst of events can't hold an agent in battle form for long

  // ---------- rules ----------
  const isCount = n => Number.isInteger(n) && n > 0;
  const isIndex = n => Number.isInteger(n) && n >= 0;
  const columns = anim => Array.isArray(anim.frames) ? anim.frames : Array.from({ length: anim.frames }, (_, i) => i);

  const layerPath = layer => typeof layer === "string" ? layer : layer?.src;
  const layerOk = layer => {
    const path = layerPath(layer);
    return typeof path === "string" && path.startsWith("assets/") && !path.split("/").includes("..") &&
      (layer.tint === undefined || /^#[0-9a-f]{6}$/i.test(layer.tint));
  };

  function validateManifest(manifest) {
    const errors = [];
    for (const [form, names] of Object.entries(REQUIRED)) {
      const f = manifest?.[form];
      if (!f || typeof f !== "object") { errors.push(`${form}: missing`); continue; }
      if (!Array.isArray(f.layers) || !f.layers.length || !f.layers.every(layerOk))
        errors.push(`${form}.layers: need paths under assets/, with tints as #rrggbb`);
      if (!Array.isArray(f.frame) || f.frame.length !== 2 || !f.frame.every(isCount)) errors.push(`${form}.frame: need [width, height]`);
      if (!Array.isArray(f.anchor) || f.anchor.length !== 2 || !f.anchor.every(Number.isFinite)) errors.push(`${form}.anchor: need [x, y]`);
      if (!(Number.isFinite(f.scale) && f.scale > 0)) errors.push(`${form}.scale: need a positive number`);
      if (f.faces !== "left" && f.faces !== "right") errors.push(`${form}.faces: need "left" or "right"`);
      for (const name of names) if (!f.animations?.[name]) errors.push(`${form}.animations.${name}: missing`);
      for (const [name, a] of Object.entries(f.animations || {})) {
        const framesOk = isCount(a?.frames) || (Array.isArray(a?.frames) && a.frames.length > 0 && a.frames.every(isIndex));
        if (!isIndex(a?.row) || !framesOk || !(Number.isFinite(a.fps) && a.fps > 0))
          errors.push(`${form}.animations.${name}: need row, frames and fps`);
      }
    }
    const worn = (manifest?.full_power?.layers || []).map(layerPath);
    for (const o of manifest?.outfits || [])
      if (!isCount(o.level) || !o.name || !o.swap || !Object.entries(o.swap).every(([old, layer]) => worn.includes(old) && layerOk(layer)))
        errors.push(`outfits: "${o.name}" needs a level and layers to swap`);
    return errors;
  }

  // The layers a hero of this level wears: each outfit earned replaces some.
  function outfitLayers(form, outfits, level) {
    const swaps = Object.assign({}, ...(outfits || []).filter(o => o.level <= level).map(o => o.swap));
    return form.layers.map(layer => swaps[layerPath(layer)] || layer);
  }

  // Animations that point outside the loaded sheet (only known once the images are in).
  function sheetErrors(form, width, height) {
    return Object.entries(form.animations)
      .filter(([, a]) => (a.row + 1) * form.frame[1] > height || (Math.max(...columns(a)) + 1) * form.frame[0] > width)
      .map(([name]) => `${name}: outside the ${width}x${height} sheet`);
  }

  // Same rule as commons/store.py form_for_status: resting agents are kids, the rest power up.
  const formForStatus = status => status === "asleep" || status === "idle" ? "kid" : "full_power";

  // status -> form -> animation. `form` is the form on screen, which can lag behind the status
  // while a last attack or victory finishes. Only full-power agents fight.
  function selectAnimation({ status, form = formForStatus(status), moving = false, action = null }) {
    if (form === "full_power" && REQUIRED.full_power.includes(action)) return action;
    if (moving) return "walk";
    return form === "kid" && status === "asleep" ? "sleep" : "idle";
  }

  // Who an agent is in the game (world/characters.json): by Hermes profile first, then by the
  // feed's sprite name (the demo and the prototype database), else the default adventurer.
  function resolveCharacter(registry, agent) {
    const own = (map, key) => key != null && Object.hasOwn(map, key) ? map[key] : undefined;
    return registry.characters[own(registry.profiles, agent.profile)] ||
      own(registry.characters, agent.sprite) || registry.characters[registry.default];
  }

  const duration = anim => columns(anim).length / anim.fps;

  // Sheet column to show after `seconds`. With reduced motion every animation is one still pose.
  function frameAt(anim, seconds, still = false) {
    const cols = columns(anim), once = anim.loop === false;
    if (still) return cols[once ? Math.floor(cols.length / 2) : 0];
    const i = Math.floor(Math.max(0, seconds) * anim.fps);
    return cols[once ? Math.min(i, cols.length - 1) : i % cols.length];
  }

  // One transformation, k from 0 to 1: the old form whites out, they swap halfway, the new one
  // settles. The ring bursts outward when powering up and closes in when powering down.
  function morphAt(k, to) {
    const up = to === "full_power", from = up ? "kid" : "full_power";
    const glow = 1 - Math.abs(2 * k - 1);
    return { form: k < .5 ? from : to, glow, stretch: 1 + (up ? .25 : -.15) * glow, ring: up ? k : 1 - k };
  }

  // ---------- loading and drawing (browser only) ----------
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`can't load ${src}`));
      img.src = src.split("/").map(encodeURIComponent).join("/");
    });
  }

  function makeCanvas(width, height) {
    const c = document.createElement("canvas");
    c.width = width; c.height = height;
    return c;
  }

  // Takes hue and saturation from the tint and keeps the art's own light and dark.
  function recolor(img, tint) {
    const c = makeCanvas(img.width, img.height), g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    g.globalCompositeOperation = "color"; g.fillStyle = tint; g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = "destination-in"; g.drawImage(img, 0, 0);
    return c;
  }

  async function loadForm(form) {
    const images = await Promise.all(form.layers.map(async layer => {
      const img = await loadImage(layerPath(layer));
      return layer.tint ? recolor(img, layer.tint) : img;
    }));
    // Some layers (capes, ears) are a column narrower than the body, so size to the widest.
    const sheet = makeCanvas(Math.max(...images.map(i => i.width)), Math.max(...images.map(i => i.height)));
    const errors = sheetErrors(form, sheet.width, sheet.height);
    if (errors.length) throw new Error(errors.join("; "));
    const g = sheet.getContext("2d");
    for (const img of images) g.drawImage(img, 0, 0);
    return { ...form, sheet, tints: new Map() };
  }

  // A one-color silhouette of the whole sheet, made once per color, for glows and hit flashes.
  function tinted(form, color) {
    if (!form.tints.has(color)) {
      const c = makeCanvas(form.sheet.width, form.sheet.height), g = c.getContext("2d");
      g.drawImage(form.sheet, 0, 0);
      g.globalCompositeOperation = "source-in"; g.fillStyle = color; g.fillRect(0, 0, c.width, c.height);
      form.tints.set(color, c);
    }
    return form.tints.get(color);
  }

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res.json();
  }

  // A loaded character as it looks at this level.
  const wear = (character, level) => character && { ...character, full_power: character.outfits.filter(o => o.level <= level).pop()?.form || character.full_power };

  // Map of name -> { kid, full_power, outfits }. One broken character never stops the others.
  async function loadAll() {
    const characters = new Map();
    await Promise.all((await fetchJson("sprites/index.json")).map(async name => {
      try {
        const manifest = await fetchJson(`sprites/${name}.json`);
        const errors = validateManifest(manifest);
        if (errors.length) throw new Error(errors.join("; "));
        const [kid, full_power] = await Promise.all([loadForm(manifest.kid), loadForm(manifest.full_power)]);
        const outfits = await Promise.all((manifest.outfits || []).map(async o =>
          ({ level: o.level, name: o.name, form: await loadForm({ ...manifest.full_power, layers: outfitLayers(manifest.full_power, manifest.outfits, o.level) }) })));
        characters.set(name, { kid, full_power, outfits });
      } catch (err) {
        console.warn(`sprite "${name}" skipped, using the drawn fallback:`, err.message);
      }
    }));
    return characters;
  }

  // Draws one frame standing on (x, y). tints: { color, alpha } lay silhouettes over it.
  function draw(ctx, form, name, seconds, x, y, { facing = "right", stretch = 1, still = false, smooth = false, tints = [] } = {}) {
    const anim = form.animations[name], [w, h] = form.frame, [ax, ay] = form.anchor;
    const sx = frameAt(anim, seconds, still) * w, sy = anim.row * h, size = form.scale * stretch;
    ctx.save();
    ctx.imageSmoothingEnabled = smooth;
    ctx.translate(x, y);
    if (anim.rotate) ctx.translate(0, -w * size / 5);   // a lying sprite rests on its side, not its feet
    ctx.scale(facing === form.faces ? size : -size, size);
    if (anim.rotate) { ctx.rotate(anim.rotate * Math.PI / 180); ctx.translate(0, h / 4); }
    ctx.drawImage(form.sheet, sx, sy, w, h, -ax, -ay, w, h);
    for (const { color, alpha } of tints) if (alpha > 0) {
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.drawImage(tinted(form, color), sx, sy, w, h, -ax, -ay, w, h);
    }
    ctx.restore();
  }

  return { MORPH_SECONDS, MAX_QUEUED_ACTIONS, validateManifest, outfitLayers, wear, sheetErrors, formForStatus, selectAnimation,
           resolveCharacter, duration, frameAt, morphAt, fetchJson, loadImage, loadAll, draw };
})();

if (typeof module !== "undefined") module.exports = Sprites;
