"use strict";
// The ask bar: type a problem, the council (commons/council.py) talks it through, and its room
// (council_room.js) opens here with the answer below. Only on this Mac: the server doesn't offer it anywhere else, so the bar stays hidden.
// Saved councils can be opened again, and a verdict can be copied as a task for one agent to carry out.

(() => {
  // The note is Markdown. Only its headings and paragraphs are used, always as plain text.
  function blocks(note) {
    return String(note || "").split("\n").filter(line => line.trim()).map(line => {
      const heading = /^(#{1,3}) +(.*)/.exec(line);
      return heading ? [`h${heading[1].length + 1}`, heading[2]] : ["p", line.replace(/\*\*(.+?)\*\*/g, "$1")];
    });
  }

  // The council only talks; this turns its verdict into a prompt for one agent that can act.
  // null when there's no verdict to act on.
  function taskFrom(note) {
    note = String(note || "");
    const between = (start, ends) => {
      const at = note.indexOf(start);
      if (at < 0) return "";
      const from = note.indexOf("\n", at) + 1, rest = note.slice(from);
      const stops = ends.map(e => rest.indexOf(e)).filter(i => i >= 0);
      return (stops.length ? rest.slice(0, Math.min(...stops)) : rest).trim();
    };
    const problem = between("## The problem", ["\n## Missing\n", "\n## Verdict", "\nOnly ", "\nNobody answered"]);
    const verdict = between("## Verdict", ["\n## After reading each other\n", "\n## First answers\n"]);
    if (!problem || !verdict || verdict.startsWith("Nobody could write it up")) return null;
    return [
      "My AI council (Claude, ChatGPT and Avion) talked this problem through and agreed on the plan below. Please carry it out.",
      "", "## The problem", "", problem, "", "## The council's plan", "", verdict, "",
      "Before you start, check the plan against the real files and tell me if any of it is wrong. " +
      "Ask me before anything irreversible (deleting, pushing, publishing or spending money).",
    ].join("\n");
  }
  if (typeof module !== "undefined") module.exports = { blocks, taskFrom };
  if (typeof document === "undefined" || new URLSearchParams(location.search).get("demo")) return;

  const form = document.getElementById("ask"), box = document.getElementById("problem"), send = form.querySelector(".send");
  const answerButton = document.getElementById("answer"), dialog = document.getElementById("council");
  let state = { running: false, lines: [], note: null }, shown = "", timer = 0;
  // What the dialog shows: null = the current council, "list" = saved ones, or one saved council.
  let view = null, saved = [], copied = 0;
  const offer = yes => { if (form.hidden === yes) { form.hidden = !yes; dispatchEvent(new Event("resize")); } };   // the map makes room
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const button = text => Object.assign(node("button", text), { type: "button" });

  // The dialog: the room on top, and under it what they've decided (or who has answered so far).
  const canvas = Object.assign(document.createElement("canvas"), { width: CouncilRoom.W * 2, height: CouncilRoom.H * 2, className: "room" });
  const heading = Object.assign(node("h2", "The council"), { id: "council-title" }), body = document.createElement("div");
  const pastButton = button("Past councils"), currentButton = button("Back to this council"), copyButton = button("Copy as a task");
  const close = node("button", "Close"), buttons = Object.assign(document.createElement("form"), { method: "dialog" });
  const hint = Object.assign(node("p", ""), { className: "hint" });
  buttons.append(hint, pastButton, currentButton, copyButton, close);
  dialog.append(heading, canvas, body, buttons);
  canvas.setAttribute("role", "img");
  const g = canvas.getContext("2d");
  let openedAt = 0, frameId = 0;

  const looks = name => {
    const agent = { id: CouncilRoom.profileOf(name), profile: CouncilRoom.profileOf(name) }, character = who(agent);
    return { forms: formsOf(agent), accent: character.accent || "#9aa6ff" };
  };
  function paint(now) {
    cancelAnimationFrame(frameId);
    if (!dialog.open) return;
    g.setTransform(2, 0, 0, 2, 0, 0); g.imageSmoothingEnabled = false;
    if (!view && state.seats?.length) CouncilRoom.draw(g, state, (now - openedAt) / 1000, looks, calm());
    frameId = requestAnimationFrame(paint);
  }

  const current = () => state.running || state.note || state.lines.length;
  const noteShown = () => view === "list" ? null : view ? view.note : state.note;

  function render() {
    send.disabled = state.running;
    answerButton.hidden = false;
    answerButton.textContent = state.running ? "In session…" : state.note ? "Answer" : "Past councils";
    const next = JSON.stringify([state, view, saved, copied]);
    if (!dialog.open || next === shown) return;
    shown = next;
    close.textContent = state.running ? "Close (they keep going)" : "Close";
    canvas.hidden = !!view || !state.seats?.length;
    pastButton.hidden = view === "list";
    currentButton.hidden = !view || !current();
    const task = taskFrom(noteShown());
    copyButton.hidden = !task;
    copyButton.textContent = copied ? "Copied" : "Copy as a task";
    hint.textContent = copied ? "Paste it into Claude Code, Codex or Avion's chat, in the project's folder." : "";
    if (view === "list") {
      heading.textContent = "Past councils";
      body.replaceChildren(...(saved.length ? saved.map(c => {
        const item = button(""), when = node("strong", c.when), what = node("span", c.problem || "(no problem written)");
        item.className = "past"; item.append(when, what);
        item.addEventListener("click", () => openSaved(c));
        return item;
      }) : [node("p", "None yet. Each council you hold is saved here.")]));
      return;
    }
    if (view) {
      heading.textContent = `Council, ${view.when}`;
      body.replaceChildren(...blocks(view.note).slice(1).map(([tag, text]) => node(tag, text)));   // its own title is the heading
      return;
    }
    heading.textContent = "The council";
    canvas.setAttribute("aria-label", `${CouncilRoom.title(state.round, state.running)}. ${(state.seats || []).map(m => `${m.name}: ${m.state}`).join(", ")}`);
    const lines = state.note ? blocks(state.note) : [["p", "This takes a few minutes at most."], ...state.lines.map(line => ["p", line.trim()])];
    body.replaceChildren(...lines.map(([tag, text]) => node(tag, text)));
  }

  async function check(options) {
    clearTimeout(timer);
    try {
      const res = await fetch("/council", { signal: AbortSignal.timeout(5000), ...options });
      if (res.status === 404) { offer(false); return false; }
      if (!res.ok && res.status !== 409) throw new Error(res.status);
      if (res.ok) state = await res.json();
      offer(true);
      render();
      if (state.running) timer = setTimeout(check, 1500);
      return res.ok;
    } catch {
      if (state.running) timer = setTimeout(check, 5000);
      return false;
    }
  }

  async function getJSON(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(res.status);
    return res.json();
  }
  async function showList() {
    view = "list"; copied = 0; render();
    try { saved = await getJSON("/councils"); } catch { saved = []; }
    render(); dialog.scrollTop = 0;
  }
  async function openSaved(c) {
    try { view = { ...c, note: (await getJSON(`/councils/${encodeURIComponent(c.id)}`)).note }; } catch { return; }
    copied = 0; render(); dialog.scrollTop = 0;
  }

  const open = (startView = null) => {
    shown = ""; view = startView; copied = 0;
    if (!dialog.open) { dialog.showModal(); openedAt = performance.now(); }
    render(); dialog.scrollTop = 0; paint(performance.now());
    if (view === "list") showList();
  };
  form.addEventListener("submit", async ev => {
    ev.preventDefault();
    const problem = box.value.trim();
    if (!problem || state.running) return;
    const started = await check({ method: "POST", headers: { "Content-Type": "application/json", "X-Council": "ask" }, body: JSON.stringify({ problem }) });
    if (started) { box.value = ""; box.rows = 1; open(); } else box.setCustomValidity("Couldn't start the council. Is the game server running?"), box.reportValidity();
  });
  box.addEventListener("input", () => { box.setCustomValidity(""); box.rows = Math.min(6, box.value.split("\n").length); });
  box.addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); form.requestSubmit(); } });
  answerButton.addEventListener("click", () => open(current() ? null : "list"));
  pastButton.addEventListener("click", showList);
  currentButton.addEventListener("click", () => { view = null; copied = 0; render(); paint(performance.now()); });
  copyButton.addEventListener("click", async () => {
    const task = taskFrom(noteShown());
    if (!task) return;
    try { await navigator.clipboard.writeText(task); } catch {   // no clipboard: show it to copy by hand
      const area = Object.assign(document.createElement("textarea"), { value: task, rows: 12, readOnly: true, className: "task" });
      body.querySelector("textarea.task")?.remove();
      body.prepend(area); area.scrollIntoView({ block: "nearest" }); area.focus(); area.select();
      hint.textContent = "Copy the text in the box at the top, then paste it into Claude Code, Codex or Avion's chat.";
      return;
    }
    copied = Date.now(); render();
    setTimeout(() => { if (Date.now() - copied >= 4000) { copied = 0; render(); } }, 4000);
  });
  check();
})();
