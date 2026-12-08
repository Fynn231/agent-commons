"use strict";
// Sound effects for battles and level-up news, off until the sound button is pressed. Which sound is
// due when is a pure function (tests/sounds.test.js); playing is Web Audio, at the bottom.
// The files are Kenney's RPG Audio, CC0 (world/assets/CREDITS.md).

const Sounds = (() => {
  const PACK = "assets/kenney-rpg-audio/";
  // beat type -> [file, how far into the beat it sounds]. .42 is when a blow lands.
  const CUES = { claim: ["drawKnife1", .55], attack: ["knifeSlice", .42], counter: ["chop", .42], shield: ["metalLatch", .2],
                 recover: ["metalClick", .25], finisher: ["knifeSlice2", .42], standoff: ["creak1", 0] };
  const NEWS = "handleCoins", SWITCHED_ON = "metalClick";
  const FILES = [...new Set([...Object.values(CUES).map(([file]) => file), NEWS, SWITCHED_ON])];
  const pathOf = name => `${PACK}${name}.ogg`;

  // The sound a cutscene is due to make now, or null. Each beat sounds once.
  function due(scene, progress) {
    if (scene.phase !== "beat" || scene.heard === scene.index) return null;
    const [file, at] = CUES[scene.beats[scene.index].type];
    if (progress < at) return null;
    scene.heard = scene.index;
    return file;
  }

  // ---------- playing (browser only) ----------
  // Browsers only allow sound after a click or key press, so call start() from one.
  function player(volume = .5) {
    let context = null, loading = null;
    const buffers = new Map();
    const load = async name => {
      const res = await fetch(pathOf(name));
      if (!res.ok) throw new Error(`${pathOf(name)}: ${res.status}`);
      buffers.set(name, await context.decodeAudioData(await res.arrayBuffer()));
    };
    function play(name) {
      if (context?.state !== "running" || !buffers.has(name)) return;
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffers.get(name); gain.gain.value = volume;
      source.connect(gain).connect(context.destination); source.start();
    }
    function start() {
      context ??= new AudioContext();
      loading ??= Promise.all(FILES.map(load)).catch(err => console.warn("some sounds are unavailable:", err.message));
      return Promise.all([context.resume(), loading]);
    }
    return { start, play };
  }

  return { CUES, NEWS, SWITCHED_ON, FILES, pathOf, due, player };
})();

if (typeof module !== "undefined") module.exports = Sounds;
