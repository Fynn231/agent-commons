"use strict";
// Battle cutscenes: real task events become beats of a side-view fight, party left, boss right.
// The rules (beats, queue, timing) are pure functions, tested in tests/battles.test.js; drawing is
// at the bottom. A worker's report is an attack that costs no HP: only a completed task does that.

const Battles = (() => {
  const SECONDS = { claim: 2.2, attack: 2, counter: 2.4, shield: 1.8, recover: 2, finisher: 3.8, standoff: 2.6 };
  const INTRO = .9, OUTRO = .4;
  const MAX_WAITING = 4, MAX_BEATS = 8;
  const BLOCKING = new Set(["blocked", "block_loop_detected"]);   // setbacks that raise the shield

  // ---------- events ----------
  const LATE_IDS = 120 * 1_000_000;   // Hermes event ids are seconds * 1e6: how late an event may turn up

  // Events not seen before, oldest first. Boards are read one after another, so a new event can
  // have a lower id than one already shown. Much older ones are the past coming back into view
  // (a board that was briefly unreadable), not news. The first call only takes note.
  function freshEvents(memory, events) {
    const key = ev => `${ev.id}|${ev.task_id}`, first = memory.newest === null;
    const fresh = first ? [] : events.filter(ev => !memory.seen.has(key(ev)) && ev.id > memory.newest - LATE_IDS);
    for (const ev of events) { memory.seen.add(key(ev)); memory.newest = Math.max(memory.newest ?? 0, ev.id); }
    memory.newest ??= 0;
    for (const old of memory.seen) if (memory.seen.size > 500) memory.seen.delete(old); else break;
    return fresh.sort((p, q) => p.id - q.id);
  }
  const newMemory = () => ({ seen: new Set(), newest: null });

  // What an event looks like in a fight, or null. In the prototype database "done" is only the
  // worker's word; there the approved review is what defeats a boss.
  function beatFor(ev) {
    const content = ev.content || "", beat = type => ({ type, content, agent: ev.agent_id, at: ev.at });
    switch (ev.kind) {
      case "started": return beat("claim");
      case "progress": return beat("attack");
      case "done": return beat(content === "completed" ? "finisher" : "attack");
      case "review": return beat(content.startsWith("approved") ? "finisher" : "counter");
      case "error": return beat("counter");
      case "parked": return beat("shield");
      case "help": return content === "unblocked" ? beat("recover") : null;
      default: return null;
    }
  }

  // ---------- scenes ----------
  function addBeat(scene, beat) {
    const last = scene.beats[scene.beats.length - 1], lastStarted = scene.phase === "beat" && scene.index === scene.beats.length - 1;
    if (last?.type === "finisher") return;   // it's over
    if (last?.type === "counter" && beat.type === "counter" && !lastStarted) scene.beats[scene.beats.length - 1] = beat;
    else if (scene.beats.length < MAX_BEATS || beat.type === "finisher") scene.beats.push(beat);
  }
  const newScene = (boss, party, beats, replay = false) => {
    const scene = { boss, party, beats: [], replay, phase: "intro", index: 0, t: 0 };
    for (const b of beats) addBeat(scene, b);
    return scene;
  };

  // One scene at a time. News about a fight that's on or waiting joins it; everything else lines
  // up. If too many are waiting, the oldest goes, but defeats are kept as long as possible.
  const newQueue = () => ({ scene: null, waiting: [] });
  function enqueue(queue, boss, party, beat) {
    const same = s => s && !s.replay && s.boss.task_id === boss.task_id;
    const open = same(queue.scene) && queue.scene.phase !== "outro" ? queue.scene : queue.waiting.find(same);
    if (open) { addBeat(open, beat); return; }
    queue.waiting.push(newScene(boss, party, [beat]));
    if (queue.waiting.length > MAX_WAITING) {
      const minor = queue.waiting.findIndex(s => !s.beats.some(b => b.type === "finisher"));
      queue.waiting.splice(Math.max(0, minor), 1);
    }
  }

  // Plays a boss's recorded history; without one, the two sides just size each other up.
  function watch(queue, boss, party) {
    if (queue.scene) return false;
    const beats = (boss.history || []).map(ev => beatFor(ev)).filter(Boolean);
    queue.scene = newScene(boss, party, beats.length ? beats : [{ type: "standoff", content: "" }], true);
    return true;
  }
  const skip = queue => { queue.scene = null; };
  const clear = queue => { queue.scene = null; queue.waiting.length = 0; };

  function advance(queue, dt) {
    if (!queue.scene) queue.scene = queue.waiting.shift() || null;
    const s = queue.scene;
    if (!s) return null;
    s.t += dt;
    const length = s.phase === "intro" ? INTRO : s.phase === "outro" ? OUTRO : SECONDS[s.beats[s.index].type];
    if (s.t < length) return s;
    s.t = 0;
    if (s.phase === "intro") s.phase = "beat";
    else if (s.phase === "outro") queue.scene = null;
    else if (s.index + 1 < s.beats.length) s.index++;
    else s.phase = "outro";
    return queue.scene;
  }

  const beatAt = s => s.beats[s.index];
  const progress = s => s.phase === "intro" ? 0 : s.phase === "outro" ? 1 : Math.min(1, s.t / SECONDS[beatAt(s).type]);
  const STRUCK = .42;   // how far into a beat the blow lands

  // HP in the scene: whatever it is now (a project's HP is an estimate that moves on its own), until a finisher lands.
  function hpAt(s) {
    const start = s.boss.hp > 0 ? s.boss.hp : 100;
    return beatAt(s).type === "finisher" ? start * (1 - Math.max(0, Math.min(1, (progress(s) - STRUCK) / .15))) : start;
  }

  const raises = beat => beat.type === "shield" || (beat.type === "counter" && BLOCKING.has(beat.content));
  // How solid the boss's shield is, 0 to 1.
  function shieldAt(s) {
    const first = s.beats[0].type;
    let up = first === "recover" || (first === "standoff" && s.boss.state === "blocked");
    for (const b of s.beats.slice(0, s.index)) up = raises(b) || (up && (b.type === "attack" || b.type === "counter"));
    const beat = beatAt(s), k = progress(s);
    if (raises(beat)) return up ? 1 : Math.max(0, Math.min(1, (k - (beat.type === "shield" ? .2 : .65)) / .2));
    if (!up) return 0;
    return ["recover", "claim", "finisher"].includes(beat.type) ? Math.max(0, 1 - k / .25) : 1;
  }

  // ---------- words ----------
  const SETBACKS = {
    blocked: "The task is blocked.", block_loop_detected: "The task keeps getting blocked.", crashed: "The worker crashed.",
    gave_up: "The worker gave up.", timed_out: "The worker ran out of time.",
  };
  function caption(beat, hero, boss) {
    switch (beat.type) {
      case "claim": return [`${hero} takes on the quest!`, "The task was claimed."];
      case "attack": return beat.content === "task_completed" ? [`${hero} completes a task!`, "One of the project's tasks is done. The boss loses HP."]
        : [`${hero} strikes!`, "The worker reported in."];
      case "finisher": return [`${hero} lands the finishing blow!`, "Completed. The boss is defeated."];
      case "counter": return ["The boss strikes back!", SETBACKS[beat.content] || (beat.content.startsWith("rejected") ? "The review was rejected." : "The worker hit an error.")];
      case "shield": return ["The boss raises its shield.", "The task was blocked before anyone started on it."];
      case "recover": return [`The shield breaks. ${hero} recovers!`, "The task was unblocked."];
      default: return boss.state === "blocked" ? ["The boss waits behind its shield.", "The task is blocked."]
        : ["The boss waits for a challenger.", "Nothing has happened on this task yet."];
    }
  }
  function ago(seconds) {
    for (const [size, unit] of [[86400, "day"], [3600, "hour"], [60, "minute"]]) {
      const n = Math.floor(seconds / size);
      if (n >= 1) return `${n} ${unit}${n > 1 ? "s" : ""} ago`;
    }
    return "just now";
  }

  // ---------- drawing (browser only) ----------
  const GROUND = 548, HERO_X = 400, BOSS_X = 890, HERO_SIZE = 2.1, BOSS_SIZE = 2.2;
  const between = (k, from, to) => Math.max(0, Math.min(1, (k - from) / (to - from)));
  const ease = k => k * k * (3 - 2 * k);

  // Where the acting hero is and what they're doing, k of the way through a beat.
  function heroPose(type, k, still, reach) {
    const home = { x: HERO_X, anim: "idle", t: null, form: "full_power", facing: "right", glow: 0 };
    if (still) return { ...home, anim: { attack: "attack", finisher: "victory", counter: "hurt" }[type] || "idle", t: 0 };
    switch (type) {
      case "claim": {   // walks in as a kid, then powers up
        const m = between(k, .55, .85);
        return { ...home, x: -60 + (HERO_X + 60) * between(k, 0, .5), anim: k < .5 ? "walk" : "idle", form: m < .5 ? "kid" : "full_power", glow: m > 0 && m < 1 ? 1 - Math.abs(2 * m - 1) : 0 };
      }
      case "attack": case "finisher": {
        const out = ease(between(k, .05, .28)), last = type === "finisher", back = last ? 0 : ease(between(k, .68, .92));
        const x = HERO_X + (reach - HERO_X) * (out - back);
        if (k > .05 && k < .28) return { ...home, x, anim: "walk" };
        if (k >= .28 && k < .58) return { ...home, x, anim: "attack", t: between(k, .28, .58) };
        if (last && k >= .58) return { ...home, x, anim: "victory", t: between(k, .58, .9) };
        return { ...home, x, anim: back > 0 && back < 1 ? "walk" : "idle", facing: back > 0 && back < 1 ? "left" : "right" };
      }
      case "counter": {
        const hit = between(k, STRUCK, .75);
        return { ...home, x: HERO_X - 50 * Math.sin(Math.PI * hit), anim: hit > 0 && hit < 1 ? "hurt" : "idle", t: hit };
      }
      default: return home;
    }
  }

  // env: { W, H, now, still, label, fit, colors (the theme's ui), backdrop(region), hero(id) -> { name, accent, level, forms, fallback(x, y, full, size) },
  //        bossForm(boss), bossFallback(boss, x, y, h), shield(x, y, rx, ry), demo }
  function draw(ctx, s, env) {
    const { W, H, now, still, label } = env, beat = beatAt(s), k = progress(s), boss = s.boss;
    const size = Bosses.sizeFor(boss.look.species, boss.difficulty, Infinity);
    const scale = size.scale * BOSS_SIZE, w = size.w * BOSS_SIZE, h = size.h * BOSS_SIZE;
    const bossTop = GROUND - size.lift * 2 - h, struck = (beat.type === "attack" || beat.type === "finisher") && k >= STRUCK;
    const fade = s.phase === "intro" ? Math.min(1, s.t / .3) : s.phase === "outro" ? 1 - s.t / OUTRO : 1;
    ctx.save();
    ctx.globalAlpha = Math.max(0, fade);
    const layer = alpha => { ctx.globalAlpha = Math.max(0, Math.min(1, alpha)) * Math.max(0, fade); };

    ctx.save();
    const jolt = ["attack", "finisher", "counter"].includes(beat.type) ? between(k, STRUCK, STRUCK + .12) : 0;
    if (!still && jolt > 0 && jolt < 1) ctx.translate(Math.sin(now / 18) * 8 * (1 - jolt), 0);
    ctx.drawImage(env.backdrop(boss.region), 0, 0);

    // Boss
    const dying = beat.type === "finisher" ? between(k, STRUCK, .72) : 0;
    const bossX = BOSS_X + (struck && !dying && !still ? 14 * Math.sin(Math.PI * between(k, STRUCK, .6)) : 0);
    const float = size.lift && !still && !dying ? Math.sin(now / 600) * 8 : 0, feet = GROUND - size.lift * 2 + float;
    layer(dying ? 1 - between(k, .72, .85) : 1);
    ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(BOSS_X, GROUND, w * .36, 10, 0, 0, 7); ctx.fill();
    const form = env.bossForm(boss), anims = Bosses.animationsOf(boss.look.species);
    let anim = "idle", at = now / 1000;
    if (dying) { anim = "death"; at = dying * Sprites.duration(anims.death); }
    else if (struck && k < .68) { anim = "hurt"; at = between(k, STRUCK, .68) * Sprites.duration(anims.hurt); }
    else if (beat.type === "counter" && k > 0 && k < .62) { anim = "attack"; at = between(k, 0, .62) * Sprites.duration(anims.attack); }
    if (form) Sprites.draw(ctx, { ...form, scale }, anim, at, bossX, feet, { facing: "left", still });
    else env.bossFallback(boss, bossX, feet - h / 2, h);
    const shield = shieldAt(s);
    if (shield > 0) { layer(shield); env.shield(bossX, feet - h / 2, w / 2 + 20, h / 2 + 24); }
    layer(1);

    // Party: whoever acted is in front
    const lead = beat.agent || s.beats.find(b => b.agent)?.agent || s.party[0];
    const alone = beat.type === "shield" || beat.type === "standoff";   // nobody is fighting it
    const line = alone ? [] : [lead, ...s.party.filter(id => id !== lead)].filter(Boolean).slice(0, 4);
    const reach = Math.max(HERO_X, BOSS_X - w / 2 - 50);
    const arrived = beat.type !== "claim" || s.phase !== "intro";
    for (let i = line.length - 1; i >= 0; i--) {
      const hero = env.hero(line[i]);
      const pose = i ? { x: HERO_X - 105 * i, anim: "idle", t: null, form: "full_power", facing: "right", glow: 0 } : heroPose(beat.type, k, still, reach);
      if (!i && !arrived) continue;
      const full = pose.form === "full_power", f = hero.forms?.[pose.form], groundY = GROUND + 6 * i;
      ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(pose.x, groundY, full ? 38 : 28, 8, 0, 0, 7); ctx.fill();
      Progress.drawAura(ctx, hero.level, hero.accent, pose.x, groundY, full ? HERO_SIZE : HERO_SIZE * .7, now, true);
      if (f) {
        const a = f.animations[pose.anim], seconds = pose.t === null ? now / 1000 + i * .4 : pose.t * Sprites.duration(a);
        Sprites.draw(ctx, { ...f, scale: f.scale * HERO_SIZE }, pose.anim, seconds, pose.x, groundY, { facing: pose.facing, still, tints: [
          { color: "#ffffff", alpha: pose.glow * fade }, { color: "#7dffa8", alpha: beat.type === "recover" && !i && !still ? .5 * Math.sin(Math.PI * between(k, .25, .9)) * fade : 0 }] });
      } else hero.fallback(pose.x, groundY, full, HERO_SIZE);
      Progress.drawAura(ctx, hero.level, hero.accent, pose.x, groundY, full ? HERO_SIZE : HERO_SIZE * .7, now, false);
      label(hero.name, pose.x, groundY + 28, hero.accent, "bold 14px system-ui");
    }

    // Blows and healing
    if (!still && beat.type === "counter") {
      const fly = between(k, .22, STRUCK);
      if (fly > 0 && fly < 1) orb(ctx, BOSS_X - w / 2 + (HERO_X - BOSS_X + w / 2) * fly, GROUND - 95 - 40 * Math.sin(Math.PI * fly), "#d06bff");
    }
    if (!still && jolt > 0 && jolt < 1) sparks(ctx, beat.type === "counter" ? HERO_X : BOSS_X - w * .3, GROUND - 100, jolt, beat.type === "counter" ? "#ff5577" : "#ffe9a0");
    if (beat.type === "recover") for (let i = 0; i < 6; i++) {
      const rise = still ? .5 : (k * 1.6 + i / 6) % 1;
      layer(between(k, .2, .35) * (1 - rise)); label("+", HERO_X - 55 + i * 22, GROUND - 30 - rise * 130, "#7dffa8", "900 26px system-ui");
    }
    const shout = { attack: ["HIT!", "#ffd9a0", BOSS_X], counter: ["OUCH!", "#ff8095", HERO_X], finisher: ["DEFEATED", "#ffffff", BOSS_X] }[beat.type];
    if (shout && k >= STRUCK && (beat.type === "finisher" || k < .8)) {
      layer(1); label(shout[0], shout[2], (beat.type === "counter" ? GROUND - 200 : Math.max(190, bossTop - 12)) - (still ? 0 : 18 * between(k, STRUCK, .8)), shout[1], `900 ${beat.type === "finisher" ? 46 : 30}px system-ui`);
    }
    ctx.restore();
    if (!still && beat.type === "finisher") { layer(.7 * (k >= STRUCK ? 1 - between(k, STRUCK, .55) : 0)); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); }
    layer(1);

    // Boss plate
    const { colors } = env, write = (text, x, y, color, font, align = "left") => label(text, x, y, color, font, align, false);   // on a panel: no outline needed
    const plateX = W - 500, hp = hpAt(s), tier = Bosses.tierOf(boss.difficulty);
    panel(ctx, colors, plateX, 34, 464, 82);
    write(`${"◆".repeat(tier)}  ${boss.boardName || "Quest"}`, plateX + 18, 58, colors.accent, "bold 13px system-ui");
    ctx.font = "bold 18px system-ui"; write(env.fit(boss.title || boss.name, 428), plateX + 18, 82, colors.text, "bold 18px system-ui");
    ctx.fillStyle = "#1b1030"; ctx.fillRect(plateX + 18, 93, 428, 11);
    ctx.fillStyle = "#ff5d5d"; ctx.fillRect(plateX + 18, 93, 428 * hp / 100, 11);

    // Words
    const [headline, detail] = caption(beat, lead ? env.hero(lead).name : "The party", boss);
    panel(ctx, colors, 36, H - 136, W - 72, 102);
    write(s.phase === "intro" ? "A battle begins!" : headline, 64, H - 94, colors.text, "bold 24px system-ui");
    if (s.phase !== "intro") write(detail, 64, H - 60, colors.muted, "16px system-ui");
    if (s.replay && beat.at && s.phase !== "intro") write(ago(Date.now() / 1000 - beat.at), W - 64, H - 60, colors.muted, "14px system-ui", "right");
    label(s.example ? "EXAMPLE" : env.demo ? "DEMO" : s.replay ? "REPLAY" : "LIVE", 40, 58, s.example || env.demo || s.replay ? "#ffcf4a" : "#5ee38c", "900 18px system-ui", "left");
    label("Click to skip · Esc to skip all", 40, 82, "#dfe2ff", "13px system-ui", "left");
    ctx.restore();
  }

  function panel(ctx, colors, x, y, w, h) {
    const fills = colors.panel.match(/#\w{6}/g), sheen = ctx.createLinearGradient(x, y, x + w, y + h);   // a plain color or a gradient
    fills.forEach((c, i) => sheen.addColorStop(i / Math.max(1, fills.length - 1), c));
    ctx.fillStyle = sheen; ctx.strokeStyle = colors.line; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill(); ctx.stroke();
  }
  function orb(ctx, x, y, color) {
    const g = ctx.createRadialGradient(x, y, 2, x, y, 34);
    g.addColorStop(0, "#fff"); g.addColorStop(.35, color); g.addColorStop(1, "transparent");
    ctx.fillStyle = g; ctx.fillRect(x - 34, y - 34, 68, 68);
  }
  function sparks(ctx, x, y, k, color) {
    ctx.fillStyle = color;
    for (let i = 0; i < 14; i++) {
      const a = i * 2.4, d = (30 + i % 4 * 22) * k + 10, r = 5 * (1 - k) + 1;
      ctx.beginPath(); ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r, 0, 7); ctx.fill();
    }
  }

  return { SECONDS, INTRO, OUTRO, MAX_WAITING, MAX_BEATS, newMemory, freshEvents, beatFor, newScene, newQueue, enqueue, watch, skip, clear,
           advance, progress, hpAt, shieldAt, caption, ago, heroPose, GROUND, draw };
})();

if (typeof module !== "undefined") module.exports = Battles;
