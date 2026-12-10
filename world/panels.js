"use strict";
// What the info panels and the connection indicator say. Everything here is read-only: the panels
// describe Avion's boards and never change them. Pure functions, tested in tests/panels.test.js.

const Panels = (() => {
  const EVENTS = {
    created: "Task created", assigned: "Assigned", claimed: "Claimed", worker_result: "Worker reported", completed: "Completed", blocked: "Blocked",
    unblocked: "Unblocked", crashed: "Worker crashed", gave_up: "Worker gave up", timed_out: "Worker timed out",
    block_loop_detected: "Kept getting blocked", commented: "Comment added", spawned: "Worker started", reclaimed: "Claimed again",
    attached: "File attached",
  };
  const plain = text => { const t = String(text || "unknown").replaceAll("_", " "); return t[0].toUpperCase() + t.slice(1); };   // unknown words still read well
  const eventText = kind => EVENTS[kind] || plain(kind);
  const statusText = status => ({ asleep: "Resting", in_battle: "Running" })[status] || plain(status);
  const when = (at, now) => at ? Battles.ago(Math.max(0, now - at)) : "never";

  // How long to wait before asking for the state again. Every second while things work; while the
  // game server is stopped or Avion's boards can't be read, twice as long after each miss.
  const POLL_MS = 1000, SLOWEST_POLL_MS = 10000;
  const pollDelay = misses => Math.min(SLOWEST_POLL_MS, POLL_MS * 2 ** misses);

  // The connection indicator: { text, tone: good | demo | warn | bad, detail }.
  // feed: "demo", "connecting", "down" (our own game server) or "up".
  function connectionText(feed, connection, boards, now) {
    if (feed === "demo") return { text: "demo", tone: "demo", detail: "A scripted fight. Nothing here is real." };
    if (feed === "connecting") return { text: "connecting", tone: "warn", detail: "" };
    if (feed === "down") return { text: "game server stopped", tone: "bad", detail: "Start it again with Play Agent Commons." };
    if (connection && !connection.ok) return { text: "Avion unreachable", tone: "bad", detail: "Avion's boards can't be read right now. Showing what was last seen. Still trying, less often the longer this lasts." };
    const last = connection?.last_activity ? ` Last activity ${when(connection.last_activity, now)}.` : "";
    const lost = connection?.unreadable?.length || 0;
    if (lost) return { text: `live, ${lost} board${lost > 1 ? "s" : ""} unreadable`, tone: "warn", detail: `Can't read: ${connection.unreadable.join(", ")}.${last}` };
    return { text: "live", tone: "good", detail: `Watching ${boards} board${boards === 1 ? "" : "s"}.${last}` };
  }

  // How far a quest has got: the stage Hermes says it's at, never a guessed percentage.
  const STAGES = ["Waiting", "Working", "Review", "Done"];
  function stageOf(boss) {
    const status = boss.hermes_status || boss.state, started = boss.started ?? (boss.history || []).some(e => e.kind === "started");
    const blocked = status === "blocked";
    const step = status === "running" || status === "in_battle" || (blocked && started) ? 2 : status === "review" || status === "in_review" ? 3 : 1;
    const label = blocked ? (started ? "Blocked partway" : "Blocked before starting") : boss.stale ? "Working, but silent" : STAGES[step - 1];
    return { step, of: STAGES.length, stuck: blocked || Boolean(boss.stale), label };
  }

  // Panels are data first: { title, subtitle, facts: [[name, value]], log: [[what, when]] }.
  // meter: { value, max, label } for a progress bar.
  function bossPanel(boss, nameOf, now) {
    const heroes = Object.keys(boss.party || {}).map(nameOf);
    if (boss.kind === "project") return {
      title: boss.title, subtitle: "Project: one of Avion's boards",
      meter: { value: boss.estimate, max: 100, label: `About ${boss.estimate}% done (an estimate from where each task is)` },
      facts: [
        ["Tasks", `${boss.done} done, ${boss.open} open`],
        ["Status", statusText(boss.hermes_status || boss.state) + (boss.stale ? ", but no heartbeat" : "")],
        ["Heroes", heroes.join(", ") || "Nobody yet"],
        ["Difficulty", plain(boss.difficulty)],
      ],
      logTitle: "Open tasks",
      log: (boss.tasks || []).map(t => [t.title, `${stageOf(t).label}, counts as ${t.estimate}%`]),
    };
    if (boss.kind === "goal") return {
      title: boss.title, subtitle: "Goal",
      meter: { value: boss.count || 0, max: boss.target, label: boss.count === null ? "Couldn't read the records" : `${boss.count} of ${boss.target} ${boss.period === "day" ? "today" : "so far"}` },
      facts: [
        ["Resets", boss.period === "day" ? "At midnight" : plain(boss.period)],
        ["Counted from", `${boss.source}${boss.as_of ? `, last updated ${boss.as_of}` : ""}`],
      ],
      log: [],
    };
    return {
      title: boss.title || boss.name, subtitle: boss.boardName || "",
      stage: stageOf(boss),
      facts: [
        ["Status", statusText(boss.hermes_status || boss.state) + (boss.stale ? ", but no heartbeat" : "")],
        ["Assigned to", heroes.join(", ") || "Nobody"],
        ["Difficulty", plain(boss.difficulty)],
        ...("heartbeat_at" in boss ? [["Last heartbeat", when(boss.heartbeat_at, now)]] : []),
        ...(boss.created_at ? [["Created", when(boss.created_at, now)]] : []),
      ],
      log: (boss.log || []).map(e => [eventText(e.kind), when(e.at, now)]),
    };
  }

  function heroPanel(hero, { name, title, level, tasks }, now) {
    const current = tasks.find(b => b.task_id === hero.task_id), others = tasks.length - (current ? 1 : 0);
    return {
      title: name, subtitle: title || "",
      facts: [
        ["Status", statusText(hero.status)],
        ...(level ? [["Level", `${level.level} (${level.into} of ${level.needed} XP)`]] : []),
        ["Working on", current ? current.title || current.name : "Nothing"],
        ...(others ? [[current ? "Other open tasks" : "Open tasks", String(others)]] : []),
        ...(hero.sessions || []).map(s => [s.status === "working" ? "Chat, working" : "Chat, idle", `${s.name} (${modelName(s.model)}, ${when(s.at, now)})`]),
      ],
      log: (hero.activity || []).map(e => [eventText(e.kind), when(e.at, now), e.title]),
    };
  }

  const modelName = id => { const m = /^claude-([a-z]+)-([\d-]+)/.exec(id || ""); return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].split("-").filter(p => p.length < 3).join(".")}` : id || "unknown model"; };
  const tokens = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  const SESSION = { working: "Working", blocked: "Waiting for you", idle: "Idle" };

  // Claude or Codex: its open sessions, which models wrote how much today, and plan limits if logged.
  function outsidePanel(hero, { name, title }, now) {
    const today = Object.entries(hero.today || {}).sort((a, b) => b[1] - a[1]);
    const limits = (hero.limits?.windows || []).map(w => [w.minutes >= 1440 ? `${Math.round(w.minutes / 1440)}-day limit` : `${Math.round(w.minutes / 60)}-hour limit`,
      w.resets_at && w.resets_at < now ? `Reset since last seen (was ${Math.round(w.used)}% used)` : `${Math.round(w.used)}% used, seen ${when(hero.limits.at, now)}`]);
    const sessions = hero.sessions || [];
    return {
      title: name, subtitle: title || "",
      facts: [
        ["Status", hero.status === "working" ? `Working in ${hero.working} of ${sessions.length} open` : hero.status === "blocked" ? "Waiting for you" : hero.status === "idle" ? "Open, not working" : "Not open"],
        ["Written today", today.length ? today.map(([m, n]) => `${modelName(m)}: ${tokens(n)}`).join(", ") : "Nothing yet"],
        ...limits,
      ],
      logTitle: "Open sessions",
      log: sessions.map(s => [s.name, SESSION[s.status] || plain(s.status),
        [s.project !== s.name && s.project, modelName(s.model), s.context && `${tokens(s.context)} context`].filter(Boolean).join(" · ")]),
    };
  }
  // What a working agent's speech tag says.
  function workingOn(hero) {
    const [first, ...rest] = (hero.sessions || []).filter(s => s.status === (hero.status === "blocked" ? "blocked" : "working"));
    if (!first) return "";
    const name = first.name.length > 26 ? `${first.name.slice(0, 25).trimEnd()}…` : first.name;
    return rest.length ? `${name} +${rest.length}` : name;
  }

  // The quest list: boards in order, each with its open tasks.
  function questList(bosses, boards, filter) {
    // A project boss lists its own tasks; each points back to its project.
    const tasksOf = x => x.kind === "project" ? (x.tasks || []).map(t => ({ ...t, project: x.task_id })) : [x];
    const groups = boards.filter(b => !filter || b.slug === filter).map(b => ({ name: b.name, done: b.done, total: b.total, tasks: bosses.filter(x => x.board === b.slug).flatMap(tasksOf) }));
    const loose = filter ? [] : bosses.filter(x => !boards.some(b => b.slug === x.board));
    return loose.length ? [...groups, { name: "Other", tasks: loose }] : groups;
  }

  return { POLL_MS, SLOWEST_POLL_MS, pollDelay, eventText, statusText, stageOf, when, connectionText, bossPanel, heroPanel, outsidePanel, workingOn, modelName, questList };
})();

if (typeof module !== "undefined") { module.exports = Panels; globalThis.Battles ??= require("./battles.js"); }
