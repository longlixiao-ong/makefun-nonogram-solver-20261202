// Nonogram solver: exact line solving (DP over block placements) to a fixed
// point, full probing (try each unknown cell both ways; a contradiction
// forces the other value), then depth-first search with propagation.
// Deterministic: fixed iteration order everywhere, no clock, no randomness.
// Work is budgeted by counters, never by wall time, so two runs produce
// identical bytes.
//
// Usage: node main.ts  (reads /input/<id>/puzzle.txt, writes
// /output/<id>/solution.txt). MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// override the directories, as in the kit's starter.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

// Work budgets (deterministic counters, never the clock).
const NODE_BUDGET_TOTAL = 30000; // DFS nodes over the whole set
const NODE_BUDGET_PER_PUZZLE = 3000;
const PROBE_BUDGET_TOTAL = 120000; // probe propagations over the whole set
const PROBE_BUDGET_PER_PUZZLE = 20000;

let nodesUsed = 0;
let probesUsed = 0;

/** Parse puzzle.txt: "W H", then H row clues, then W column clues; "0" = no blocks. */
function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (s) => {
    const t = (s ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let r = 0; r < h; r++) rows.push(clue(lines[1 + r]));
  for (let c = 0; c < w; c++) cols.push(clue(lines[1 + h + c]));
  return { w, h, rows, cols };
}

/** Scratch buffers reused by every line solve of one puzzle (single threaded). */
function makeScratch(maxN, maxK) {
  const W = maxN + 1;
  const S = (maxK + 1) * W;
  return {
    W,
    bad: new Int32Array(maxN + 1),
    prefB: new Uint8Array(S),
    prefA: new Uint8Array(S),
    suff: new Uint8Array(S),
    diff: new Int32Array(maxN + 1),
    forced: new Int8Array(maxN),
    line: new Int8Array(maxN),
  };
}

/**
 * Solve one line exactly: given its clue and the known cells (-1/0/1),
 * return { ok, forced } where forced[i] is -1/0/1. A cell is forced filled
 * when no valid placement leaves it empty, forced empty when no valid
 * placement fills it. `forced` is scratch: copy it out before the next call.
 */
function solveLine(sc, clue, known, n) {
  const k = clue.length;
  const W = sc.W;
  const bad = sc.bad;
  const prefB = sc.prefB;
  const prefA = sc.prefA;
  const suff = sc.suff;
  const diff = sc.diff;
  const forced = sc.forced;
  for (let i = 0; i < n; i++) bad[i + 1] = bad[i] + (known[i] === EMPTY ? 1 : 0);
  const fillable = (s, e) => bad[e] - bad[s] === 0;

  prefB[0] = 1;
  prefA[0] = 1;
  for (let j = 1; j <= n; j++) {
    const free = known[j - 1] !== FILLED ? 1 : 0;
    prefB[j] = prefB[j - 1] & free;
    prefA[j] = prefA[j - 1] & free;
  }
  for (let i = 1; i <= k; i++) {
    const b = clue[i - 1];
    const row = i * W;
    const prev = (i - 1) * W;
    for (let j = 1; j <= n; j++) {
      let vB = (known[j - 1] !== FILLED ? 1 : 0) & prefB[row + j - 1];
      if (j >= b && fillable(j - b, j)) {
        if (j - b === 0) vB |= prefB[prev];
        else if (known[j - b - 1] !== FILLED) vB |= prefB[prev + j - b - 1];
      }
      prefB[row + j] = vB;
      let vA = 0;
      if (known[j - 1] !== FILLED) {
        vA = prefA[row + j - 1];
        if (j - 1 >= b && fillable(j - 1 - b, j - 1)) {
          if (j - 1 - b === 0) vA |= prefA[prev];
          else vA |= prefA[prev + j - 1 - b];
        }
      }
      prefA[row + j] = vA;
    }
  }
  const kRow = k * W;
  suff[kRow + n] = 1;
  for (let j = n - 1; j >= 0; j--) {
    suff[kRow + j] = (known[j] !== FILLED ? 1 : 0) & suff[kRow + j + 1];
  }
  for (let i = k - 1; i >= 0; i--) {
    const b = clue[i];
    const row = i * W;
    const next = (i + 1) * W;
    for (let j = n; j >= 0; j--) {
      let v = j < n ? ((known[j] !== FILLED ? 1 : 0) & suff[row + j + 1]) : 0;
      if (j + b <= n && fillable(j, j + b)) {
        if (j + b >= n) v |= suff[next + n];
        else if (known[j + b] !== FILLED) v |= suff[next + j + b + 1];
      }
      suff[row + j] = v;
    }
  }

  if (suff[0] !== 1) return { ok: false, forced: null };

  for (let i = 0; i <= n; i++) diff[i] = 0;
  for (let i = 0; i < k; i++) {
    const b = clue[i];
    const row = i * W;
    const next = (i + 1) * W;
    for (let s = 0; s + b <= n; s++) {
      if (prefA[row + s] !== 1) continue;
      if (!fillable(s, s + b)) continue;
      if (s + b >= n) {
        if (suff[next + n] !== 1) continue;
      } else {
        if (known[s + b] === FILLED) continue;
        if (suff[next + s + b + 1] !== 1) continue;
      }
      diff[s]++;
      diff[s + b]--;
    }
  }
  for (let i = 0; i < n; i++) forced[i] = UNKNOWN;
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += diff[c];
    const canFill = run > 0;
    let canEmpty = false;
    if (known[c] !== FILLED) {
      for (let i = 0; i <= k; i++) {
        if (prefB[i * W + c] === 1 && suff[i * W + c + 1] === 1) { canEmpty = true; break; }
      }
    }
    if (!canFill && !canEmpty) return { ok: false, forced: null };
    if (known[c] === FILLED && !canFill) return { ok: false, forced: null };
    if (known[c] === EMPTY && !canEmpty) return { ok: false, forced: null };
    if (!canEmpty) forced[c] = FILLED;
    else if (!canFill) forced[c] = EMPTY;
  }
  return { ok: true, forced };
}

/**
 * Propagate line solving to a fixed point. Mutates grid. `seeds` is the list
 * of line indices to start from (null = all lines). A line only needs
 * re-solving when one of its cells changed, so seeding just the changed
 * row/column keeps a search step cheap. Returns 'solved', 'stuck' or 'dead'.
 */
function propagate(sc, grid, w, h, rows, cols, seeds) {
  const totalLines = h + w;
  const queue = new Int32Array(w * h + totalLines + 16);
  const inQueue = new Uint8Array(totalLines);
  let qh = 0;
  let qt = 0;
  const enqueue = (li) => { if (!inQueue[li]) { inQueue[li] = 1; queue[qt++] = li; } };
  if (seeds) {
    for (const li of seeds) enqueue(li);
  } else {
    for (let li = 0; li < totalLines; li++) enqueue(li);
  }
  const line = sc.line;
  while (qh < qt) {
    const li = queue[qh++];
    inQueue[li] = 0;
    const isRow = li < h;
    const clue = isRow ? rows[li] : cols[li - h];
    const n = isRow ? w : h;
    let unknowns = 0;
    for (let i = 0; i < n; i++) {
      const v = isRow ? grid[li * w + i] : grid[i * w + (li - h)];
      line[i] = v;
      if (v === UNKNOWN) unknowns++;
    }
    const { ok, forced } = solveLine(sc, clue, line, n);
    if (!ok) return 'dead';
    if (unknowns === 0) continue;
    for (let i = 0; i < n; i++) {
      if (forced[i] === UNKNOWN || line[i] !== UNKNOWN) continue;
      if (isRow) {
        grid[li * w + i] = forced[i];
        enqueue(h + i);
      } else {
        grid[i * w + (li - h)] = forced[i];
        enqueue(i);
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return 'solved';
}

/**
 * Full probing: for every unknown cell, try both values with propagation;
 * a value that dies forces the other one. Repeats until a full pass forces
 * nothing. Returns 'solved', 'stuck' or 'dead'. Budgeted by probe count.
 */
function probe(sc, grid, w, h, rows, cols, budget) {
  for (;;) {
    let progress = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (probesUsed >= PROBE_BUDGET_TOTAL || budget.left <= 0) return 'stuck';
      const r = (cell / w) | 0;
      const c = cell - r * w;
      const seeds = [r, h + c];
      let forcedVal = -1;
      for (const value of [FILLED, EMPTY]) {
        const trial = new Int8Array(grid);
        trial[cell] = value;
        probesUsed++;
        budget.left--;
        const st = propagate(sc, trial, w, h, rows, cols, seeds);
        if (st === 'dead') { forcedVal = value === FILLED ? EMPTY : FILLED; break; }
        if (st === 'solved') {
          grid.set(trial);
          return 'solved';
        }
      }
      if (forcedVal >= 0) {
        grid[cell] = forcedVal;
        const st = propagate(sc, grid, w, h, rows, cols, seeds);
        if (st === 'dead') return 'dead';
        if (st === 'solved') return 'solved';
        progress = true;
      }
    }
    if (!progress) {
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
      return 'solved';
    }
  }
}

/** First unknown cell, row-major order. */
function pickCell(grid) {
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return i;
  return -1;
}

/** Depth-first search with propagation. Stack entries carry the lines to
 *  seed propagation with (null = all lines, for the root). Returns a solved
 *  grid, or null when the budget runs out. */
function search(sc, grid, w, h, rows, cols, budget, probeBudget) {
  const stack = [[grid, null]];
  while (stack.length > 0) {
    if (nodesUsed >= NODE_BUDGET_TOTAL || budget.left <= 0) return null;
    const [g, seeds] = stack.pop();
    nodesUsed++;
    budget.left--;
    const status = propagate(sc, g, w, h, rows, cols, seeds);
    if (status === 'solved') return g;
    if (status === 'dead') continue;
    const pst = probe(sc, g, w, h, rows, cols, probeBudget);
    if (pst === 'solved') return g;
    if (pst === 'dead') continue;
    const cell = pickCell(g);
    if (cell < 0) continue;
    const r = (cell / w) | 0;
    const c = cell - r * w;
    // Try filled first: planted density is above one half.
    for (const value of [FILLED, EMPTY]) {
      const next = new Int8Array(g);
      next[cell] = value;
      stack.push([next, [r, h + c]]);
    }
  }
  return null;
}

function solvePuzzle(puzzle) {
  const { w, h, rows, cols } = puzzle;
  let maxK = 0;
  for (const c of rows) maxK = Math.max(maxK, c.length);
  for (const c of cols) maxK = Math.max(maxK, c.length);
  const sc = makeScratch(Math.max(w, h), maxK);
  const grid = new Int8Array(w * h).fill(UNKNOWN);
  // Probing pays off on the small and mid-size tiers (it cracks them) but
  // barely moves the big loose ones, so big puzzles get a small budget and
  // fail fast instead of eating the wall. Budgets are by work, never by clock.
  const big = w * h > 2500;
  const budget = { left: big ? 1000 : NODE_BUDGET_PER_PUZZLE };
  const probeBudget = { left: big ? 3000 : PROBE_BUDGET_PER_PUZZLE };
  const solved = search(sc, grid, w, h, rows, cols, budget, probeBudget);
  const out = solved ?? grid;
  const lines = [];
  for (let r = 0; r < h; r++) {
    let s = '';
    for (let c = 0; c < w; c++) {
      s += out[r * w + c] === FILLED ? '#' : '.';
    }
    lines.push(s);
  }
  return { text: lines.join('\n') + '\n', solved: solved !== null };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
for (const id of ids) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { text, solved } = solvePuzzle(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
  console.error(`${id}: ${puzzle.w}x${puzzle.h} ${solved ? 'solved' : 'UNSOLVED (partial)'} nodes=${nodesUsed} probes=${probesUsed}`);
}
console.error(`total nodes=${nodesUsed} probes=${probesUsed}`);
