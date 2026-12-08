"use strict";
// Levels on the page: auras, and the news worth announcing when the XP ledger changes. All XP
// maths is done by commons/progress.py; outfits are in each sprite's manifest ("outfits").

const Progress = (() => {
  // Everyone's auras, by level. They orbit the hero in the hero's own color.
  const AURAS = [
    { level: 2, name: "Spark aura", motes: 3 },
    { level: 4, name: "Radiant aura", motes: 6, ring: true },
    { level: 6, name: "Celestial aura", motes: 10, ring: true, halo: true },
  ];
  const auraFor = level => AURAS.filter(a => a.level <= level).pop() || null;

  // Everything a hero can unlock, in order. `outfits` come from the sprite manifest.
  const rewards = outfits => [...AURAS, ...(outfits || [])].map(({ level, name }) => ({ level, name })).sort((a, b) => a.level - b.level);
  const nextReward = (level, outfits) => rewards(outfits).find(r => r.level > level) || null;

  // What changed between two ledger summaries, as lines to announce. Nothing on the first one.
  function news(before, after, nameOf, outfitsOf) {
    if (!before || !after) return [];
    const lines = [], seen = new Set(before.recent.map(v => v.id));
    for (const v of after.recent.filter(v => !seen.has(v.id)).reverse())
      if (after.guild.xp > before.guild.xp) lines.push({ kind: "xp", text: `${v.agent_id ? nameOf(v.agent_id) : "The guild"} +${v.xp} XP`, detail: v.title });
    for (const [id, hero] of Object.entries(after.heroes)) {
      const was = before.heroes[id]?.level ?? 1;
      if (hero.level <= was) continue;
      const won = rewards(outfitsOf(id)).filter(r => r.level > was && r.level <= hero.level).map(r => r.name);
      lines.push({ kind: "level", agent: id, text: `${nameOf(id)} reached level ${hero.level}!`, detail: won.length ? `Unlocked: ${won.join(", ")}` : "" });
    }
    if (after.guild.level > before.guild.level) lines.push({ kind: "level", text: `The guild reached level ${after.guild.level}!`, detail: "" });
    const had = new Set(before.achievements.filter(a => a.at !== null).map(a => a.id));
    for (const a of after.achievements) if (a.at !== null && !had.has(a.id)) lines.push({ kind: "trophy", text: `Trophy: ${a.name}`, detail: a.how });
    return lines;
  }

  // ---------- drawing (browser only) ----------
  // `back` draws what's behind the hero, otherwise what's in front. `size` 1 = a full-power hero on the map.
  function drawAura(ctx, level, color, x, ground, size, now, back) {
    const aura = auraFor(level);
    if (!aura) return;
    ctx.save();
    const alpha = ctx.globalAlpha;
    if (back && aura.ring) {
      ctx.strokeStyle = color; ctx.lineWidth = 2 * size; ctx.globalAlpha = alpha * .55;
      ctx.beginPath(); ctx.ellipse(x, ground, 33 * size, 8 * size, 0, 0, 7); ctx.stroke();
    }
    if (back && aura.halo) {
      ctx.strokeStyle = "#fff3b8"; ctx.lineWidth = 2.5 * size; ctx.globalAlpha = alpha * .8;
      ctx.beginPath(); ctx.arc(x, ground - 58 * size, 25 * size, 0, 7); ctx.stroke();
    }
    for (let i = 0; i < aura.motes; i++) {
      const a = now / 1100 + i / aura.motes * Math.PI * 2, behind = Math.sin(a) < 0;
      if (behind !== back) continue;
      const px = x + Math.cos(a) * 29 * size, py = ground - (14 + i * 37 % 58) * size + Math.sin(a) * 6 * size, r = (i % 2 ? 1.7 : 2.4) * size;
      ctx.globalAlpha = alpha * (behind ? .55 : .95);
      ctx.fillStyle = i % 3 ? color : "#ffffff";
      ctx.beginPath(); ctx.moveTo(px, py - r * 1.7); ctx.lineTo(px + r, py); ctx.lineTo(px, py + r * 1.7); ctx.lineTo(px - r, py); ctx.fill();
    }
    ctx.restore();
  }

  return { AURAS, auraFor, rewards, nextReward, news, drawAura };
})();

if (typeof module !== "undefined") module.exports = Progress;
