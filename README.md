# Agent Commons

A small fantasy world that shows your AI agents at work. Tasks on your Hermes kanban boards are
**bosses**, the agents working them are the **heroes**, and your main Hermes agent is the guild
master, **Avion**. Claude Code and Codex sessions show up too. You can also give all your agents one
problem and watch them argue it out around a table: see **The council** below.

## The council: all your agents on one problem

![The council room: four agents at a table, each with a speech bubble](docs/council-room.png)

*Shown with the built-in drawings and made-up sample answers.*

Type a problem in the bar under the map and press Return. The **council room** opens and your agents
wake into full power and take a seat at the table.

1. **Each thinks alone.** A speech bubble appears as each real answer arrives.
2. **They read each other and push back,** changing their minds where they're persuaded.
3. **One writes it up:** the plan, where they disagree, and next steps, shown under the room and saved
   in `councils/`.

**Past councils** (beside the bar) lists every saved council to read again. To get a plan done, press
**Copy as a task** and paste it into one agent (Claude Code, Codex or Hermes) in the project's
folder: that agent does the work, since the council itself only talks.

Who joins: every agent you have installed, out of Claude Code (`claude`), ChatGPT (`codex`), Hermes
(`hermes`) and each of its extra profiles. `Ask the Council.command` does the same in a Terminal.

- **It costs usage:** about two answers per agent plus one, from your own plans or accounts. Paid
  API keys in your environment (Anthropic, OpenAI) are not passed to Claude or Codex; Hermes uses
  whatever provider you set it up with. A run usually takes a few minutes.
- **Sign in first:** `claude auth login`, `codex login`, and Hermes's own setup.
- **Talk only:** Claude and Hermes get no tools. Codex can't be stripped of all of them, so it runs
  read-only with commands, apps and browser off. They can't open your files.
- Anyone who can't answer is listed as missing.

**Try the demo:** https://fynn231.github.io/agent-commons/ (a scripted fight; the real game runs on
your own Mac).

## What you need
- A Mac (the double-click launchers are macOS; the Python commands are untested elsewhere).
- Python 3.9 or newer. Nothing to install to watch.
- Any of: [Hermes](https://github.com/NousResearch/hermes-agent), Claude Code, Codex. Without Hermes
  there are no quests and the page says `Avion unreachable`; Claude and Codex still appear.

## Start
Double-click `Play Agent Commons.command`, or run:

    python3 -m commons.cli world --open

Then open http://localhost:8765. Try http://localhost:8765/?demo=1 to see a scripted fight.

## Using it
| To | Do this |
|---|---|
| See details | click a hero or a boss |
| See how far a project is | each Hermes board is one boss; its HP is an estimate from where its tasks stand (waiting 0%, working 35%, review 75%, done 100%) |
| Add goals as bosses | optional `goals.json`; see `commons/projects.py` (e.g. a daily count read from a file) |
| See how far each quest is | **Quests**: Waiting, Working, Review, Done (red when blocked) |
| See XP, levels and trophies | **Guild** |
| Replay a fight | click its boss, then **Watch its fight** |
| Ask all your agents something | type in the bar under the map and press Return (see **The council**) |
| Read an old council, or hand its plan to one agent | **Past councils**, then **Copy as a task** |

## What it reads, and what it writes
- Reads, read-only: Hermes boards, and chat titles, models and times from `~/.hermes`; session names,
  folder names, status, models and token counts from `~/.claude` and `~/.codex`. It never shows
  your conversation text.
- Writes: XP in `progress.db` and council notes in `councils/`, both in this folder.
- Serves only this Mac (127.0.0.1). The ask bar works only from this Mac, but any program running
  on it could call it.
- XP and boss damage come only from tasks Hermes recorded as completed.

## Watching from a phone (optional)
Share it on your own private network with Tailscale (`tailscale serve`), never `funnel`, and put your
Mac's Tailscale names in `phone-hosts.txt`, one per line. A phone can watch but not ask.

## Art
Heroes, monsters and skies come from Kenney's Pixel Platformer (CC0). For the optional, more
detailed pixel art, see `world/assets/CREDITS.md`.

## Tests
    python3 -m unittest discover -s tests

The tests of the prototype's MCP server need `pip install mcp`; browser-side tests need `node`.

## Also in here
`commons/dispatcher.py`, `server.py`, `store.py` and `scout.py` are an early prototype that runs its
own agents. It's off unless you run `commons.cli dispatch`; don't run it alongside Hermes.
