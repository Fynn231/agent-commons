"use strict";
// The world map: a side-view cutaway, like a dollhouse. Three floors of rooms joined by doorways
// and two ladders. The layout and pathfinding are pure functions (tests/map.test.js); the drawing
// at the bottom paints the rooms once from the art packs, then only the flames each frame.

const WorldMap = (() => {
  const TILE = 32, COLS = 40, ROWS = 23, W = COLS * TILE, H = ROWS * TILE;
  const DOOR_HEIGHT = 4;          // tiles; tall enough for a full-power hero and Avion's crown
  const LADDERS = [1, 38];        // columns, reaching from the top floor to the bottom one
  const ATTACKER_LANE = 56;       // room kept in front of each boss

  // Columns are inclusive. `top` is the first open row, `floor` the solid row people stand on,
  // `slots` how many bosses fit.
  // A region's `board` is the Avion board that lives there; see assignRegions for other boards.
  const ROOMS = {
    dorms: { label: "Dorms",         left: 1,  right: 10, top: 1,  floor: 7 },
    amber: { label: "Amber Woods",   left: 12, right: 24, top: 1,  floor: 7,  slots: 2, board: "avion-reliability-pilot" },
    frost: { label: "Frost Peaks",   left: 26, right: 38, top: 1,  floor: 7,  slots: 2, board: "career-track" },
    hall:  { label: "Guild Hall",    left: 1,  right: 13, top: 8,  floor: 15 },
    arena: { label: "Arena",         left: 15, right: 38, top: 8,  floor: 15, slots: 3 },
    vale:  { label: "Verdant Vale",  left: 1,  right: 19, top: 16, floor: 22, slots: 3, board: "avion-rd" },
    mine:  { label: "Gilded Mine",   left: 21, right: 38, top: 16, floor: 22, slots: 3, board: "business-track" },
  };
  const REGIONS = ["vale", "amber", "frost", "mine"];   // the first one also takes bosses with no board
  const BEDS = [104, 176, 248, 320];                    // bed centers in the dorms
  const AVION_X = 300, QUEST_BOARD_X = 208;
  const BENCHES = { "claude-code": 400, codex: 130, avion: AVION_X };   // where work off the boards happens, in the hall
  const CHAT_BENCH = 180;                               // any other profile's chat

  // ---------- layout ----------
  const SOLID = 0, OPEN = 1, LADDER = 2;
  const grid = Array.from({ length: ROWS }, () => new Uint8Array(COLS));
  for (const r of Object.values(ROOMS)) {
    for (let y = r.top; y < r.floor; y++) grid[y].fill(OPEN, r.left, r.right + 1);
    if (r.right < COLS - 2)   // doorway through the wall to the next room on this floor
      for (let y = r.floor - DOOR_HEIGHT; y < r.floor; y++) grid[y][r.right + 1] = OPEN;
  }
  const floors = [...new Set(Object.values(ROOMS).map(r => r.floor))].sort((a, b) => a - b);
  for (const c of LADDERS) for (let y = floors[0]; y < floors[floors.length - 1]; y++) grid[y][c] = LADDER;

  const cell = (c, r) => grid[r]?.[c] ?? SOLID;
  const standable = (c, r) => cell(c, r) === LADDER || (cell(c, r) === OPEN && cell(c, r + 1) !== OPEN);
  const groundOf = room => ROOMS[room].floor * TILE;
  const cellAt = (x, ground) => [Math.floor(x / TILE), Math.ceil(ground / TILE) - 1];

  // Walkable pixels of a room, keeping clear of its ladder.
  function span(room) {
    const { left, right } = ROOMS[room];
    return [(left + LADDERS.includes(left)) * TILE, (right + 1 - LADDERS.includes(right)) * TILE];
  }

  // ---------- pathfinding ----------
  // Shortest walk between two cells (breadth-first), or null. Sideways along floors, up and down
  // only on ladders.
  function findPath([c0, r0], [c1, r1]) {
    if (!standable(c0, r0) || !standable(c1, r1)) return null;
    const key = (c, r) => r * COLS + c, from = new Map([[key(c0, r0), null]]), queue = [[c0, r0]];
    for (let i = 0; i < queue.length; i++) {
      const [c, r] = queue[i];
      if (c === c1 && r === r1) {
        const path = [];
        for (let at = key(c, r); at !== null; at = from.get(at)) path.unshift([at % COLS, Math.floor(at / COLS)]);
        return path;
      }
      const next = [[c - 1, r], [c + 1, r]];
      if (cell(c, r) === LADDER) next.push([c, r - 1]);
      if (cell(c, r + 1) === LADDER) next.push([c, r + 1]);
      for (const [nc, nr] of next)
        if (standable(nc, nr) && !from.has(key(nc, nr))) { from.set(key(nc, nr), key(c, r)); queue.push([nc, nr]); }
    }
    return null;
  }

  // Points to walk through, from feet at (x, ground) to feet at (tx, tground): only the corners,
  // then the exact spot. Null if there's no way to walk there.
  function route(x, ground, tx, tground) {
    const path = findPath(cellAt(x, ground), cellAt(tx, tground));
    if (!path) return null;
    const points = [];
    for (let i = 0; i < path.length; i++) {
      const [c, r] = path[i], before = path[i - 1], after = path[i + 1];
      const climbs = (before && before[0] === c) || (after && after[0] === c);
      const straight = before && after && (before[0] === c) === (after[0] === c);
      if (climbs && !straight) points.push([(c + .5) * TILE, i === 0 ? ground : (r + 1) * TILE]);
    }
    points.push([tx, tground]);
    return points;
  }

  // ---------- who goes where ----------
  // Board slug -> region. Boards this map doesn't know take a region nobody is using, and share
  // once every region is taken, so a new Avion board shows up instead of vanishing.
  function assignRegions(boards) {
    const assigned = new Map(), slugs = boards.map(b => b.slug);
    for (const id of REGIONS) if (slugs.includes(ROOMS[id].board)) assigned.set(ROOMS[id].board, id);
    const free = REGIONS.filter(id => !slugs.includes(ROOMS[id].board));
    let shared = 0;
    for (const slug of slugs) if (!assigned.has(slug)) assigned.set(slug, free.shift() || REGIONS[shared++ % REGIONS.length]);
    return assigned;
  }

  // Where each boss stands: { places: id -> { room, x, ground, width, space }, hidden: room -> bosses }.
  // Bosses being fought come to the arena; the rest, and stale ones nobody is really fighting, wait
  // in their board's region. A full room hides the rest behind a "+N" banner, but never a boss in
  // `wanted` (one an agent is facing) while another could give up its slot. `width` is the slot,
  // `space` the part left for the boss itself after its attacker's lane.
  function placeBosses(bosses, regions, wanted = new Set()) {
    const rooms = new Map(), hidden = new Map();
    const add = (map, room, b) => map.set(room, [...(map.get(room) || []), b]);
    const full = room => (rooms.get(room)?.length ?? 0) >= ROOMS[room].slots;
    for (const b of [...bosses.filter(b => wanted.has(b.task_id)), ...bosses.filter(b => !wanted.has(b.task_id))]) {
      const fighting = !b.stale && (b.state === "in_battle" || b.state === "in_review");
      const room = fighting && !full("arena") ? "arena" : regionOf(b.board, regions);
      add(full(room) ? hidden : rooms, room, b);
    }
    const places = new Map();
    for (const [room, list] of rooms) {
      const [left, right] = span(room), width = (right - left) / list.length, space = width - ATTACKER_LANE;
      list.forEach((b, i) => places.set(b.task_id, { room, x: left + (i + 1) * width - space / 2, ground: groundOf(room), width, space }));
    }
    return { places, hidden };
  }
  const regionOf = (board, regions) => regions.get(board) || REGIONS[0];

  // ---------- drawing (browser only) ----------
  const PACK = "assets/gandalfhardcore-overworld/FREE Platformer Assets/";
  const BG = PACK + "GandalfHardcore Background layers/";
  const backdrop = (dir, castle) => [5, 4, 3, 2, 1].map(n => `${BG}${dir}/GandalfHardcore Background layers_layer ${n}.png`)
    .toSpliced(2, 0, `${BG}${dir}/${castle}`);
  const BACKDROPS = {
    vale: backdrop("Normal BG", "Background Castle .png"), arena: backdrop("Normal BG", "Background Castle .png"),
    amber: backdrop("Autumn BG", "Background Castle Autumn.png"), frost: backdrop("Winter BG", "Background Castle  Winter.png"),
  };
  const ART = Object.fromEntries(Object.entries({
    floor: "Floor Tiles1", other: "Other Tiles1", house: "House Tiles", decor: "Decor", garden: "Garden Decorations",
    alchemy: "Alchemy Decor", ores: "Ores", torch: "Torch", furnace: "Furnace and Sawmill", pines: "Pine Trees",
    birch: "Birch2", tree: "Flowering Tree", statue: "Angel Statue", workbench: "Workbench",
  }).map(([name, file]) => [name, `${PACK}${file}.png`]));
  const FILL = { dorms: "#3b3350", hall: "#4a3d38", arena: "#5b6f86", vale: "#3d5a3c", amber: "#8a6a35", frost: "#8fb3cf", mine: "#2c2420" };
  const SOIL = "#211f17";
  const SURFACE_ROW = { vale: 0, arena: 0, amber: 6, frost: 12 };   // grass, leaves or snow in the floor tile sheet
  const FLAMES = [   // [kind, x, ground or top]
    ["torch", 480, 400], ["torch", 820, 400], ["torch", 1200, 400],
    ["torch", 700, 610], ["torch", 940, 610], ["torch", 1180, 610],
    ["torch", 140, 110], ["torch", 284, 110], ["furnace", 96, 480],
  ];

  async function load(loadImage) {
    const files = [...new Set([...Object.values(ART), ...Object.values(BACKDROPS).flat()])];
    await loadImage(files[0]);   // the art is optional: ask for one file first, not dozens that aren't there
    const images = new Map(await Promise.all(files.map(async f => [f, await loadImage(f)])));
    return f => images.get(ART[f] || f);
  }

  // Without the full art pack: Kenney's Pixel Platformer skies (CC0) behind the outdoor rooms.
  // The sheet has 24-pixel tiles: columns [first, second] of one sky, rows sky, hills, ground.
  const LITE = "assets/kenney-pixel-platformer/tilemap-backgrounds_packed.png";
  const LITE_SKY = { frost: [0, 1], arena: [2, 3], amber: [4, 5], vale: [6, 7] };
  const loadLite = loadImage => loadImage(LITE);
  function paintLite(g, sky, look, id, x, y, w, h) {
    const cols = LITE_SKY[id], size = 72, top = y + h - size * 3;
    if (!cols) return;
    for (let row = 0; row < 3; row++) for (let i = 0, tx = x; tx < x + w; i++, tx += size) {
      if (top + row * size + size < y) continue;
      g.drawImage(sky, cols[i % 2] * 24, row * 24, 24, 24, tx, top + row * size, size, size);
    }
    if (top > y) { g.fillStyle = "#cde9f1"; g.fillRect(x, y, w, top - y); }
    g.fillStyle = look.backdrop; g.fillRect(x, y, w, h);
  }

  // Shades everything painted so far with the theme's light.
  function grade(g, look) {
    g.save();
    for (const [blend, color] of look.grade) { g.globalCompositeOperation = blend; g.fillStyle = color; g.fillRect(0, 0, W, H); }
    g.restore();
  }

  // A region's sky, moon and hills.
  function paintScenery(g, get, look, id, x, y, w, h, moonX, moonY, moonSize) {
    BACKDROPS[id].forEach((f, i) => {
      g.drawImage(get(f), x, y, w, h);
      if (i || !look.moon) return;
      g.fillStyle = look.night; g.fillRect(x, y, w, h);
      const glow = g.createRadialGradient(moonX, moonY, moonSize * .9, moonX, moonY, moonSize * 3);
      glow.addColorStop(0, look.moon + "88"); glow.addColorStop(1, look.moon + "00");
      g.fillStyle = glow; g.fillRect(moonX - moonSize * 3, moonY - moonSize * 3, moonSize * 6, moonSize * 6);
      g.fillStyle = look.moon; g.beginPath(); g.arc(moonX, moonY, moonSize, 0, 7); g.fill();
    });
  }

  // `look` is a theme's `world` colors. Paints every still part of the map. Without art (get = null) the rooms are plain colors.
  function paint(g, get, look, sky = null) {
    g.imageSmoothingEnabled = false;
    g.fillStyle = look.rock; g.fillRect(0, 0, W, H);
    g.fillStyle = look.glint;   // facets in the rock
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (cell(c, r) === SOLID) {
      const x = c * TILE, y = r * TILE, lean = (c * 7 + r * 13) % 24;
      g.beginPath(); g.moveTo(x + lean, y); g.lineTo(x + TILE, y + 6 + lean / 2); g.lineTo(x + lean / 2, y + TILE); g.fill();
    }
    const tile = (sheet, c, r, x, y, w = 1, h = 1) => g.drawImage(get(sheet), c * TILE, r * TILE, w * TILE, h * TILE, x, y, w * TILE, h * TILE);
    const prop = (sheet, c, r, w, h, x, ground) => tile(sheet, c, r, x, ground - h * TILE, w, h);

    for (const [id, room] of Object.entries(ROOMS)) {
      const x = room.left * TILE, y = room.top * TILE, w = (room.right + 1) * TILE - x, h = room.floor * TILE - y;
      g.fillStyle = FILL[id]; g.fillRect(x, y, w, h);
      if (!get && sky) { g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); paintLite(g, sky, look, id, x, y, w, h); g.restore(); }
      if (get) {
        g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
        if (BACKDROPS[id]) {
          paintScenery(g, get, look, id, id === "arena" ? x - 200 : x - 80, y - 44, 1024, 346, x + w * .6, y + 32, 17);
          g.fillStyle = look.backdrop; g.fillRect(x, y, w, h);   // push the scenery back behind the cast
        } else if (id !== "mine") {
          for (let ty = y; ty < y + h; ty += TILE) for (let tx = x; tx < x + w; tx += TILE) tile("house", 2, 5, tx, ty);
          g.fillStyle = id === "dorms" ? look.dorms : look.hall; g.fillRect(x, y, w, h);
        }
        g.restore();
      }
      if (room.right < COLS - 2) {   // doorway
        g.fillStyle = look.doorway; g.fillRect(x + w, (room.floor - DOOR_HEIGHT) * TILE, TILE, DOOR_HEIGHT * TILE);
      }
      if (get) for (let c = room.left; c <= room.right + (room.right < COLS - 2); c++) {
        const tx = c * TILE, ty = room.floor * TILE;
        if (id !== "mine") { g.fillStyle = SOIL; g.fillRect(tx, ty, TILE, TILE); }   // the tiles have see-through edges
        if (id in SURFACE_ROW && id !== "arena") tile("floor", 1 + c % 2, SURFACE_ROW[id], tx, ty);
        else if (id === "arena") { tile("house", 2, 5, tx, ty); tile("other", 4, 6, tx, ty); }
        else if (id !== "mine") tile("other", 4, 6, tx, ty);
      }
    }

    if (get) paintProps(g, get, tile, prop, look);
    paintBeds(g);
    paintQuestBoard(g);
    for (const c of LADDERS) paintLadder(g, c * TILE + 4, floors[0] * TILE, floors[floors.length - 1] * TILE);
    grade(g, look);
    g.strokeStyle = look.edge; g.lineWidth = 1;
    for (const { left, right, top, floor } of Object.values(ROOMS)) g.strokeRect(left * TILE - .5, top * TILE - .5, (right - left + 1) * TILE + 1, (floor - top) * TILE + 1);
  }

  // A region's scenery at full size, behind a battle. People stand at `ground`.
  function paintStage(g, get, region, ground, look) {
    g.imageSmoothingEnabled = false;
    g.fillStyle = FILL[region]; g.fillRect(0, 0, W, ground);
    g.fillStyle = look.rock; g.fillRect(0, ground, W, H - ground);
    if (!get) return;
    const big = (sheet, c, r, w, h, x, y) => g.drawImage(get(sheet), c * TILE, r * TILE, w * TILE, h * TILE, x, y, w * TILE * 2, h * TILE * 2);
    if (BACKDROPS[region]) {
      paintScenery(g, get, look, region, -300, ground - 620, 2048, 692, 480, 84, 46);
      g.fillStyle = look.backdrop; g.fillRect(0, 0, W, ground);
      g.fillStyle = look.rock; g.fillRect(0, ground, W, H - ground);
      g.fillStyle = SOIL; g.fillRect(0, ground + 8, W, TILE * 2 - 8);
      for (let i = 0; i * TILE * 2 < W; i++) big("floor", 1 + i % 2, SURFACE_ROW[region], 1, 1, i * TILE * 2, ground);
    } else {
      for (let x = 0; x < W; x += TILE * 4) big("floor", 7, 3, 2, 2, x, -20);
      for (const [x, r] of [[20, 2], [560, 0], [1120, 2]]) big("ores", 0, r, 2, 2, x, ground - 104);
      g.fillStyle = "#3a302a"; g.fillRect(0, ground, W, 6);
    }
    grade(g, look);
    if (!BACKDROPS[region]) {
      for (const x of [300, 980]) {
        const glow = g.createRadialGradient(x, 290, 4, x, 290, 220);
        glow.addColorStop(0, `rgba(${look.torch}, .4)`); glow.addColorStop(1, `rgba(${look.torch}, 0)`);
        g.fillStyle = glow; g.fillRect(x - 220, 70, 440, 440);
        g.drawImage(get("torch"), 0, 32, 32, 32, x - 32, 270, 64, 64);
      }
    }
  }

  function paintProps(g, get, tile, prop, look) {
    const up = groundOf("dorms"), mid = groundOf("hall"), low = groundOf("vale");
    // Dorms and Guild Hall
    for (const x of [72, 216]) tile("house", 2, 4, x, 72);
    tile("alchemy", 0, 0, 152, 34, 2, 1);
    for (const x of [192, 320]) tile("house", 2, 4, x + 40, 304);
    tile("alchemy", 0, 0, 340, 258, 2, 1);
    prop("workbench", 0, 0, 2, 2, 352, mid);
    prop("decor", 2, 0, 2, 1, 400, mid);
    g.fillStyle = look.carpet; g.fillRect(AVION_X - 44, mid - 4, 88, 5);            // Avion's carpet
    g.fillStyle = look.trim; g.fillRect(AVION_X - 44, mid - 4, 88, 1);
    // Arena
    for (let x = 480; x < 1216; x += 50) g.drawImage(decorWall(get("decor")), x, mid - 51);
    g.fillStyle = look.wall; g.fillRect(480, mid - 51, 736, 51);
    prop("statue", 0, 0, 2, 2, 484, mid);
    prop("garden", 3, 2, 1, 2, 1180, mid);
    // Amber Woods
    g.drawImage(get("birch"), 392, up - 112); g.drawImage(get("birch"), 712, up - 112);
    prop("decor", 5, 11, 2, 1, 560, up); prop("decor", 11, 7, 2, 1, 452, up); prop("decor", 3, 7, 1, 1, 660, up);
    // Frost Peaks
    prop("decor", 9, 8, 3, 2, 836, up); prop("decor", 7, 11, 2, 1, 1010, up); prop("decor", 0, 15, 2, 1, 1110, up);
    // Verdant Vale
    g.drawImage(get("tree"), 60, low - 112); g.drawImage(get("tree"), 540, low - 112);
    prop("decor", 0, 8, 3, 2, 250, low); prop("decor", 0, 13, 2, 1, 160, low); prop("decor", 10, 4, 1, 2, 420, low);
    prop("decor", 1, 4, 1, 1, 350, low); prop("decor", 1, 4, 1, 1, 480, low);
    // Gilded Mine
    for (let x = 672; x < 1248; x += 64) tile("floor", 7, 3, x, groundOf("arena") + 12, 2, 2);
    prop("ores", 0, 2, 2, 2, 690, low + 12); prop("ores", 0, 0, 2, 2, 960, low + 12); prop("ores", 0, 2, 2, 2, 1130, low + 12);   // the art has empty space below it
    prop("decor", 0, 0, 2, 1, 800, low); prop("decor", 6, 2, 2, 1, 1050, low);
  }

  function decorWall(decor) {   // the low brick wall, cut from the decor sheet
    const c = document.createElement("canvas");
    c.width = 50; c.height = 51;
    c.getContext("2d").drawImage(decor, 359, 141, 50, 51, 0, 0, 50, 51);
    return c;
  }

  // The packs have no beds, quest board or ladder, so these are drawn here in the same chunky style.
  function paintBeds(g) {
    const ground = groundOf("dorms");
    BEDS.forEach((x, i) => {
      const box = (color, dx, dy, w, h) => { g.fillStyle = color; g.fillRect(x - 32 + dx, ground - dy, w, h); };
      box("#2a1710", 0, 30, 6, 30); box("#2a1710", 58, 20, 6, 20);
      box("#6b4026", 2, 28, 2, 26); box("#6b4026", 60, 18, 2, 16);
      box("#2a1710", 4, 12, 56, 8); box("#7c4d2e", 4, 10, 56, 4);
      box("#e8e2d2", 6, 18, 52, 6); box("#fffaf0", 7, 21, 13, 5);
      box(["#7a4bd0", "#2f8f6b", "#b8473d", "#3a6fc4"][i % 4], 26, 18, 32, 7);
    });
  }

  function paintQuestBoard(g) {
    const x = QUEST_BOARD_X - 34, ground = groundOf("hall");
    g.fillStyle = "#2a1710"; g.fillRect(x + 6, ground - 84, 6, 84); g.fillRect(x + 56, ground - 84, 6, 84);
    g.fillRect(x, ground - 90, 68, 50);
    g.fillStyle = "#8a5a34"; g.fillRect(x + 3, ground - 87, 62, 44);
    g.fillStyle = "#74482a"; for (const dy of [76, 65, 54]) g.fillRect(x + 3, ground - dy, 62, 1);
  }

  function paintLadder(g, x, top, bottom) {
    for (const dx of [0, 19]) {
      g.fillStyle = "#2a1710"; g.fillRect(x + dx, top - 10, 5, bottom - top + 10);
      g.fillStyle = "#8a5a34"; g.fillRect(x + dx + 1, top - 9, 3, bottom - top + 9);
    }
    for (let y = top; y < bottom; y += 12) {
      g.fillStyle = "#2a1710"; g.fillRect(x + 4, y, 16, 5);
      g.fillStyle = "#a87444"; g.fillRect(x + 4, y + 1, 16, 3);
    }
  }

  // Parts that change: flames, and one note on the quest board per open boss.
  function drawLive(g, get, now, openBosses, look) {
    if (get) for (const [kind, x, y] of FLAMES) {
      const frame = Math.floor(now / 110 + x) % 6;
      if (kind === "torch") {
        const glow = g.createRadialGradient(x, y + 10, 2, x, y + 10, 60);
        glow.addColorStop(0, `rgba(${look.torch}, .32)`); glow.addColorStop(1, `rgba(${look.torch}, 0)`);
        g.fillStyle = glow; g.fillRect(x - 60, y - 50, 120, 120);
        g.drawImage(get("torch"), frame * 32, 32, 32, 32, x - 16, y, 32, 32);
      } else g.drawImage(get("furnace"), frame * 64, 0, 64, 64, x - 32, y - 64, 64, 64);
    }
    for (let i = 0; i < Math.min(openBosses, 8); i++) {
      const x = QUEST_BOARD_X - 27 + i % 4 * 14, y = groundOf("hall") - 84 + Math.floor(i / 4) * 19;
      g.fillStyle = "#f0e2bd"; g.fillRect(x, y, 11, 15);
      g.fillStyle = "#c0392b"; g.fillRect(x + 4, y - 1, 3, 3);
      g.fillStyle = "#a08c62"; for (const dy of [5, 8, 11]) g.fillRect(x + 2, y + dy, 7, 1);
    }
  }

  return { loadLite, TILE, COLS, ROWS, W, H, ROOMS, REGIONS, BEDS, AVION_X, BENCHES, CHAT_BENCH, QUEST_BOARD_X, LADDERS, ATTACKER_LANE, cell, standable, groundOf, cellAt,
           span, findPath, route, assignRegions, regionOf, placeBosses, load, paint, paintStage, drawLive };
})();

if (typeof module !== "undefined") module.exports = WorldMap;
