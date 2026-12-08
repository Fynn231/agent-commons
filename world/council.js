"use strict";
// The ask bar: type a problem, the council (commons/council.py) talks it through, and its room
// (council_room.js) opens here with the answer below. Only on this Mac: the server doesn't offer it anywhere else, so the bar stays hidden.

(() => {
  // The note is Markdown. Only its headings and paragraphs are used, always as plain text.
  function blocks(note) {
    return String(note || "").split("\n").filter(line => line.trim()).map(line => {
      const heading = /^(#{1,3}) +(.*)/.exec(line);
      return heading ? [`h${heading[1].length + 1}`, heading[2]] : ["p", line.replace(/\*\*(.+?)\*\*/g, "$1")];
    });
  }
  if (typeof module !== "undefined") module.exports = { blocks };
  if (typeof document === "undefined" || new URLSearchParams(location.search).get("demo")) return;

  const form = document.getElementById("ask"), box = document.getElementById("problem"), send = form.querySelector(".send");
  const answerButton = document.getElementById("answer"), dialog = document.getElementById("council");
  let state = { running: false, lines: [], note: null }, shown = "", timer = 0;
  const offer = yes => { if (form.hidden === yes) { form.hidden = !yes; dispatchEvent(new Event("resize")); } };   // the map makes room
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });

  // The dialog: the room on top, and under it what they've decided (or who has answered so far).
  const canvas = Object.assign(document.createElement("canvas"), { width: CouncilRoom.W * 2, height: CouncilRoom.H * 2, className: "room" });
  const heading = Object.assign(node("h2", "The council"), { id: "council-title" }), body = document.createElement("div");
  const close = node("button", "Close"), buttons = Object.assign(document.createElement("form"), { method: "dialog" });
  buttons.append(close);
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
    if (state.seats?.length) CouncilRoom.draw(g, state, (now - openedAt) / 1000, looks, calm());
    frameId = requestAnimationFrame(paint);
  }

  function render() {
    send.disabled = state.running;
    answerButton.hidden = !state.running && !state.note && !state.lines.length;
    answerButton.textContent = state.running ? "In session…" : "Answer";
    const next = JSON.stringify(state);
    if (!dialog.open || next === shown) return;
    shown = next;
    close.textContent = state.running ? "Close (they keep going)" : "Close";
    canvas.hidden = !state.seats?.length;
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

  const open = () => {
    shown = "";
    if (!dialog.open) { dialog.showModal(); openedAt = performance.now(); }
    render(); dialog.scrollTop = 0; paint(performance.now());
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
  answerButton.addEventListener("click", open);
  check();
})();
