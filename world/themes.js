"use strict";
// The two looks of the world. Light: midnight, azure, violet, cyan and silver with gold. Dark: black
// and red with obsidian. Colors that carry meaning (battle roles, HP, shields) are the same in both.
//   ui      the page's CSS variables (--text, --panel, ...); battle captions use them too
//   world   the painted map: rock and its glints, room edges, scenery shading, the moon, torchlight

const Themes = (() => {
  const THEMES = {
    light: {
      ui: {
        page: "linear-gradient(160deg, #a9d3ff, #d9e2f2 50%, #c9b8f5)", text: "#141b45", muted: "#4a5380", heading: "#26308a", accent: "#5b35b8",
        line: "#e0ab2b", focus: "#7a4bd0", panel: "#eef2fa", button: "#dbe6f9", "button-text": "#1a2766", "button-line": "#7d95d6",
        primary: "#ffcf4a", "primary-text": "#141b45", dim: "rgba(13, 18, 54, .68)", good: "#0b6b4a", warn: "#8a4b00", bad: "#b3202f",
      },
      world: {
        rock: "#1b2760", glint: "rgba(150, 205, 255, .06)", edge: "#b9c8ea", doorway: "#121a47", carpet: "#4b36a8", trim: "#ffcf4a",
        backdrop: "rgba(120, 190, 255, .10)", dorms: "rgba(62, 52, 150, .42)", hall: "rgba(58, 100, 170, .34)", wall: "rgba(60, 110, 190, .22)",
        grade: [["soft-light", "rgba(150, 215, 255, .35)"]], night: null, moon: null, torch: "255, 190, 90",
        label: "#ffe08a", name: "#e6eeff", banner: ["#ffcf4a", "#4b36a8"],
      },
    },
    dark: {
      ui: {
        page: "#050405", text: "#f4ecec", muted: "#b7a3a6", heading: "#ff8f8a", accent: "#ff6b6b",
        line: "#c3222f", focus: "#ff8f8a", panel: "linear-gradient(150deg, #1d191f, #0d0b0e 45%, #151116)", button: "#1a1519", "button-text": "#f4dede", "button-line": "#7a2a33",
        primary: "#c3222f", "primary-text": "#ffffff", dim: "rgba(0, 0, 0, .76)", good: "#5ee38c", warn: "#ffb44a", bad: "#ff8d7a",
      },
      world: {
        rock: "#0b090c", glint: "rgba(190, 170, 200, .09)", edge: "#6e1a24", doorway: "#050405", carpet: "#8f1522", trim: "#ff5a5a",
        backdrop: "rgba(10, 4, 10, .25)", dorms: "rgba(20, 8, 16, .55)", hall: "rgba(30, 8, 10, .45)", wall: "rgba(10, 4, 10, .35)",
        grade: [["color", "rgba(190, 10, 35, .5)"], ["multiply", "#74565d"]], night: "rgba(16, 2, 8, .78)", moon: "#ffb3a6", torch: "255, 80, 45",
        label: "#ff9c94", name: "#eadfe2", banner: ["#e0303f", "#151016"],
      },
    },
  };

  // The saved choice wins; until there is one, follow the system.
  const pick = (saved, systemDark) => Object.hasOwn(THEMES, saved ?? "") ? saved : systemDark ? "dark" : "light";
  const other = name => name === "dark" ? "light" : "dark";

  return { THEMES, pick, other };
})();

if (typeof module !== "undefined") module.exports = Themes;
