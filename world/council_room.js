"use strict";
// The council room: everyone on the council wakes into full power and takes a seat at the table.
// What they do is what's really happening (commons/council.py reports it): thinking until their
// answer is in, then the start of what they actually said. Nothing is acted out.

const CouncilRoom = (() => {
  const W = 960, H = 430, FLOOR = 340;
  const PROFILES = { Claude: "claude-code", ChatGPT: "codex", Avion: "avion" };   // the rest are Hermes profiles by name
  const ROUNDS = ["Waking up", "Round 1: everyone thinks alone", "Round 2: they read each other and push back", "Round 3: writing it up"];
  const WAKE_FIRST = .4, WAKE_GAP = .35;   // seconds

  const profileOf = name => PROFILES[name] || name.toLowerCase();
  const title = (round, running) => running ? ROUNDS[round] || ROUNDS[0] : "The council has spoken";

  // Seats along the back of the table, left to right, the ends a little nearer.
  function seats(n) {
    const gap = (W - 80) / Math.max(1, n);
    return Array.from({ length: n }, (_, i) => {
      const x = 40 + gap * (i + .5), side = Math.abs(x - W / 2) / (W / 2);
      return { x, y: FLOOR + Math.round(side * side * 26), width: gap - 14, facing: x < W / 2 ? "right" : "left" };
    });
  }

  // The first words of an answer, in at most `lines` lines that fit. `measure` gives a text's width.
  function wrap(text, width, lines, measure) {
    const out = [""];
    for (const word of String(text).replace(/[*#`_>]/g, "").split(/\s+/).filter(Boolean)) {
      const next = out.at(-1) ? `${out.at(-1)} ${word}` : word;
      if (measure(next) <= width || !out.at(-1)) { out[out.length - 1] = next; continue; }
      if (out.length === lines) { out[lines - 1] = out[lines - 1].replace(/.{2}$/, "").trimEnd() + "…"; break; }
      out.push(word);
    }
    return out;
  }

  // ---------- drawing (browser only) ----------
  function room(g, t, still) {
    const wall = g.createLinearGradient(0, 0, 0, H);
    wall.addColorStop(0, "#16122c"); wall.addColorStop(1, "#2c2248");
    g.fillStyle = wall; g.fillRect(0, 0, W, H);
    for (const x of [90, 330, 570, 810]) {   // tall windows
      g.fillStyle = "#3b4a86"; g.beginPath(); g.roundRect(x, 24, 60, 150, [30, 30, 4, 4]); g.fill();
      g.fillStyle = "#cfd8ff33"; g.fillRect(x + 28, 28, 4, 146); g.fillRect(x, 96, 60, 4);
    }
    for (const x of [30, 930]) {   // torches
      const flick = still ? 1 : 1 + Math.sin(t * 9 + x) * .12;
      const glow = g.createRadialGradient(x, 150, 4, x, 150, 90 * flick);
      glow.addColorStop(0, "#ffb54a88"); glow.addColorStop(1, "#ffb54a00");
      g.fillStyle = glow; g.fillRect(x - 100, 50, 200, 200);
      g.fillStyle = "#5a3d2b"; g.fillRect(x - 3, 155, 6, 36);
      g.fillStyle = "#ffcf4a"; g.beginPath(); g.ellipse(x, 148, 6, 11 * flick, 0, 0, 7); g.fill();
    }
    g.fillStyle = "#1c1730"; g.fillRect(0, FLOOR + 40, W, H);
  }

  function table(g) {
    g.fillStyle = "#6b4630"; g.beginPath(); g.ellipse(W / 2, FLOOR + 6, W / 2 - 50, 30, 0, 0, 7); g.fill();
    g.fillStyle = "#4a2f21"; g.beginPath(); g.ellipse(W / 2, FLOOR + 14, W / 2 - 50, 30, 0, 0, Math.PI); g.fill();
    g.fillStyle = "#ffd98a"; for (const x of [W / 2 - 170, W / 2, W / 2 + 170]) { g.fillRect(x - 2, FLOOR - 12, 4, 14); g.beginPath(); g.ellipse(x, FLOOR - 16, 3, 6, 0, 0, 7); g.fill(); }
  }

  function bubble(g, seat, lines, top, accent) {
    g.font = "13px system-ui";
    const width = Math.min(seat.width, Math.max(...lines.map(l => g.measureText(l).width)) + 20), height = lines.length * 17 + 14;
    const x = Math.max(6, Math.min(W - width - 6, seat.x - width / 2)), y = Math.max(34, top - height);
    g.fillStyle = "#fdfbff"; g.strokeStyle = accent; g.lineWidth = 2;
    g.beginPath(); g.roundRect(x, y, width, height, 10); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(seat.x - 7, y + height); g.lineTo(seat.x, y + height + 9); g.lineTo(seat.x + 7, y + height); g.fill();
    g.fillStyle = "#221c3a"; g.textAlign = "left"; g.textBaseline = "top";
    lines.forEach((l, i) => g.fillText(l, x + 10, y + 8 + i * 17));
  }

  // state: the server's { round, running, seats: [{ name, state, text }] }. `t` is seconds since the
  // room opened. looks(name) gives { forms, accent } (forms may be missing while sprites load).
  function draw(g, state, t, looks, still) {
    room(g, t, still);
    const places = seats(state.seats.length), drawn = state.seats.map((member, i) => {
      const seat = places[i], { forms, accent } = looks(member.name), absent = member.state === "missing";
      const woken = still ? 1 : Math.max(0, Math.min(1, (t - WAKE_FIRST - i * WAKE_GAP) / Sprites.MORPH_SECONDS));
      const morph = !absent && woken > 0 && woken < 1 ? Sprites.morphAt(woken, "full_power") : null;
      const formName = absent ? "kid" : morph ? morph.form : woken >= 1 ? "full_power" : "kid";
      const bob = still || member.state !== "writing" ? 0 : Math.sin(t * 6) * 3;
      if (member.state === "writing" || morph) {
        const glow = g.createRadialGradient(seat.x, seat.y - 60, 6, seat.x, seat.y - 60, 90);
        glow.addColorStop(0, accent + "99"); glow.addColorStop(1, accent + "00");
        g.fillStyle = glow; g.fillRect(seat.x - 90, seat.y - 150, 180, 180);
      }
      if (forms) {
        g.save(); g.translate(seat.x, seat.y + bob); g.scale(1.25, 1.25);
        Sprites.draw(g, forms[formName], absent ? "sleep" : "idle", still ? 0 : t + i * .3, 0, 0,
                     { facing: seat.facing, stretch: morph?.stretch || 1, still, tints: morph ? [{ color: "#ffffff", alpha: morph.glow }] : [] });
        g.restore();
      } else {   // no sprite art: a hooded figure in their colour
        const big = formName === "full_power" ? 1 : .7;
        g.fillStyle = accent; g.beginPath(); g.moveTo(seat.x - 30 * big, seat.y); g.lineTo(seat.x, seat.y - 105 * big + bob); g.lineTo(seat.x + 30 * big, seat.y); g.fill();
        g.fillStyle = "#f2d3b3"; g.beginPath(); g.arc(seat.x, seat.y - 80 * big + bob, 17 * big, 0, 7); g.fill();
      }
      return { member, seat, accent, awake: absent || woken >= 1 };
    });
    table(g);
    for (const { member, seat, accent, awake } of drawn) {
      g.textAlign = "center"; g.textBaseline = "top"; g.font = "bold 15px system-ui"; g.fillStyle = accent;
      g.fillText(member.name, seat.x, FLOOR + 52);
      if (!awake) continue;
      const dots = ".".repeat(still ? 3 : 1 + Math.floor(t * 2.5) % 3);
      const status = member.state === "thinking" ? "thinking" + dots : member.state === "writing" ? "writing it up" + dots : member.state === "missing" ? "couldn't join" : "";
      g.font = "12px system-ui"; g.fillStyle = "#c9c2e8"; g.fillText(status, seat.x, FLOOR + 71);
      g.font = "13px system-ui";
      if (member.text) bubble(g, seat, wrap(member.text, seat.width - 20, 6, s => g.measureText(s).width), seat.y - 165, accent);
    }
    g.textAlign = "center"; g.textBaseline = "top"; g.font = "bold 17px system-ui"; g.fillStyle = "#ffe9b0";
    g.fillText(title(state.round, state.running), W / 2, 9);
  }

  return { W, H, profileOf, title, seats, wrap, draw };
})();

if (typeof module !== "undefined") module.exports = CouncilRoom;
