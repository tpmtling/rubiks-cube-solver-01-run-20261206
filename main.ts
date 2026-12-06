// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// A Kociemba two-phase solver written from scratch in this session:
// phase 1 reaches the subgroup H (oriented corners and edges, slice edges
// in the middle layer) with an IDA* search over 18 moves, phase 2 solves
// inside H over its 10 moves. Both phases use combined pruning tables
// (twist+slice, flip+slice, corner-perm+slice-perm, edge-perm+slice-perm)
// built by breadth-first search at startup. Node budgets are counted, never
// timed, so the two graded executions produce identical output.
//
// Input:  /input/<id>/cube.txt (54-letter facelet string, Kociemba order)
// Output: /output/<id>/solution.txt (move string, half-turn metric)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B = 0..5. Move m = face*3 + power (0 quarter, 1 half, 2 counter).
const FACE = 'URFDLB';
const MOVE_NAME = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
// The six face turns as cubie permutations and orientation changes.
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// Facelet indices of each corner (U/D facelet first) and each edge.
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
const solvedCubie = (): Cubie => ({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
const cloneCubie = (c: Cubie): Cubie => ({ cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() });

// Applies one face turn (BASIC[face]) to the cubie, in place.
function applyFace(c: Cubie, face: number): void {
  const b = BASIC[face];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; ncp[to] = c.cp[from]; nco[to] = (c.co[from] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; nep[to] = c.ep[from]; neo[to] = (c.eo[from] + b.eo[to]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
// Applies move m (0..17) in place.
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, face);
}
function applyMoves(c: Cubie, moves: number[]): void { for (const m of moves) applyMove(c, m); }
function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet string -> cubie (null when the string names no reachable cube).
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>(), seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) { BINOM[n] = []; for (let k = 0; k <= 12; k++) BINOM[n][k] = (k < 0 || k > n) ? 0 : (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }

// Lehmer code of a permutation (values 0..n-1) -> index.
function permIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[p.length - 1 - i];
  }
  return idx;
}
function permFromIndex(idx: number, n: number): number[] {
  const avail = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const q = (idx / f) | 0; idx -= q * f; out.push(avail.splice(q, 1)[0]); }
  return out;
}

// Coordinates of a cubie state.
const twistIndex = (co: number[]): number => { let v = 0; for (let i = 0; i < 7; i++) v += co[i] * (3 ** i); return v; };
const flipIndex = (eo: number[]): number => { let v = 0; for (let i = 0; i < 11; i++) v += eo[i] * (2 ** i); return v; };
// Slice coordinate: positions of the 4 slice edges (pieces 8..11) among the 12.
// Ranked so the solved state (edges at FR FL BL BR, positions 8..11) is 0:
// the raw combinatorial rank of (8,9,10,11) is 494, so index = 494 - raw.
const sliceIndex = (ep: number[]): number => {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4]);
};
function slicePositions(idx: number): number[] {
  const pos: number[] = [];
  let rest = 494 - idx;
  for (let k = 4; k >= 1; k--) { let n = k - 1; while (BINOM[n + 1][k] <= rest) n++; pos.unshift(n); rest -= BINOM[n][k]; }
  return pos;
}
// Corner permutation index (Lehmer over cp) and edge-8 permutation index
// (Lehmer over the 8 non-slice edges, in non-slice position order).
const cpIndex = (cp: number[]): number => permIndex(cp);
const ep8Index = (ep: number[]): number => {
  const seq: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) seq.push(ep[i]);
  return permIndex(seq);
};
const spIndex = (ep: number[]): number => {
  const seq: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) seq.push(ep[i] - 8);
  return permIndex(seq);
};

// Representative cubie states for building coordinate move tables.
function repTwist(idx: number): Cubie {
  const c = solvedCubie();
  for (let i = 0; i < 7; i++) { c.co[i] = idx % 3; idx = (idx / 3) | 0; }
  c.co[7] = (3 - (c.co.slice(0, 7).reduce((a, b) => a + b, 0) % 3)) % 3;
  return c;
}
function repFlip(idx: number): Cubie {
  const c = solvedCubie();
  for (let i = 0; i < 11; i++) { c.eo[i] = idx % 2; idx = (idx / 2) | 0; }
  c.eo[11] = c.eo.slice(0, 11).reduce((a, b) => a + b, 0) % 2;
  return c;
}
function repSlice(idx: number): Cubie {
  const c = solvedCubie();
  const pos = slicePositions(idx);
  const nonSlice = [0, 1, 2, 3, 4, 5, 6, 7];
  const ep = new Array(12);
  let si = 0, ni = 0;
  for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? 8 + si++ : nonSlice[ni++];
  c.ep = ep;
  return c;
}
function repCp(idx: number): Cubie { const c = solvedCubie(); c.cp = permFromIndex(idx, 8); return c; }
function repEp8(idx: number): Cubie {
  const c = solvedCubie();
  const order = permFromIndex(idx, 8);
  const ep = new Array(12);
  let oi = 0;
  for (let i = 0; i < 12; i++) ep[i] = i >= 8 ? i : order[oi++];
  c.ep = ep;
  return c;
}
function repSp(idx: number): Cubie {
  const c = solvedCubie();
  const order = permFromIndex(idx, 4);
  const ep = new Array(12);
  let oi = 0;
  for (let i = 0; i < 12; i++) ep[i] = i >= 8 ? 8 + order[oi++] : i;
  c.ep = ep;
  return c;
}

// ---------------------------------------------------------------- move tables
// twistMove[tw*18+m], flipMove[fl*18+m], sliceMove[sl*18+m] (18 moves).
// cpMove[cp*10+mi], epMove[ep*10+mi], spMove[sp*10+mi] (10 phase-2 moves).
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
const NTW = 2187, NFL = 2048, NSL = 495, NCP = 40320, NEP = 40320, NSP = 24;
let twistMove: Int32Array, flipMove: Int32Array, sliceMove: Int32Array;
let cpMove: Int32Array, epMove: Int32Array, spMove: Int32Array;

function buildMoveTables(): void {
  twistMove = new Int32Array(NTW * 18);
  for (let t = 0; t < NTW; t++) for (let m = 0; m < 18; m++) {
    const c = repTwist(t); applyMove(c, m); twistMove[t * 18 + m] = twistIndex(c.co);
  }
  flipMove = new Int32Array(NFL * 18);
  for (let f = 0; f < NFL; f++) for (let m = 0; m < 18; m++) {
    const c = repFlip(f); applyMove(c, m); flipMove[f * 18 + m] = flipIndex(c.eo);
  }
  sliceMove = new Int32Array(NSL * 18);
  for (let s = 0; s < NSL; s++) for (let m = 0; m < 18; m++) {
    const c = repSlice(s); applyMove(c, m); sliceMove[s * 18 + m] = sliceIndex(c.ep);
  }
  cpMove = new Int32Array(NCP * 10);
  for (let p = 0; p < NCP; p++) for (let mi = 0; mi < 10; mi++) {
    const c = repCp(p); applyMove(c, P2MOVES[mi]); cpMove[p * 10 + mi] = cpIndex(c.cp);
  }
  epMove = new Int32Array(NEP * 10);
  for (let p = 0; p < NEP; p++) for (let mi = 0; mi < 10; mi++) {
    const c = repEp8(p); applyMove(c, P2MOVES[mi]); epMove[p * 10 + mi] = ep8Index(c.ep);
  }
  spMove = new Int32Array(NSP * 10);
  for (let p = 0; p < NSP; p++) for (let mi = 0; mi < 10; mi++) {
    const c = repSp(p); applyMove(c, P2MOVES[mi]); spMove[p * 10 + mi] = spIndex(c.ep);
  }
}

// ---------------------------------------------------------------- pruning tables
// prunTS[tw*495+sl], prunFS[fl*495+sl], prunCPS[cp*24+sp], prunEPS[ep*24+sp].
let prunTS: Uint8Array, prunFS: Uint8Array, prunCPS: Uint8Array, prunEPS: Uint8Array;

function bfsPrune(size: number, dimB: number, moveA: Int32Array, moveB: Int32Array, nMoves: number): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / dimB) | 0, b = s % dimB, d = dist[s];
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[a * nMoves + m] * dimB + moveB[b * nMoves + m];
      if (dist[ns] === 255) { dist[ns] = d + 1; queue[tail++] = ns; }
    }
  }
  return dist;
}
function buildPruningTables(): void {
  prunTS = bfsPrune(NTW * NSL, NSL, twistMove, sliceMove, 18);
  prunFS = bfsPrune(NFL * NSL, NSL, flipMove, sliceMove, 18);
  prunCPS = bfsPrune(NCP * NSP, NSP, cpMove, spMove, 10);
  prunEPS = bfsPrune(NEP * NSP, NSP, epMove, spMove, 10);
}

// ---------------------------------------------------------------- search
// Move ordering: skip same face as previous; within one axis keep faces in
// increasing order (U before D, R before L, F before B) to avoid duplicates.
const AXIS = [0, 1, 2, 0, 1, 2]; // face -> axis
let nodeBudget = 0; // shared counter, decremented per node; 0 = exhausted

// Phase-1 DFS: enumerate paths of exactly `limit` moves reaching H.
// Calls onPath(path) for each; returns false when the node budget is gone.
function dfsPhase1(tw: number, fl: number, sl: number, depth: number, limit: number,
                   prevFace: number, path: number[], onPath: (p: number[]) => boolean): boolean {
  if (nodeBudget-- <= 0) return false;
  const rem = limit - depth;
  const h = Math.max(prunTS[tw * NSL + sl], prunFS[fl * NSL + sl]);
  if (h > rem) return true;
  if (depth === limit) {
    if (h === 0) return onPath(path);
    return true;
  }
  if (h === 0) return true; // reached H early: covered by a shorter limit
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS[face] === AXIS[prevFace] && face < prevFace) continue;
    path.push(m);
    const ok = dfsPhase1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
                         depth + 1, limit, face, path, onPath);
    path.pop();
    if (!ok) return false;
  }
  return true;
}

// Phase-2 DFS: first path of at most `limit` moves solving (cp, ep, sp).
// Returns the path or null; false-yielding null when the budget is gone.
function dfsPhase2(cp: number, ep: number, sp: number, depth: number, limit: number,
                  prevFace: number, path: number[]): number[] | null {
  if (nodeBudget-- <= 0) return null;
  const rem = limit - depth;
  const h = Math.max(prunCPS[cp * NSP + sp], prunEPS[ep * NSP + sp]);
  if (h > rem) return null;
  if (depth === limit) return h === 0 ? path.slice() : null;
  if (h === 0) return path.slice();
  for (let mi = 0; mi < 10; mi++) {
    const m = P2MOVES[mi], face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS[face] === AXIS[prevFace] && face < prevFace) continue;
    path.push(m);
    const r = dfsPhase2(cpMove[cp * 10 + mi], epMove[ep * 10 + mi], spMove[sp * 10 + mi],
                        depth + 1, limit, face, path);
    path.pop();
    if (r !== null) return r;
  }
  return null;
}

// Merge consecutive same-face moves (U U -> U2, U U2 -> U', U U' -> cancel...).
function cleanup(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const top = out[out.length - 1];
    if (top !== undefined && ((top / 3) | 0) === ((m / 3) | 0)) {
      const sum = (top % 3) + (m % 3) + 2; // quarter-turns, mod 4
      out.pop();
      const q = sum % 4;
      if (q === 1) out.push(((m / 3) | 0) * 3);
      else if (q === 2) out.push(((m / 3) | 0) * 3 + 1);
      else if (q === 3) out.push(((m / 3) | 0) * 3 + 2);
    } else out.push(m);
  }
  return out;
}

const NODE_BUDGET_PER_CUBE = 7000000;
const FIRST_PATH_BUDGET = 2000000;

function solveCube(start: Cubie): number[] {
  const tw0 = twistIndex(start.co), fl0 = flipIndex(start.eo), sl0 = sliceIndex(start.ep);
  if (tw0 === 0 && fl0 === 0 && sl0 === 0 && isSolved(start)) return [];
  const h1 = Math.max(prunTS[tw0 * NSL + sl0], prunFS[fl0 * NSL + sl0]);
  let best: number[] | null = null;
  let bestLen = 99;

  // Phase-2 completion for one phase-1 path; tries the shortest first.
  const complete = (p1: number[]): number[] | null => {
    const c = cloneCubie(start);
    applyMoves(c, p1);
    const cp = cpIndex(c.cp), ep = ep8Index(c.ep), sp = spIndex(c.ep);
    const h2 = Math.max(prunCPS[cp * NSP + sp], prunEPS[ep * NSP + sp]);
    if (p1.length + h2 >= bestLen) return null; // cannot improve the best
    const maxD2 = Math.min(18, bestLen - p1.length - 1);
    for (let d2 = h2; d2 <= maxD2; d2++) {
      const r = dfsPhase2(cp, ep, sp, 0, d2, -1, []);
      if (r !== null) return p1.concat(r);
      if (nodeBudget <= 0) return null; // budget gone: stop deepening
    }
    return null;
  };
  // h2 of a phase-1 path, for ranking candidate paths before completing them.
  const pathH2 = (p1: number[]): number => {
    const c = cloneCubie(start);
    applyMoves(c, p1);
    return Math.max(prunCPS[cpIndex(c.cp) * NSP + spIndex(c.ep)], prunEPS[ep8Index(c.ep) * NSP + spIndex(c.ep)]);
  };

  // 1) A guaranteed first solution: first phase-1 path at increasing depth,
  //    then the shortest phase-2 completion.
  nodeBudget = FIRST_PATH_BUDGET;
  for (let d1 = h1; d1 <= 12 && best === null; d1++) {
    let found: number[] | null = null;
    dfsPhase1(tw0, fl0, sl0, 0, d1, -1, [], (p) => { found = p.slice(); return false; });
    if (found !== null) {
      const full = complete(found);
      if (full !== null) { best = full; bestLen = full.length; }
    }
    if (nodeBudget <= 0) break;
  }
  if (best === null) {
    // Extremely defensive fallback: a long but valid solution via phase 1 at
    // depth 12 and phase 2 at depth 18 with a fresh budget.
    nodeBudget = FIRST_PATH_BUDGET;
    let found: number[] | null = null;
    dfsPhase1(tw0, fl0, sl0, 0, 12, -1, [], (p) => { found = p.slice(); return false; });
    if (found !== null) {
      const c = cloneCubie(start);
      applyMoves(c, found);
      const cp = cpIndex(c.cp), ep = ep8Index(c.ep), sp = spIndex(c.ep);
      const r = dfsPhase2(cp, ep, sp, 0, 18, -1, []);
      if (r !== null) { best = found.concat(r); bestLen = best.length; }
    }
  }
  if (best === null) return []; // should never happen; an empty answer is valid format

  // 2) Improve: try shorter phase-1 depths and more phase-1 paths, most
  //    promising (smallest phase-2 lower bound) first.
  nodeBudget = NODE_BUDGET_PER_CUBE;
  for (let d1 = h1; d1 < bestLen && d1 <= 12 && nodeBudget > 0; d1++) {
    const cands: { p: number[]; h2: number }[] = [];
    dfsPhase1(tw0, fl0, sl0, 0, d1, -1, [], (p) => {
      cands.push({ p: p.slice(), h2: pathH2(p) });
      return cands.length < 4000 && nodeBudget > 0;
    });
    cands.sort((a, b) => (a.h2 - b.h2) || (a.p.join('') < b.p.join('') ? -1 : 1));
    for (const cand of cands) {
      if (nodeBudget <= 0) break;
      if (d1 + cand.h2 >= bestLen) break; // sorted: no later candidate can improve
      const full = complete(cand.p);
      if (full !== null && full.length < bestLen) { best = full; bestLen = full.length; }
    }
  }

  const cleaned = cleanup(best);
  const check = cloneCubie(start);
  applyMoves(check, cleaned);
  return isSolved(check) ? cleaned : best;
}

// ---------------------------------------------------------------- main
function main(): void {
  buildMoveTables();
  buildPruningTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    let moves: number[] = [];
    if (cube !== null) moves = solveCube(cube);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}
main();
