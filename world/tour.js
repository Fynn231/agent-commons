"use strict";
// The first-run walkthrough: what each step says and points at, and where its card goes.
// Pure functions, tested in tests/tour.test.js; index.html finds the targets and draws the spotlight.

const Tour = (() => {
  // target: a room in WorldMap, or "boss", "blocked", "legend", "guild", "bar"; none = the middle.
  const STEPS = [
    { title: "Welcome to the guild", text: ["This is a window into Avion's world: his AI agents are the heroes, and their tasks are the bosses.",
      "The game only watches. Nothing you click here changes Avion's tasks."] },
    { target: "hall", title: "The Guild Hall", text: ["Avion, with the crown, runs the guild. He stays here until he takes on a task himself, then he joins the fight as team lead.",
      "The quest board has a note for each open task, up to eight. Claude and Codex live here too, and power up while they work on this Mac."] },
    { target: "dorms", title: "Heroes rest here", text: ["An agent with nothing to do is a sleeping kid.", "When it gets to work, it powers up into its full-size form and walks to the fight."] },
    { target: "boss", title: "Every boss is a project", text: ["Each of Avion's boards is a project with its own region and kind of monster. Goals, like applications sent today, are bosses too.",
      "A project's HP is an estimate: it falls as its tasks move from waiting to working, review and done. Click a boss to see its tasks."] },
    { target: "blocked", title: "Shields and sizes", text: ["A shield means the task is blocked. A gray, frozen boss has stopped getting signs of life from its worker.",
      "Bosses grow, and earn more ◆ marks, the more often their task gets blocked or crashes."] },
    { target: "legend", title: "Party roles", text: ["The ring under a hero shows its role: attack leads the task, defense reviews it, scouting looks things up, and support helps out.",
      "Avion's boards name one agent per task, so you'll mostly see attack."] },
    { target: "arena", title: "Battles", text: ["A task being worked on moves to the arena. When something happens to it, you'll see a short battle scene.",
      "Click to skip one, or turn them off with the Cutscenes button."], example: true },
    { target: "guild", title: "XP and levels", text: ["Heroes earn XP only for tasks Hermes logged as completed, once per task.", "Levels unlock auras and new gear. The Guild button shows everyone's progress and trophies."] },
    { target: "bar", title: "Look closer", text: ["Click any hero or boss to see what's really going on. Quests lists every open task, and the menu beside it shows one board at a time.",
      "The ♪ button turns sound on, and the sun or moon button changes the theme. Want this tour again? Press Help."] },
  ];

  // Where the card goes: beside the target on whichever side has room (below, above, right, left),
  // else over its bottom edge. Always fully on screen. Boxes are { x, y, w, h } in window pixels.
  function placeCard(target, card, view, gap = 14) {
    const clamp = (v, size, max) => Math.max(gap, Math.min(v, max - size - gap));
    const at = (x, y) => ({ x: clamp(x, card.w, view.w), y: clamp(y, card.h, view.h) });
    if (!target) return at((view.w - card.w) / 2, (view.h - card.h) / 2);
    const cx = target.x + (target.w - card.w) / 2, cy = target.y + (target.h - card.h) / 2, right = target.x + target.w, bottom = target.y + target.h;
    if (bottom + gap * 2 + card.h <= view.h) return at(cx, bottom + gap);
    if (target.y - gap * 2 - card.h >= 0) return at(cx, target.y - gap - card.h);
    if (right + gap * 2 + card.w <= view.w) return at(right + gap, cy);
    if (target.x - gap * 2 - card.w >= 0) return at(target.x - gap - card.w, cy);
    return at(cx, bottom - card.h);
  }

  // A made-up fight that shows every kind of scene. The stage labels it EXAMPLE.
  const exampleBoss = { task_id: "example", title: "Tidy the potion shelf", name: "Tidy the potion shelf", boardName: "Example quest", difficulty: "medium", state: "in_battle",
                        hp: 100, region: "vale", look: { species: "robot", variant: "" } };
  const exampleBeats = [["claim", "claimed"], ["attack", "worker_result"], ["counter", "blocked"], ["recover", "unblocked"], ["finisher", "completed"]]
    .map(([type, content]) => ({ type, content, agent: "vanguard" }));

  return { STEPS, placeCard, exampleBoss, exampleBeats };
})();

if (typeof module !== "undefined") module.exports = Tour;
