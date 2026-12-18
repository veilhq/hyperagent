// Status sprite: Hyperagent's state as one-dot line-work on a 25x25 square-cell LED grid, as an 11x11 field of glyph tiles,
// or as walkers chasing across the LED grid. A double click on the sprite cycles the style; the choice is saved.
(function () {
  'use strict';
  var GRID = 25, CELLS = GRID * GRID, CENTER = (GRID - 1) / 2, RADIUS = GRID / 2;
  var LEVELS = 8, FLASH_STEPS = 4, TICK_MS = 100, REDUCED_TICK_MS = 1000;
  var POLL_MS = 2000, ALARM_S = 30;
  var SEED_NAME = 'hyperagent';
  var MID_X = 12, MID_Y = 12;
  // Morph timing in ticks: wave delay per cell of distance, random spread, flash fade, ghost hold.
  var WAVE = 0.5, JITTER = 4, FLASH_DECAY = 0.62, GHOST_TICKS = 2, GHOST_INK = 0.16;
  // Idle rule half-width and blink beat in ticks (one --period-blink); seconds of trace motion per tick.
  var LINE_HALF = 5, BLINK_TICKS = 10, TICK_S = 0.1;
  // Scope trace: reach from center in cells, and the curve parameter step between trail samples.
  var TRACE_AMP = 8, TRACE_STEP = 0.03;
  // Waiting ping: ring reach in cells, and the beat in ticks (the ring travels, then a pause).
  var PING_REACH = 8, PING_TICKS = 16;
  // Error stages: fault line half-width, spike frame length in ticks, and the cooling beat in ticks.
  var FAULT_HALF = 9, SPIKE_TICKS = 2, BEACON_TICKS = 20;
  var SEVERITY = ['sleep', 'starting', 'idle', 'live', 'success', 'busy', 'waiting', 'beacon', 'alarm'];
  // The token each stage's flash blends toward; stages not listed use --live.
  var TINTS = { success: '--success', waiting: '--warning', beacon: '--error', alarm: '--error' };
  var TINT_TOKENS = ['--live', '--success', '--warning', '--error'];

  var sprite = document.getElementById('sprite');
  var canvas = document.getElementById('matrix');
  var ctx = canvas.getContext('2d');
  var label = document.getElementById('label');
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Display mask: the full grid with its corners rounded by cornerCells, matching the tile shape.
  var mask = new Uint8Array(CELLS);
  function buildMask(cornerCells) {
    var straight = RADIUS - cornerCells;
    for (var my = 0; my < GRID; my++) {
      for (var mx = 0; mx < GRID; mx++) {
        var mdx = Math.max(0, Math.abs(mx - CENTER) - straight), mdy = Math.max(0, Math.abs(my - CENTER) - straight);
        mask[my * GRID + mx] = mdx * mdx + mdy * mdy <= cornerCells * cornerCells ? 1 : 0;
      }
    }
  }
  buildMask(0);

  function api() { return window.pywebview && window.pywebview.api ? window.pywebview.api : null; }

  function mulberry32(seed) {
    return function () {
      seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // FNV-1a, so an app name always seeds the same patterns.
  function hash(text) {
    var value = 2166136261;
    for (var k = 0; k < text.length; k++) { value ^= text.charCodeAt(k); value = Math.imul(value, 16777619); }
    return value >>> 0;
  }
  // Cheap per-cell noise in [0, 1) for morph timing.
  function cellNoise(x, y, salt) {
    var value = Math.imul(x * 374761393 + y * 668265263 + salt * 2246822519, 3266489917);
    value = Math.imul(value ^ (value >>> 15), 2654435761);
    return ((value ^ (value >>> 13)) >>> 0) / 4294967296;
  }
  function distance(x, y) { return Math.sqrt((x - MID_X) * (x - MID_X) + (y - MID_Y) * (y - MID_Y)); }

  // Morph: cells move to their target in a wave from the center out; each change flashes, and removed cells leave a brief ghost.
  var morph = {
    ink: new Float32Array(CELLS), target: new Float32Array(CELLS), due: new Int32Array(CELLS).fill(-1),
    flash: new Float32Array(CELLS), ghost: new Uint8Array(CELLS), quiet: new Uint8Array(CELLS), salt: 0
  };
  // Quiet changes land at once with no flash, for motion that stays in grey ink.
  function morphTo(levels, wave, quiet) {
    morph.salt++;
    var spread = wave === 0 ? 1 : JITTER;
    for (var i = 0; i < CELLS; i++) {
      if (levels[i] === morph.target[i]) continue;
      morph.target[i] = levels[i];
      morph.quiet[i] = quiet ? 1 : 0;
      var x = i % GRID, y = Math.floor(i / GRID);
      morph.due[i] = reduceMotion || quiet ? ticks : ticks + Math.round(distance(x, y) * wave + cellNoise(i, 0, morph.salt) * spread);
    }
  }
  function advance(field) {
    for (var i = 0; i < CELLS; i++) {
      morph.flash[i] = morph.flash[i] > 0.05 ? morph.flash[i] * FLASH_DECAY : 0;
      if (morph.ghost[i]) morph.ghost[i]--;
      if (morph.due[i] >= 0 && morph.due[i] <= ticks) {
        morph.due[i] = -1;
        var was = morph.ink[i], next = morph.target[i];
        if (was !== next) {
          morph.ink[i] = next;
          if (!reduceMotion && !morph.quiet[i]) morph.flash[i] = 1;
          if (next === 0) morph.ghost[i] = GHOST_TICKS;
        }
      }
      field[i] = morph.ghost[i] ? Math.max(morph.ink[i], GHOST_INK) : morph.ink[i];
    }
  }

  // One pattern per status; each pattern only picks targets and the morph animates them.
  var PATTERNS = {
    // Standby: one dim dot held at the center, powered down.
    sleep: {
      init: function () {
        var levels = new Float32Array(CELLS);
        levels[MID_Y * GRID + MID_X] = 0.3;
        morphTo(levels, WAVE);
        return {};
      },
      step: function () {}
    },
    // Line: a flat dim rule across the center row, one mirrored pair of its dots blinking bright on each beat.
    idle: {
      init: function () {
        morphTo(ruled(-1), WAVE);
        return { ticks: 0, pair: -1 };
      },
      step: function (state, rng) {
        var phase = state.ticks++ % BLINK_TICKS;
        if (phase === 0) state.pair = 1 + Math.floor(rng() * LINE_HALF);
        if (phase === 0 || phase === BLINK_TICKS / 2) morphTo(ruled(phase === 0 ? state.pair : -1), 0, true);
      }
    },
    // Murmur: the scope trace at half speed with a short tail, the tail growing with the rate log lines arrive.
    live: {
      init: function (rng) { return { clock: 0, phase: rng() * Math.PI * 2 }; },
      step: function (state, rng, app) {
        state.clock += TICK_S * 0.5;
        var tail = Math.min(4, 1.5 + Math.log2(1 + app.rate) / 2);
        morphTo(trace(state.clock, state.phase, tail, TRACE_AMP * 0.8), 0);
      }
    },
    // Signal: a bright point drawing a Lissajous figure with a fading tail; its frequency ratio drifts so the figure keeps reshaping.
    busy: {
      init: function (rng) { return { clock: 0, phase: rng() * Math.PI * 2 }; },
      step: function (state) {
        state.clock += TICK_S;
        morphTo(trace(state.clock, state.phase, 5, TRACE_AMP), 0);
      }
    },
    // Break: a cooling error, the fault line split at the center and flaring bright once per slow beat.
    beacon: {
      init: function () { return { ticks: 0 }; },
      step: function (state) {
        var phase = state.ticks++ % BEACON_TICKS;
        if (phase === 0 || phase === 3) morphTo(broken(phase === 0 ? 0.85 : 0.35), 0);
      }
    },
    // Settle: the trace lands on the idle rule and a bright pulse runs from center out to both ends on each beat.
    success: {
      init: function () { return { ticks: 0 }; },
      step: function (state) {
        var phase = state.ticks++ % BLINK_TICKS;
        morphTo(ruled(phase <= LINE_HALF ? phase : -1, 0.5), 0);
      }
    },
    // Ping: the agent is blocked on the operator, a steady center dot sending out a ring that widens and fades until answered.
    waiting: {
      init: function () { return { ticks: 0 }; },
      step: function (state) {
        var phase = state.ticks++ % PING_TICKS;
        morphTo(ping(phase < PING_REACH ? phase + 1 : -1), 0);
      }
    },
    // Fault: a fresh error, the wide line jolted by jagged spikes that jump every few frames.
    alarm: {
      init: function () { return { ticks: 0 }; },
      step: function (state, rng) {
        if (state.ticks++ % SPIKE_TICKS === 0) morphTo(spiked(rng), 0);
      }
    }
  };
  // The scope trace at time clock (seconds): the last tail radians of the curve, brightest at the head and fading behind it.
  function trace(clock, phase, tail, amp) {
    var levels = new Float32Array(CELLS), head = clock * 2.2;
    var fx = 3 + 0.4 * Math.sin(clock * 0.11 + phase), fy = 2 + 0.25 * Math.sin(clock * 0.07);
    for (var t = head - tail; t <= head; t += TRACE_STEP) {
      var px = amp * Math.sin(fx * t + phase), py = amp * Math.sin(fy * t);
      var x = Math.round(MID_X + px), y = Math.round(MID_Y + py);
      if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
      var fresh = 1 - (head - t) / tail, ink = 0.25 + 0.75 * fresh * fresh;
      if (ink > levels[y * GRID + x]) levels[y * GRID + x] = ink;
    }
    return levels;
  }
  // The idle rule: LINE_HALF dots each side of center on the center row, with the pair at the given distance lit bright.
  function ruled(pair, ink) {
    var levels = new Float32Array(CELLS);
    for (var dx = -LINE_HALF; dx <= LINE_HALF; dx++) levels[MID_Y * GRID + MID_X + dx] = Math.abs(dx) === pair ? 0.85 : ink || 0.35;
    return levels;
  }
  // The center dot and, for radius > 0, a one-dot ring at that radius dimming as it widens.
  function ping(radius) {
    var levels = new Float32Array(CELLS);
    levels[MID_Y * GRID + MID_X] = 1;
    if (radius <= 0) return levels;
    for (var i = 0; i < CELLS; i++) {
      if (Math.abs(distance(i % GRID, Math.floor(i / GRID)) - radius) < 0.5) levels[i] = 1 - 0.6 * radius / PING_REACH;
    }
    return levels;
  }
  // The fault line with two or three vertical spikes at random columns, each brightest at its tip.
  function spiked(rng) {
    var levels = new Float32Array(CELLS), spikes = 2 + Math.floor(rng() * 2);
    for (var dx = -FAULT_HALF; dx <= FAULT_HALF; dx++) levels[MID_Y * GRID + MID_X + dx] = 0.4;
    for (var k = 0; k < spikes; k++) {
      var x = MID_X + Math.round((rng() * 2 - 1) * FAULT_HALF), height = 2 + Math.floor(rng() * 6), dir = rng() < 0.5 ? -1 : 1;
      for (var h = 1; h <= height; h++) levels[(MID_Y + dir * h) * GRID + x] = h === height ? 1 : 0.7;
    }
    return levels;
  }
  // The fault line with its center three dots cut out, at the given ink.
  function broken(ink) {
    var levels = new Float32Array(CELLS);
    for (var dx = -FAULT_HALF; dx <= FAULT_HALF; dx++) if (Math.abs(dx) > 1) levels[MID_Y * GRID + MID_X + dx] = ink;
    return levels;
  }

  // Glyph tile style: rounded tiles knocked out with a hatch (1-3, by density), a plus, an X, or a tumble frame, like the HyperKit glyph tile.
  var TILE_GRID = 11, TILE_COUNT = TILE_GRID * TILE_GRID, TILE_CENTER = (TILE_GRID - 1) / 2, TILE_MAX_RING = Math.floor(TILE_CENTER);
  var MARK_NONE = 0, MARK_HATCH = 1, MARK_PLUS = 4, MARK_CROSS = 5;
  // Mark strokes in a 24-unit box, matching the glyph tile SVGs; index is the mark. 6-9 are the |, /, -, \ edge lines;
  // 10-15 are half-open |, square face, half-open -, half-open \, diamond face, half-open /.
  var MARK_SEGMENTS = [
    [], [[4, 20, 20, 4]], [[2, 14, 14, 2], [10, 22, 22, 10]], [[2, 9, 9, 2], [4, 20, 20, 4], [15, 22, 22, 15]],
    [[12, 4, 12, 20], [4, 12, 20, 12]], [[5, 19, 19, 5], [5, 5, 19, 19]],
    [[12, 3, 12, 21]], [[5.6, 18.4, 18.4, 5.6]], [[3, 12, 21, 12]], [[5.6, 5.6, 18.4, 18.4]],
    [[10, 3, 10, 21], [14, 3, 14, 21]],
    [[8, 3, 8, 21], [16, 3, 16, 21], [3, 8, 21, 8], [3, 16, 21, 16]],
    [[3, 10, 21, 10], [3, 14, 21, 14]],
    [[7, 4.2, 19.8, 17], [4.2, 7, 17, 19.8]],
    [[3, 15.3, 15.3, 3], [8.7, 21, 21, 8.7], [8.7, 3, 21, 15.3], [3, 8.7, 15.3, 21]],
    [[4.2, 17, 17, 4.2], [7, 19.8, 19.8, 7]]
  ];
  // The HyperKit running cycle: a coin tumbling edge to square face to edge, a 2D step, edge to diamond face to edge, a 2D step.
  var TUMBLE = [6, 10, 11, 12, 8, 9, 13, 14, 15, 7];
  // Square ring index of tile i from the center tile (ring 0).
  function tileRing(i) {
    return Math.floor(Math.max(Math.abs(i % TILE_GRID - TILE_CENTER), Math.abs(Math.floor(i / TILE_GRID) - TILE_CENTER)));
  }
  // The center tile set to one tile value, the rest blank.
  function centerTiles(tile) {
    return blankTiles().map(function (blank, i) { return tileRing(i) === 0 ? tile : blank; });
  }
  function blankTiles() {
    var tiles = [];
    for (var i = 0; i < TILE_COUNT; i++) tiles.push({ mark: MARK_NONE, ink: 0, tint: '--live' });
    return tiles;
  }
  // Tumble mark for a step count; one frame per tick, the nearest whole tick to the HyperKit loader's 125ms frame.
  function tumbleMark(step) {
    return TUMBLE[((step % TUMBLE.length) + TUMBLE.length) % TUMBLE.length];
  }
  // Every tile runs the loader tumble, each ring one step behind the ring inside it, dimming outward.
  function rippleTiles(t, ink) {
    var step = Math.floor(t);
    return blankTiles().map(function (tile, i) {
      var ring = tileRing(i);
      return { mark: tumbleMark(step - ring), ink: ink * (1 - 0.2 * ring), tint: '--live' };
    });
  }
  // One tile pattern per status: (tick, per-stage memory, status) -> TILE_COUNT tiles.
  var TILE_PATTERNS = {
    sleep: function () {
      return centerTiles({ mark: MARK_HATCH, ink: 0.3, tint: '--live' });
    },
    idle: function (t, memory) {
      var phase = t % BLINK_TICKS;
      if (phase === 0 || !memory.pair) memory.pair = 1 + Math.floor(memory.rng() * TILE_MAX_RING);
      return blankTiles().map(function (tile, i) {
        if (Math.floor(i / TILE_GRID) !== TILE_CENTER) return tile;
        tile.mark = MARK_HATCH;
        tile.ink = phase < BLINK_TICKS / 2 && Math.abs(i % TILE_GRID - TILE_CENTER) === memory.pair ? 0.9 : 0.35;
        return tile;
      });
    },
    live: function (t) { return rippleTiles(t / 2, 0.5); },
    busy: function (t) { return rippleTiles(t, 1); },
    // Pluses bloom outward from the center at about a tile per tick, each tile landing with its own jitter
    // and settling to an uneven ink; the jitter re-rolls every pass.
    success: function (t) {
      var cycle = 16, pass = Math.floor(t / cycle), age = t % cycle;
      return blankTiles().map(function (tile, i) {
        var x = i % TILE_GRID - TILE_CENTER, y = Math.floor(i / TILE_GRID) - TILE_CENTER;
        var since = age - (Math.sqrt(x * x + y * y) + cellNoise(x, y, pass) * 3);
        if (since < 0) return tile;
        return { mark: MARK_PLUS, ink: since < 1.5 ? 1 : 0.4 + 0.3 * cellNoise(y, x, pass + 1), tint: '--success' };
      });
    },
    // The center tile runs the running tumble while a dim ring pings outward.
    waiting: function (t) {
      var ping = Math.floor((t % PING_TICKS) / 3) + 1;
      return blankTiles().map(function (tile, i) {
        var ring = tileRing(i);
        if (ring === 0) return { mark: tumbleMark(t), ink: 1, tint: '--warning' };
        if (ring === ping && ping <= TILE_MAX_RING) return { mark: MARK_HATCH, ink: 0.8 - 0.5 * ping / TILE_MAX_RING, tint: '--warning' };
        return tile;
      });
    },
    beacon: function (t) {
      var tiles = blankTiles();
      tiles[TILE_COUNT >> 1] = { mark: MARK_CROSS, ink: t % BEACON_TICKS < 3 ? 1 : 0.35, tint: '--error' };
      return tiles;
    },
    // X tiles scattered at random over 15-30% of the field, re-rolled every spike frame.
    alarm: function (t, memory) {
      if (t % SPIKE_TICKS === 0 || !memory.last) {
        var tiles = blankTiles(), count = Math.max(2, Math.round(TILE_COUNT * (0.15 + memory.rng() * 0.15)));
        for (var k = 0; k < count; k++) {
          tiles[Math.floor(memory.rng() * TILE_COUNT)] = { mark: MARK_CROSS, ink: memory.rng() < 0.4 ? 1 : 0.55, tint: '--error' };
        }
        memory.last = tiles;
      }
      return memory.last;
    }
  };
  // Line-work and tiles draw starting as their standby dot; only the chase style has its own power-on.
  PATTERNS.starting = PATTERNS.sleep;
  TILE_PATTERNS.starting = TILE_PATTERNS.sleep;

  // Glyph chase style: walkers chase across the LED grid leaving fading one-dot trails, and each stage change
  // floods the new tint out from the center over what is already drawn. The pack carries over between stages.
  var CHASE_REACH = 9, IDLE_REACH = 4, GATHER_TICKS = 15;
  // The stage-change front's speed in cells per tick, the most cells its roughened edge runs ahead of its radius, and
  // the length in cells of each edge arc that roughens independently.
  var FLOOD_SPEED = 1.5, FLOOD_ROUGH = 1.5, FLOOD_ARC = 2;
  // Trail ink under a walker's full-ink head, and the turns per minute at which live walkers reach full speed.
  var TRAIL_INK = 0.7, LIVE_FULL_RATE = 8;
  // Starting: the power-on sweep beat, the ticks between walkers joining, and how many join.
  var SWEEP_TICKS = 30, JOIN_TICKS = 10, STARTING_PACK = 3;
  // Complete: the burst's rays, ordered so a stage taking the first few walkers gets them spread apart, and the
  // ticks per burst (out to reach, then a rest while they fade).
  var BURST_RAYS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]], BURST_TICKS = 18;
  // Waiting: the question mark as cells from the hook's tail to the foot of the stem, its dot, the ink it holds at,
  // and the beat in ticks on which it re-traces.
  var QUESTION = [[-4, -4], [-4, -5], [-3, -6], [-2, -7], [-1, -7], [0, -7], [1, -7], [2, -7], [3, -6], [4, -5], [4, -4],
    [4, -3], [3, -2], [2, -1], [1, 0], [0, 1], [0, 2], [0, 3]];
  var QUESTION_DOT = [0, 6], QUESTION_HOLD = 0.4;
  // After the trace the mark re-sets in another typeface every hold: sans (the traced form), slab, mono, serif.
  // Each face is rows from y = -7 down to 7, columns x = -4 to 4; a sweep re-renders it one row per tick.
  var QUESTION_TOP = -7, QUESTION_BOTTOM = 7, FACE_HOLD_TICKS = 30;
  function glyphCells(rows) {
    var cells = [];
    rows.forEach(function (row, r) {
      for (var c = 0; c < row.length; c++) if (row[c] === '#') cells.push([c - 4, r + QUESTION_TOP]);
    });
    return cells;
  }
  var QUESTION_FACES = [
    QUESTION.concat([QUESTION_DOT]),
    glyphCells(['#########', '#.......#', '#.......#', '#.......#', '........#', '........#', '....#####', '....#....',
      '....#....', '....#....', '....#....', '.........', '.........', '...###...', '...###...']),
    glyphCells(['..#####..', '.#.....#.', '.#.....#.', '.......#.', '.......#.', '.....##..', '....#....', '....#....',
      '....#....', '....#....', '.........', '.........', '....#....', '.........', '.........']),
    glyphCells(['..#####..', '.#....##.', '##.....##', '##.....##', '.......##', '......##.', '.....##..', '....##...',
      '....#....', '....#....', '....#....', '.........', '....#....', '...###...', '....#....'])
  ];
  var STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  var HOME = { x: MID_X, y: MID_Y };
  var chase = null;
  function resetChase() {
    chase = { ink: new Float32Array(CELLS), tint: new Float32Array(CELLS), ring: new Float32Array(CELLS), heads: [], center: { ink: 0, tint: 0 }, flood: null, stage: null, state: null, t: 0 };
  }
  resetChase();
  function inReach(x, y) { return distance(x, y) <= CHASE_REACH; }
  function chaseStamp(x, y, ink, tint) {
    var i = y * GRID + x;
    chase.ink[i] = Math.max(chase.ink[i], ink);
    chase.tint[i] = tint;
  }
  function spawnWalker(rng) {
    for (var tries = 0; tries < 50; tries++) {
      var x = Math.floor(rng() * GRID), y = Math.floor(rng() * GRID);
      if (inReach(x, y)) return { x: x, y: y, d: Math.floor(rng() * 4) };
    }
    return { x: MID_X, y: MID_Y, d: 0 };
  }
  function previousWalkers() { return (chase.state && chase.state.walkers) || []; }
  // The previous stage's walkers, trimmed to count or branched up to it, so a stage change keeps the pack in place.
  function inherit(rng, count) {
    var walkers = previousWalkers().slice(0, count).map(function (w) { return { x: w.x, y: w.y, d: w.d }; });
    while (walkers.length < count) {
      var from = walkers[walkers.length - 1];
      walkers.push(from ? { x: from.x, y: from.y, d: (from.d + 1) % 4 } : spawnWalker(rng));
    }
    return walkers;
  }
  function crowded(x, y, self, others) {
    return others.some(function (other) { return other !== self && Math.abs(other.x - x) + Math.abs(other.y - y) <= 1; });
  }
  // One grid step: never straight back, kept within reach of the center (or closing on it), clear of the other
  // walkers when it can be, and biased toward the target when chasing.
  function walkStep(w, rng, opts, target, others) {
    var reach = opts.reach || CHASE_REACH, here = distance(w.x, w.y), open = [];
    for (var d = 0; d < 4; d++) {
      var away = distance(w.x + STEPS[d][0], w.y + STEPS[d][1]);
      if (d !== (w.d + 2) % 4 && (away <= reach || away < here)) open.push(d);
    }
    var clear = open.filter(function (d) { return !crowded(w.x + STEPS[d][0], w.y + STEPS[d][1], w, others); });
    var choices = clear.length ? clear : open;
    var next;
    if (!choices.length) next = (w.d + 2) % 4;
    else if (target && rng() < opts.chase) {
      next = choices.reduce(function (best, d) {
        var near = Math.hypot(w.x + STEPS[d][0] - target.x, w.y + STEPS[d][1] - target.y);
        return near < Math.hypot(w.x + STEPS[best][0] - target.x, w.y + STEPS[best][1] - target.y) ? d : best;
      });
    } else if (choices.indexOf(w.d) >= 0 && rng() > opts.turn) next = w.d;
    else next = choices[Math.floor(rng() * choices.length)];
    w.d = next;
    w.x += STEPS[next][0];
    w.y += STEPS[next][1];
  }
  // Steps the pack opts.speed steps per tick, each walker chasing opts.target or the next walker; heads draw at full ink.
  function runPack(state, rng, opts) {
    state.carry = (state.carry || 0) + (opts.speed === undefined ? 1 : opts.speed);
    for (; state.carry >= 1; state.carry--) {
      state.walkers.forEach(function (w, k) {
        var target = opts.target || (opts.chase ? state.walkers[(k + 1) % state.walkers.length] : null);
        walkStep(w, rng, opts, target, state.walkers);
        chaseStamp(w.x, w.y, opts.ink, opts.tint);
      });
    }
    state.walkers.forEach(function (w) { chase.heads.push({ x: w.x, y: w.y, ink: opts.head || 1, tint: opts.tint }); });
  }
  // Walkers within a cell of the target have arrived and drop out of the pack.
  function dropArrived(state, target) {
    state.walkers = state.walkers.filter(function (w) { return Math.hypot(w.x - target.x, w.y - target.y) > 1; });
  }
  function questionCell(offset) { return { x: MID_X + offset[0], y: MID_Y + offset[1] }; }
  // One behavior per status: per-tick ink and tint decay, then init and step against the chase field.
  var CHASE_PATTERNS = {
    // Standby: the pack walks home and goes out at the center, leaving one dim dot.
    sleep: {
      decay: 0.8, tintDecay: 0.8,
      init: function (rng) { chase.center = { ink: 0.3, tint: 0 }; return { walkers: inherit(rng, previousWalkers().length) }; },
      step: function (state, rng) {
        dropArrived(state, HOME);
        runPack(state, rng, { target: HOME, chase: 1, turn: 0, ink: 0.4, head: 0.6, tint: 0, speed: 0.5 });
      }
    },
    // Power-on: a dim ring sweeps out from the center on a slow beat while walkers join one by one at the center.
    starting: {
      decay: 0.82, tintDecay: 0.6,
      init: function (rng) { return { walkers: inherit(rng, Math.min(previousWalkers().length, STARTING_PACK)) }; },
      step: function (state, rng, t) {
        var radius = t % SWEEP_TICKS;
        if (radius <= CHASE_REACH) {
          for (var i = 0; i < CELLS; i++) {
            if (Math.abs(distance(i % GRID, Math.floor(i / GRID)) - radius) < 0.5) chase.ink[i] = Math.max(chase.ink[i], 0.4 - 0.2 * radius / CHASE_REACH);
          }
        }
        if (t % JOIN_TICKS === 0 && state.walkers.length < STARTING_PACK && !crowded(MID_X, MID_Y, null, state.walkers)) {
          state.walkers.push({ x: MID_X, y: MID_Y, d: Math.floor(rng() * 4) });
        }
        runPack(state, rng, { reach: IDLE_REACH + 2, chase: 0.3, turn: 0.3, ink: 0.5, head: 0.8, tint: 0, speed: 0.5 });
      }
    },
    // One walker meanders slowly near the center, leaving a short fading trail.
    idle: {
      decay: 0.85, tintDecay: 0.6,
      init: function (rng) { return { walkers: inherit(rng, 1) }; },
      step: function (state, rng) {
        runPack(state, rng, { reach: IDLE_REACH, chase: 0, turn: 0.35, ink: 0.45, head: 0.7, tint: 0, speed: 0.25 });
      }
    },
    // Two walkers drift and chase, faster as the turn rate climbs, their heads flashing the live tint.
    live: {
      decay: 0.86, tintDecay: 0.55,
      init: function (rng) { return { walkers: inherit(rng, 2) }; },
      step: function (state, rng, t, status) {
        var pace = Math.min(1, (status ? status.rate : 0) / LIVE_FULL_RATE);
        runPack(state, rng, { chase: 0.3, turn: 0.25, ink: TRAIL_INK, tint: 0.8, speed: 0.2 + 0.8 * pace });
      }
    },
    // Three walkers chase each other at full speed, now and then branching off a fourth or fifth.
    busy: {
      decay: 0.9, tintDecay: 0.55,
      init: function (rng) { return { walkers: inherit(rng, 3) }; },
      step: function (state, rng) {
        var lead = state.walkers[0];
        if (state.walkers.length < 5 && rng() < 0.03) state.walkers.push({ x: lead.x, y: lead.y, d: (lead.d + 1) % 4 });
        if (state.walkers.length > 3 && rng() < 0.04) state.walkers.pop();
        runPack(state, rng, { chase: 0.35, turn: 0.2, ink: TRAIL_INK, tint: 1 });
      }
    },
    // Once the entry flash has wiped past the walkers' reach, walkers burst out from the center along the four axes
    // and four diagonals on one round front, trails in the success tint, once per beat.
    success: {
      decay: 0.88, tintDecay: 1, wipe: true,
      init: function () { return { walkers: [], start: null }; },
      step: function (state, rng, t) {
        if (state.start === null) {
          if (chase.flood && chase.flood.r <= CHASE_REACH + 1) return;
          state.start = t;
        }
        var phase = (t - state.start) % BURST_TICKS;
        if (phase > CHASE_REACH) return;
        state.walkers = BURST_RAYS.map(function (ray) {
          // Diagonal rays step by radius / sqrt(2) so every head sits the same distance out.
          var along = ray[0] && ray[1] ? Math.round(phase / Math.SQRT2) : phase;
          var x = MID_X + ray[0] * along, y = MID_Y + ray[1] * along;
          chaseStamp(x, y, TRAIL_INK, 1);
          chase.heads.push({ x: x, y: y, ink: 1, tint: 1 });
          return { x: x, y: y, d: ray[0] > 0 ? 0 : ray[0] < 0 ? 2 : ray[1] > 0 ? 1 : 3 };
        });
      }
    },
    // The entry flash wipes the old trails while the pack walks in to the hook and drops out; once the field is clear
    // a walker traces a question mark and its dot. Until answered the mark then re-sets in the next typeface on each
    // hold, a sweep running down it: rows above the sweep show the new face, the old face's strays fade out.
    waiting: {
      decay: 0.8, tintDecay: 1, wipe: true,
      init: function (rng) {
        return { walkers: inherit(rng, previousWalkers().length), trace: null, face: 0, shown: null, sweep: null };
      },
      step: function (state, rng, t) {
        var start = questionCell(QUESTION[0]);
        if (state.trace === null) {
          dropArrived(state, start);
          if (t >= GATHER_TICKS) state.walkers = [];
          runPack(state, rng, { target: start, chase: 1, turn: 0, ink: 0.4, head: 0.8, tint: 1 });
          if (state.walkers.length || chase.flood || chase.ink.some(Boolean)) return;
          state.walkers = [{ x: start.x, y: start.y, d: 3 }];
          state.trace = t;
        }
        var phase = t - state.trace;
        if (state.shown === null) {
          var dot = questionCell(QUESTION_DOT), traced = Math.min(QUESTION.length, phase + 1);
          for (var k = 0; k < traced; k++) {
            var cell = questionCell(QUESTION[k]);
            chaseStamp(cell.x, cell.y, QUESTION_HOLD, 1);
          }
          if (phase < QUESTION.length) {
            var head = questionCell(QUESTION[phase]);
            chaseStamp(head.x, head.y, TRAIL_INK, 1);
            chase.heads.push({ x: head.x, y: head.y, ink: 1, tint: 1 });
            state.walkers[0].x = head.x;
            state.walkers[0].y = head.y;
          }
          if (phase === QUESTION.length + 2) {
            chaseStamp(dot.x, dot.y, QUESTION_HOLD, 1);
            chase.heads.push({ x: dot.x, y: dot.y, ink: 1, tint: 1 });
            state.shown = t;
          }
          return;
        }
        // Without motion the traced face stays put.
        if (state.sweep === null && !reduceMotion && t - state.shown >= FACE_HOLD_TICKS) state.sweep = t;
        var front = state.sweep === null ? null : QUESTION_TOP + t - state.sweep;
        var next = (state.face + 1) % QUESTION_FACES.length;
        QUESTION_FACES[state.face].forEach(function (offset) {
          if (front === null || offset[1] > front) chaseStamp(MID_X + offset[0], MID_Y + offset[1], QUESTION_HOLD, 1);
        });
        if (front === null) return;
        QUESTION_FACES[next].forEach(function (offset) {
          if (offset[1] > front) return;
          var cell = questionCell(offset);
          chaseStamp(cell.x, cell.y, offset[1] === front ? TRAIL_INK : QUESTION_HOLD, 1);
          if (offset[1] !== front) return;
          chase.heads.push({ x: cell.x, y: cell.y, ink: 1, tint: 1 });
          state.walkers[0].x = cell.x;
          state.walkers[0].y = cell.y;
        });
        if (front >= QUESTION_BOTTOM) {
          state.face = next;
          state.sweep = null;
          state.shown = t;
        }
      }
    },
    // Two walkers stalled short of the center, their frozen trails flaring once per slow beat.
    beacon: {
      decay: 0.8, tintDecay: 1,
      init: function () {
        return { walkers: [{ x: MID_X + CHASE_REACH, y: MID_Y, d: 2 }, { x: MID_X - CHASE_REACH, y: MID_Y, d: 0 }] };
      },
      step: function (state, rng, t) {
        var ink = t % BEACON_TICKS < 3 ? 0.85 : 0.35;
        for (var dx = 2; dx <= CHASE_REACH; dx++) {
          var level = dx === CHASE_REACH ? Math.min(1, ink + 0.15) : ink;
          [MID_X + dx, MID_X - dx].forEach(function (x) {
            chase.ink[MID_Y * GRID + x] = level;
            chase.tint[MID_Y * GRID + x] = 1;
          });
        }
      }
    },
    // Four walkers scatter, turning at random and jumping without warning; they calm as the error ages.
    alarm: {
      decay: 0.68, tintDecay: 1,
      init: function (rng) { return { walkers: inherit(rng, 4) }; },
      step: function (state, rng, t, status) {
        var heat = status && status.error_age !== null ? Math.max(0, 1 - status.error_age / ALARM_S) : 1;
        state.walkers.forEach(function (w, k) { if (rng() < 0.08 * heat) state.walkers[k] = spawnWalker(rng); });
        runPack(state, rng, { chase: 0, turn: 0.2 + 0.4 * heat, ink: TRAIL_INK, tint: 1, speed: 0.4 + 0.6 * heat });
      }
    }
  };
  // How far, in cells, the stage-change front runs ahead of its radius at a cell: each short arc of the edge re-rolls
  // its lead every tick, plus per-cell grit, so the edge crawls outward evenly instead of growing as a clean circle.
  function floodLead(flood, x, y) {
    var arc = Math.floor(Math.atan2(y - MID_Y, x - MID_X) * Math.max(1, flood.r) / FLOOD_ARC);
    return FLOOD_ROUGH * (0.6 * cellNoise(arc, Math.round(flood.r / FLOOD_SPEED), flood.salt) + 0.4 * cellNoise(x, y, flood.salt));
  }
  // Advances the chase one tick and writes its ink into levels and its tint into flash, for draw().
  function chaseTick(stage, rng, levels, flash, current) {
    var pattern = CHASE_PATTERNS[stage], i;
    chase.heads = [];
    if (chase.stage !== stage) {
      chase.stage = stage;
      chase.t = 0;
      chase.tint.fill(0);
      chase.center = { ink: 0, tint: 0 };
      chase.state = pattern.init(rng);
      chase.flood = reduceMotion ? null : { r: -1, salt:Math.floor(rng() * 65536), crossed: new Uint8Array(CELLS) };
    }
    // Without motion there is no flood to wipe with, so a wiping stage starts from a clear field.
    if (chase.t === 0 && pattern.wipe && !chase.flood) chase.ink.fill(0);
    for (i = 0; i < CELLS; i++) {
      chase.ink[i] = chase.ink[i] * pattern.decay < 0.06 ? 0 : chase.ink[i] * pattern.decay;
      chase.tint[i] = chase.ink[i] ? chase.tint[i] * pattern.tintDecay : 0;
      chase.ring[i] = 0;
    }
    if (chase.flood) {
      // The front lights each cell once, for that tick only, as it crosses.
      chase.flood.r += FLOOD_SPEED;
      for (i = 0; i < CELLS; i++) {
        var x = i % GRID, y = Math.floor(i / GRID);
        if (chase.flood.crossed[i] || distance(x, y) - floodLead(chase.flood, x, y) > chase.flood.r) continue;
        chase.flood.crossed[i] = 1;
        chase.ring[i] = 0.35;
        if (pattern.wipe) chase.ink[i] = 0;
        else if (chase.ink[i] > 0) chase.tint[i] = 1;
      }
      if (chase.flood.r > CENTER * 1.5) chase.flood = null;
    }
    pattern.step(chase.state, rng, chase.t++, current);
    // An unlit cell never shows tint; the palette would otherwise draw zero ink at full tint.
    for (i = 0; i < CELLS; i++) {
      var ringWins = chase.ring[i] > chase.ink[i];
      levels[i] = ringWins ? chase.ring[i] : chase.ink[i];
      flash[i] = ringWins ? 1 : chase.ink[i] ? Math.min(1, chase.tint[i]) : 0;
    }
    chase.heads.forEach(function (head) {
      var cell = head.y * GRID + head.x;
      levels[cell] = Math.max(levels[cell], head.ink);
      flash[cell] = Math.max(flash[cell], head.tint);
    });
    if (chase.center.ink > 0) {
      levels[MID_Y * GRID + MID_X] = chase.center.ink;
      flash[MID_Y * GRID + MID_X] = chase.center.tint;
    }
  }

  function stateOf(status) {
    if (status.error_age !== null) return status.error_age < ALARM_S ? 'alarm' : 'beacon';
    if (status.waiting) return 'waiting';
    if (status.busy) return 'busy';
    if (status.success_age !== null && status.success_age !== undefined && !status.closed) return 'success';
    if (status.starting) return 'starting';
    if (status.closed) return 'sleep';
    return status.rate > 0 ? 'live' : 'idle';
  }
  function describe(status, state) {
    if (state === 'alarm' || state === 'beacon') return 'error ' + Math.round(status.error_age) + 's';
    if (state === 'live') return 'live ' + status.rate + '/m';
    if (state === 'waiting') return 'needs input';
    if (state === 'success') return 'done';
    return state;
  }

  var field = new Float32Array(CELLS);
  var shownLevels = new Int16Array(CELLS);
  var status = null, ticks = 0, dirty = true;
  var focus = { state: null };
  var STYLES = { lines: 'line-work', tiles: 'glyph tiles', chase: 'glyph chase' }, STYLE_ORDER = ['lines', 'tiles', 'chase'], LABEL_HOLD_TICKS = 15;
  var chaseFlash = new Float32Array(CELLS);
  var style = 'lines', labelHold = 0;

  function showLabel() {
    if (ticks < labelHold) return;
    label.textContent = status ? describe(status, focus.state) : 'starting';
  }
  function show(state) {
    if (state === focus.state) return;
    var seed = hash(SEED_NAME);
    var rng = mulberry32(seed + SEVERITY.indexOf(state) * 7919);
    focus = { state: state, rng: rng, pattern: PATTERNS[state], data: PATTERNS[state].init(rng, seed), tileTicks: 0, memory: { rng: rng } };
    showLabel();
  }
  // Switches the drawing style and starts the current stage over from a blank field.
  function setStyle(next) {
    if (!STYLES[next]) next = 'lines';
    style = next;
    [morph.ink, morph.target, morph.flash, morph.ghost, field, chaseFlash].forEach(function (values) { values.fill(0); });
    morph.due.fill(-1);
    resetChase();
    shownLevels.fill(-1);
    focus = { state: null };
    if (view) view.tileSignature = null;
    dirty = true;
  }
  function switchStyle() {
    var next = STYLE_ORDER[(STYLE_ORDER.indexOf(style) + 1) % STYLE_ORDER.length];
    setStyle(next);
    label.textContent = STYLES[next];
    labelHold = ticks + LABEL_HOLD_TICKS;
    if (api() && api().set_style) api().set_style(next);
  }

  // Renders hard-edged square LEDs straight into ImageData; the tile background shows through.
  var view = null;
  function hexToRgb(color) {
    var value = color.trim();
    var rgb = value.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (rgb) return [+rgb[1], +rgb[2], +rgb[3]];
    value = value.replace('#', '');
    if (value.length === 3) value = value.replace(/./g, '$&$&');
    var number = parseInt(value.slice(0, 6), 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
  }
  function mixRgb(from, to, amount) {
    return [0, 1, 2].map(function (channel) { return Math.round(from[channel] + (to[channel] - from[channel]) * amount); });
  }
  // A palette indexed level * FLASH_STEPS + step: each ink level's color, blended toward the tint by flash step.
  function shadeTable(inkAt, tint) {
    var table = [];
    for (var level = 0; level < LEVELS; level++) {
      var base = inkAt(level);
      for (var step = 0; step < FLASH_STEPS; step++) table.push(mixRgb(base, tint, step / (FLASH_STEPS - 1)));
    }
    return table;
  }
  // Resolves a color token, color-mix values included, to rgb by painting it into one canvas pixel.
  var swatch = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function tokenRgb(token) {
    var probe = document.createElement('span');
    probe.style.color = 'var(' + token + ')';
    document.body.appendChild(probe);
    var resolved = getComputedStyle(probe).color;
    probe.remove();
    swatch.clearRect(0, 0, 1, 1);
    swatch.fillStyle = resolved;
    swatch.fillRect(0, 0, 1, 1);
    var pixel = swatch.getImageData(0, 0, 1, 1).data;
    return [pixel[0], pixel[1], pixel[2]];
  }
  function layout() {
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.getBoundingClientRect();
    var width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
    canvas.width = width;
    canvas.height = height;
    var styles = getComputedStyle(document.documentElement);
    var off = hexToRgb(styles.getPropertyValue('--border'));
    var on = hexToRgb(styles.getPropertyValue('--text-bright'));
    var tints = TINT_TOKENS.map(function (token) { return hexToRgb(styles.getPropertyValue(token)); });
    // Whole-pixel pitch and an LED side of matching parity, so every LED is identical and the field centers to the pixel.
    var pitch = Math.max(1, Math.floor(Math.min(width, height) / GRID));
    if ((width - pitch * GRID) % 2 && pitch > 1) pitch--;
    var side = Math.max(1, Math.round(pitch * 0.76));
    if ((pitch - side) % 2) side = side + 1 <= pitch ? side + 1 : side - 1;
    var inset = (pitch - side) / 2;
    var originX = Math.floor((width - pitch * GRID) / 2), originY = Math.floor((height - pitch * GRID) / 2);
    var cornerPx = (parseFloat(getComputedStyle(sprite).borderTopLeftRadius) || 0) * dpr;
    buildMask(Math.max(0, cornerPx / pitch - 0.5));
    var leds = new Array(CELLS);
    for (var i = 0; i < CELLS; i++) {
      if (!mask[i]) continue;
      var ledX = originX + (i % GRID) * pitch + inset, ledY = originY + Math.floor(i / GRID) * pitch + inset;
      var pixels = [];
      for (var ly = ledY; ly < ledY + side; ly++) {
        for (var lx = ledX; lx < ledX + side; lx++) {
          if (lx >= 0 && ly >= 0 && lx < width && ly < height) pixels.push((ly * width + lx) * 4);
        }
      }
      leds[i] = Int32Array.from(pixels);
    }
    // One palette per tint: grey ink levels, each blended toward the tint by flash step.
    var palettes = {};
    TINT_TOKENS.forEach(function (token, index) {
      palettes[token] = shadeTable(function (level) { return mixRgb(off, on, level / (LEVELS - 1)); }, tints[index]);
    });
    // Chase trails in live-tinted stages: lit levels climb the magnitude ramp instead of the grey scale.
    var ramp = [1, 2, 3, 4].map(function (stop) { return tokenRgb('--ramp-' + stop); });
    var rampPalette = shadeTable(function (level) {
      if (!level) return off;
      var along = (level - 1) / (LEVELS - 2) * (ramp.length - 1), low = Math.min(ramp.length - 2, Math.floor(along));
      return mixRgb(ramp[low], ramp[low + 1], along - low);
    }, tints[0]);
    var bridge = api();
    if (bridge && bridge.set_tile_region) bridge.set_tile_region(cornerPx);
    var tintRgb = {};
    TINT_TOKENS.forEach(function (token, index) { tintRgb[token] = tints[index]; });
    view = {
      base: new Uint8ClampedArray(width * height * 4), leds: leds, palettes: palettes, rampPalette: rampPalette, tint: null, image: ctx.createImageData(width, height),
      width: width, height: height, off: off, tints: tintRgb, knock: rgbText(hexToRgb(styles.getPropertyValue('--bg-raised'))),
      tileRadius: (parseFloat(styles.getPropertyValue('--radius')) || 0) * dpr, tileSignature: null
    };
    shownLevels.fill(-1);
    dirty = true;
  }
  function draw() {
    if (!view) return;
    var token = TINTS[focus.state] || '--live';
    if (token !== view.tint) { view.tint = token; dirty = true; }
    // Without motion there is no flash, so a tinted stage holds its color on the inked cells instead.
    var held = reduceMotion && token !== '--live';
    for (var i = 0; i < CELLS; i++) {
      if (!mask[i]) continue;
      var level = Math.max(0, Math.min(LEVELS - 1, Math.round(field[i] * (LEVELS - 1))));
      var flash = style === 'chase' ? chaseFlash[i] : morph.flash[i];
      var step = held && level > 0 ? FLASH_STEPS - 1 : Math.round(flash * (FLASH_STEPS - 1));
      var shade = level * FLASH_STEPS + step;
      if (shade !== shownLevels[i]) { shownLevels[i] = shade; dirty = true; }
    }
    if (!dirty) return;
    dirty = false;
    var data = view.image.data;
    data.set(view.base);
    var palette = style === 'chase' && view.tint === '--live' ? view.rampPalette : view.palettes[view.tint];
    for (var c = 0; c < CELLS; c++) {
      var pixels = view.leds[c];
      if (!pixels) continue;
      var color = palette[shownLevels[c]];
      for (var k = 0; k < pixels.length; k++) {
        var offset = pixels[k];
        data[offset] = color[0]; data[offset + 1] = color[1]; data[offset + 2] = color[2]; data[offset + 3] = 255;
      }
    }
    ctx.putImageData(view.image, 0, 0);
  }

  function rgbText(rgb) { return 'rgb(' + rgb.join(',') + ')'; }
  // Blend of the off color toward a tint by ink in [0, 1].
  function inkColor(tint, ink) {
    return rgbText([0, 1, 2].map(function (channel) { return Math.round(view.off[channel] + (tint[channel] - view.off[channel]) * ink); }));
  }
  // Draws the tile field centered in the canvas; skips the frame when nothing changed.
  function drawTiles(tiles) {
    if (!view) return;
    var signature = tiles.map(function (tile) { return tile.mark + tile.tint + tile.ink.toFixed(2); }).join();
    if (!dirty && signature === view.tileSignature) return;
    dirty = false;
    view.tileSignature = signature;
    // Gutter and corner radius shrink with the tile count so denser grids keep their proportions.
    var size = Math.min(view.width, view.height), margin = Math.round(size * 0.09), gutter = Math.max(1, Math.round(size * 0.175 / TILE_GRID));
    var side = (size - margin * 2 - gutter * (TILE_GRID - 1)) / TILE_GRID, radius = Math.min(view.tileRadius, side * 0.25);
    var originX = (view.width - size) / 2 + margin, originY = (view.height - size) / 2 + margin;
    var inset = side * 0.07, scale = (side - inset * 2) / 24;
    ctx.clearRect(0, 0, view.width, view.height);
    ctx.lineCap = 'round';
    tiles.forEach(function (tile, i) {
      var x = originX + (i % TILE_GRID) * (side + gutter), y = originY + Math.floor(i / TILE_GRID) * (side + gutter);
      ctx.fillStyle = tile.mark === MARK_NONE ? rgbText(view.off) : inkColor(view.tints[tile.tint], tile.ink);
      ctx.beginPath();
      ctx.roundRect(x, y, side, side, radius);
      ctx.fill();
      if (tile.mark === MARK_NONE) return;
      ctx.strokeStyle = view.knock;
      ctx.lineWidth = Math.max(1.5, 3 * scale);
      ctx.beginPath();
      MARK_SEGMENTS[tile.mark].forEach(function (segment) {
        ctx.moveTo(x + inset + segment[0] * scale, y + inset + segment[1] * scale);
        ctx.lineTo(x + inset + segment[2] * scale, y + inset + segment[3] * scale);
      });
      ctx.stroke();
    });
  }

  function tick() {
    if (!document.hidden) {
      var tiles = null;
      // Until the first status arrives the app is still coming up, so the sprite shows the starting stage.
      show(status ? stateOf(status) : 'starting');
      if (style === 'tiles') tiles = TILE_PATTERNS[focus.state](focus.tileTicks++, focus.memory, status);
      else if (style === 'chase') chaseTick(focus.state, focus.rng, field, chaseFlash, status);
      else {
        focus.pattern.step(focus.data, focus.rng, status);
        advance(field);
      }
      if (ticks % 10 === 0) showLabel();
      ticks++;
      if (style === 'tiles') drawTiles(tiles);
      else draw();
    }
    setTimeout(tick, reduceMotion ? REDUCED_TICK_MS : TICK_MS);
  }

  function pollStatus() {
    api().get_status().then(function (next) { status = next; })
      .catch(function () { status = null; })
      .then(function () { setTimeout(pollStatus, POLL_MS); });
  }

  // Semantic colors, matching the chat window: light mode's fixed set, a preset's own, or the dark defaults.
  var LIGHT_SEMANTICS = { success: '#007a00', warning: '#b35900', error: '#cc0000' };
  var DARK_SEMANTICS = { success: '#00ff41', warning: '#ffb000', error: '#ff3333' };

  // Theme: the accent drives --live, the semantics drive the stage tints; light mode switches the whole ink scale.
  function applySpriteTheme(palette) {
    var root = document.documentElement, light = !!(palette && palette.lightMode);
    root.classList.toggle('a11y-bw-theme', light);
    ['accent', 'warm', 'cool', 'comp'].forEach(function (name) {
      if (palette && palette[name] && !light) root.style.setProperty('--' + name, palette[name]);
      else root.style.removeProperty('--' + name);
    });
    [0, 1, 2, 3, 4].forEach(function (stop) {
      if (palette && palette.ramp && !light) root.style.setProperty('--ramp-' + stop, palette.ramp[stop]);
      else root.style.removeProperty('--ramp-' + stop);
    });
    var semantics = light ? LIGHT_SEMANTICS : (palette && palette.semantics) || DARK_SEMANTICS;
    ['success', 'warning', 'error'].forEach(function (name) {
      root.style.setProperty('--' + name, semantics[name] || DARK_SEMANTICS[name]);
    });
    layout();
  }
  window.applySpriteTheme = applySpriteTheme;

  // Move: Python tracks the cursor in physical pixels, so the drag holds across monitors with different scaling.
  var gesture = null, pending = false;
  sprite.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || !api()) return;
    e.preventDefault();
    sprite.setPointerCapture(e.pointerId);
    gesture = { sx: e.screenX, sy: e.screenY, moved: false };
    api().begin_drag();
  });
  sprite.addEventListener('pointermove', function (e) {
    var g = gesture;
    if (!g) return;
    var dx = e.screenX - g.sx, dy = e.screenY - g.sy;
    if (!g.moved && dx * dx + dy * dy < 9) return;
    g.moved = true;
    if (pending) return;
    pending = true;
    api().drag_to().then(function () { pending = false; }, function () { pending = false; });
  });
  // Two taps without a drag inside DOUBLE_TAP_MS switch the style.
  var DOUBLE_TAP_MS = 400, lastTap = 0;
  function endGesture(tapped) {
    var g = gesture;
    gesture = null;
    if (g && api()) api().end_drag(g.moved);
    if (!g || g.moved || !tapped) return;
    var now = Date.now();
    if (now - lastTap < DOUBLE_TAP_MS) { lastTap = 0; switchStyle(); } else lastTap = now;
  }
  sprite.addEventListener('pointerup', function () { endGesture(true); });
  sprite.addEventListener('pointercancel', function () { endGesture(false); });
  sprite.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  window.addEventListener('pywebviewready', function () {
    api().get_accent().then(applySpriteTheme).catch(layout);
    if (api().get_style) api().get_style().then(function (saved) { setStyle(saved && saved.style); });
    pollStatus();
  });
  window.addEventListener('resize', layout);
  layout();
  tick();
})();
