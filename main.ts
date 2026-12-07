// cube-solver-dec6 — a real two-phase (Kociemba) Rubik's Cube solver, written
// in-session for make.fun bounty rubiks-cube-solver-01-run-20261206.
// Node 22+, stdlib only, no network, no clock, no environment reads for any
// search decision: the search budgets by node count only, so two runs on the
// same set are byte-identical.
//
// Design (my own implementation of Kociemba's two-phase algorithm):
//  * Cubie model (cp/co/ep/eo) with the 18 face moves; facelet parsing from
//    the Kociemba 54-letter string (faces U,R,F,D,L,B).
//  * Phase 1 reaches the subgroup G1 = <U,D,R2,L2,F2,B2>: coordinates twist
//    (corner orientation, 2187), flip (edge orientation, 2048) and slice
//    (positions of the four UD-slice edges, 495), with BFS pruning tables
//    twist x slice and flip x slice.
//  * Phase 2 works inside G1 with the 10 moves U,U2,U',D,D2,D',R2,L2,F2,B2:
//    coordinates corner permutation (40320), U/D-edge permutation (40320) and
//    slice-edge permutation (24), with BFS pruning tables cp x mp and ep x mp.
//  * Search is iterative-deepening DFS in both phases, with the standard
//    Kociemba move restrictions (no face twice running; opposite faces only
//    in the order U-D, R-L, F-B; a phase-1 solution never ends in a phase-2
//    move). First a solution is found, then the search keeps improving it
//    while the per-cube node budget lasts.
//  * Whole-cube rotation views: the two-phase length varies by orientation,
//    so the identity view is searched first and then a few rotated views,
//    each only counting when it finds a strictly shorter solution.
//  * Whole-run wall budget is the 60 s the rules give for 10 cubes; the node
//    budgets below were sized from local runs to stay well inside it.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- moves
// The six face turns as cubie permutations + orientation changes. Corners
// URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB FR
// FL BL BR (0..11). A move m acts as: newCp[to] = cp[m.cp[to]],
// newCo[to] = (co[m.cp[to]] + m.co[to]) % 3, likewise edges mod 2.

type Move = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const BASIC: Move[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const ID_MOVE: Move = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

/** composeMove(a, b): apply a, then b. */
function composeMove(a: Move, b: Move): Move {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

/** The 18 moves: move face*3+power, power 0 = quarter, 1 = half, 2 = counter-quarter. */
const MV: Move[] = [];
for (let f = 0; f < 6; f++) {
  let acc = ID_MOVE;
  for (let p = 0; p < 3; p++) {
    acc = composeMove(acc, BASIC[f]);
    MV.push(acc);
  }
}

const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const P2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const P2IDX = new Int8Array(18).fill(-1);
for (let k = 0; k < 10; k++) P2IDX[P2[k]] = k;
const IN_P2 = new Uint8Array(18);
for (const m of P2) IN_P2[m] = 1;

// ---------------------------------------------------------------- facelets
// Facelet positions (0-based) of each cubie in the 54-letter string, faces
// U=0..8, R=9..17, F=18..26, D=27..35, L=36..44, B=45..53.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function toFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/** The cube a facelet string names, or null when it names none a cube can be in. */
function parseFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c: Cubie = {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/** Lehmer code of a permutation of 0..n-1. */
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}

function permFromIndex(idx: number, n: number): number[] {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (idx / f) | 0;
    idx -= k * f;
    p[i] = pool.splice(k, 1)[0];
  }
  return p;
}

/** Corner orientation as a base-3 number over co[0..6] (co[7] is determined). */
function twistIndex(co: number[]): number {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function twistFromIndex(v: number): number[] {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = v % 3;
    v = (v / 3) | 0;
    s += co[i];
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}

/** Edge orientation as a base-2 number over eo[0..10] (eo[11] is determined). */
function flipIndex(eo: number[]): number {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function flipFromIndex(v: number): number[] {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (v >> i) & 1;
    s += eo[i];
  }
  eo[11] = s % 2;
  return eo;
}

/** Combination index of the four UD-slice edge positions (0..494). Solved = 494. */
const SLICE_SOLVED = 494;
function slicePosIndex(ep: number[]): number {
  const pos: number[] = [];
  for (let s = 0; s < 12; s++) if (ep[s] >= 8) pos.push(s);
  return cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4);
}
function slicePositions(idx: number): number[] {
  const pos = [0, 0, 0, 0];
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (cnk(p + 1, k + 1) <= idx) p++;
    pos[k] = p;
    idx -= cnk(p, k + 1);
  }
  return pos;
}

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_EP = 40320;
const N_MP = 24;
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

const TWIST_MV = new Uint16Array(N_TWIST * 18);
const FLIP_MV = new Uint16Array(N_FLIP * 18);
const SLICE_MV = new Uint16Array(N_SLICE * 18);
const CP_MV = new Uint16Array(N_CP * 10);
const EP_MV = new Uint16Array(N_EP * 10);
const MP_MV = new Uint8Array(N_MP * 10);

function buildMoveTables(): void {
  for (let t = 0; t < N_TWIST; t++) {
    const co = twistFromIndex(t);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      TWIST_MV[t * 18 + m] = twistIndex(nc);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    const eo = flipFromIndex(f);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      FLIP_MV[f * 18 + m] = flipIndex(ne);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    const pos = slicePositions(s);
    let mask = 0;
    for (const p of pos) mask |= 1 << p;
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      let nm = 0;
      for (let to = 0; to < 12; to++) if (mask & (1 << mv.ep[to])) nm |= 1 << to;
      const np: number[] = [];
      for (let t = 0; t < 12; t++) if (nm & (1 << t)) np.push(t);
      SLICE_MV[s * 18 + m] = cnk(np[0], 1) + cnk(np[1], 2) + cnk(np[2], 3) + cnk(np[3], 4);
    }
  }
  for (let c = 0; c < N_CP; c++) {
    const cp = permFromIndex(c, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2[k]];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[mv.cp[to]];
      CP_MV[c * 10 + k] = permIndex(nc);
    }
  }
  for (let e = 0; e < N_EP; e++) {
    const ep = permFromIndex(e, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2[k]];
      const ne = new Array(8);
      for (let to = 0; to < 8; to++) ne[to] = ep[mv.ep[to]];
      EP_MV[e * 10 + k] = permIndex(ne);
    }
  }
  for (let q = 0; q < N_MP; q++) {
    const arr = permFromIndex(q, 4);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2[k]];
      const na = new Array(4);
      for (let i = 0; i < 4; i++) na[i] = arr[mv.ep[8 + i] - 8];
      MP_MV[q * 10 + k] = permIndex(na);
    }
  }
}

/**
 * BFS distances over a pair of coordinates (a, b), state index a*nB + b.
 * `cols[k]` is the column of moves[k] in the move tables. Unreachable
 * states stay -1 (never a real cube state; the search treats them as 0).
 */
function bfs2(
  nA: number, nB: number,
  mvA: Uint16Array, mvB: Uint16Array | Uint8Array, stride: number,
  moves: number[], cols: number[], startA: number, startB: number,
): Int8Array {
  const size = nA * nB;
  const table = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  const start = startA * nB + startB;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / nB) | 0;
    const b = s - a * nB;
    const d = table[s] + 1;
    const baseA = a * stride;
    const baseB = b * stride;
    for (let k = 0; k < moves.length; k++) {
      const col = cols[k];
      const t = mvA[baseA + col] * nB + mvB[baseB + col];
      if (table[t] === -1) {
        table[t] = d;
        queue[tail++] = t;
      }
    }
  }
  return table;
}

let P1_TWIST: Int8Array;
let P1_FLIP: Int8Array;
let P2_CPMP: Int8Array;
let P2_EPMP: Int8Array;

function initTables(): void {
  buildMoveTables();
  P1_TWIST = bfs2(N_TWIST, N_SLICE, TWIST_MV, SLICE_MV, 18, ALL_MOVES, ALL_MOVES, 0, SLICE_SOLVED);
  P1_FLIP = bfs2(N_FLIP, N_SLICE, FLIP_MV, SLICE_MV, 18, ALL_MOVES, ALL_MOVES, 0, SLICE_SOLVED);
  const cols10 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  P2_CPMP = bfs2(N_CP, N_MP, CP_MV, MP_MV, 10, P2, cols10, 0, 0);
  P2_EPMP = bfs2(N_EP, N_MP, EP_MV, MP_MV, 10, P2, cols10, 0, 0);
}

// ---------------------------------------------------------------- move order
// After a move on face `last`, the next move may not repeat that face, and
// may not use the opposite face when `last` is the second of the pair
// (U before D, R before L, F before B); the opposite order is the same
// sequence with the commuting moves swapped, so nothing is lost.
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last <= 6; last++) {
  const a: number[] = [];
  const b: number[] = [];
  for (let face = 0; face < 6; face++) {
    if (last !== 6 && (face === last || face === last - 3)) continue;
    for (let p = 0; p < 3; p++) a.push(face * 3 + p);
    if (face === 0 || face === 3) {
      for (let p = 0; p < 3; p++) b.push(face * 3 + p);
    } else {
      b.push(face * 3 + 1);
    }
  }
  NEXT1.push(a);
  NEXT2.push(b);
}

// ---------------------------------------------------------------- rotations
// Whole-cube rotations, derived from 3D geometry. A facelet (face, row, col)
// has a 3D position (x: R+, y: U+, z: F+); a rotation is a signed
// permutation matrix with determinant +1. Rotating the cube permutes the
// facelets and relabels the colours so the centres stay standard; solving
// the rotated cube and mapping each move's face back through the inverse
// face permutation solves the original cube. The two-phase length varies
// by orientation, so trying several rotations often finds a shorter
// solution than the identity view alone.

const FACE_NORMAL = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];

function faceletPos(face: number, row: number, col: number): number[] {
  switch (face) {
    case 0: return [col - 1, 1, row - 1]; // U
    case 1: return [1, 1 - row, 1 - col]; // R
    case 2: return [col - 1, 1 - row, 1]; // F
    case 3: return [col - 1, -1, 1 - row]; // D
    case 4: return [-1, 1 - row, col - 1]; // L
    default: return [1 - col, 1 - row, -1]; // B
  }
}

const POS_TO_FACELET = new Map<string, number>();
for (let face = 0; face < 6; face++) {
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      // A facelet is its cubie position plus its outward normal: two
      // stickers of one corner share the position but not the normal.
      POS_TO_FACELET.set(
        faceletPos(face, row, col).join(',') + '|' + FACE_NORMAL[face].join(','),
        face * 9 + row * 3 + col,
      );
    }
  }
}

type Rot = { facePerm: number[]; invFacePerm: number[]; faceletPerm: number[] };

function buildRotations(): Rot[] {
  const out: Rot[] = [];
  // All axis permutations with signs, keeping determinant +1: 24 rotations.
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  for (const px of perms) {
    // Sign of the axis permutation: +1 for even, -1 for odd.
    let inv = 0;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (px[i] > px[j]) inv++;
    const permSign = inv % 2 === 0 ? 1 : -1;
    for (let bits = 0; bits < 8; bits++) {
      const s = [0, 1, 2].map((i) => ((bits >> i) & 1 ? -1 : 1));
      if (permSign * s[0] * s[1] * s[2] !== 1) continue;
      const apply = (v: number[]): number[] => [s[0] * v[px[0]], s[1] * v[px[1]], s[2] * v[px[2]]];
      const faceletPerm = new Array(54);
      for (let i = 0; i < 54; i++) {
        const face = (i / 9) | 0;
        const row = ((i % 9) / 3) | 0;
        const col = i % 3;
        const q = apply(faceletPos(face, row, col));
        const m = apply(FACE_NORMAL[face]);
        const j = POS_TO_FACELET.get(q.join(',') + '|' + m.join(','));
        if (j === undefined) throw new Error('rotation maps a facelet nowhere');
        faceletPerm[i] = j;
      }
      const facePerm = new Array(6);
      for (let f = 0; f < 6; f++) {
        const n = apply(FACE_NORMAL[f]);
        const g = FACE_NORMAL.findIndex((m) => m[0] === n[0] && m[1] === n[1] && m[2] === n[2]);
        if (g < 0) throw new Error('rotation maps a face nowhere');
        facePerm[f] = g;
      }
      const invFacePerm = new Array(6);
      for (let f = 0; f < 6; f++) invFacePerm[facePerm[f]] = f;
      out.push({ facePerm, invFacePerm, faceletPerm });
    }
  }
  if (out.length !== 24) throw new Error(`expected 24 rotations, got ${out.length}`);
  return out;
}

const ALL_ROTATIONS = buildRotations();
/** The 23 non-identity rotations, axis-changing ones first. */
const ROTATIONS = ALL_ROTATIONS.filter(
  (r) => !r.facePerm.every((g, f) => g === f),
).sort((a, b) => {
  const axisA = a.facePerm[0] !== 0 && a.facePerm[0] !== 3 ? 0 : 1;
  const axisB = b.facePerm[0] !== 0 && b.facePerm[0] !== 3 ? 0 : 1;
  return axisA - axisB;
});

/** The cube after a whole-cube rotation, colours relabelled to standard. */
function rotateCube(cube: Cubie, rot: Rot): Cubie | null {
  const s = toFacelets(cube);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    out[rot.faceletPerm[i]] = FACES[rot.facePerm[FACES.indexOf(s[i])]];
  }
  return parseFacelets(out.join(''));
}

/** Map a solution of the rotated cube back to the original cube. */
function unrotateMoves(moves: number[], rot: Rot): number[] {
  return moves.map((m) => rot.invFacePerm[(m / 3) | 0] * 3 + (m % 3));
}

// ---------------------------------------------------------------- search
const S = {
  nodes: 0,
  cap: 0,
  aborted: false,
  firstOnly: false,
  best: null as number[] | null,
  bestLen: 25,
  callBest: null as number[] | null,
  callBestLen: 25,
  path: new Int8Array(64),
  cp0: [] as number[],
  ep0: [] as number[],
};

const scratchCp = new Array(8);
const scratchEp = new Array(12);

function dist1(flip: number, twist: number, slice: number): number {
  const a = P1_FLIP[flip * N_SLICE + slice];
  const b = P1_TWIST[twist * N_SLICE + slice];
  return Math.max(a < 0 ? 0 : a, b < 0 ? 0 : b);
}

function dist2(cp: number, ep: number, mp: number): number {
  const a = P2_CPMP[cp * N_MP + mp];
  const b = P2_EPMP[ep * N_MP + mp];
  return Math.max(a < 0 ? 0 : a, b < 0 ? 0 : b);
}

function phase2(depth: number, togo: number, cp: number, ep: number, mp: number, last: number): boolean {
  if (++S.nodes > S.cap) {
    S.aborted = true;
    return false;
  }
  if (togo === 0) return cp === 0 && ep === 0 && mp === 0;
  if (dist2(cp, ep, mp) > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    const mi = P2IDX[m];
    S.path[depth] = m;
    if (phase2(depth + 1, togo - 1, CP_MV[cp * 10 + mi], EP_MV[ep * 10 + mi], MP_MV[mp * 10 + mi], (m / 3) | 0)) return true;
    if (S.aborted) return false;
  }
  return false;
}

/** A phase-1 solution of length d1 is on the path; try phase 2 after it. */
function startPhase2(d1: number): void {
  const cp = scratchCp;
  const ep = scratchEp;
  for (let i = 0; i < 8; i++) cp[i] = S.cp0[i];
  for (let i = 0; i < 12; i++) ep[i] = S.ep0[i];
  for (let i = 0; i < d1; i++) {
    const m = MV[S.path[i]];
    const ncp = new Array(8);
    const nep = new Array(12);
    for (let to = 0; to < 8; to++) ncp[to] = cp[m.cp[to]];
    for (let to = 0; to < 12; to++) nep[to] = ep[m.ep[to]];
    for (let to = 0; to < 8; to++) cp[to] = ncp[to];
    for (let to = 0; to < 12; to++) ep[to] = nep[to];
  }
  const cpIdx = permIndex(cp);
  const epIdx = permIndex(ep.slice(0, 8));
  const mpIdx = permIndex([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
  const last = d1 === 0 ? 6 : (S.path[d1 - 1] / 3) | 0;
  const d2min = dist2(cpIdx, epIdx, mpIdx);
  for (let d2 = d2min; d1 + d2 < S.bestLen; d2++) {
    if (phase2(d1, d2, cpIdx, epIdx, mpIdx, last)) {
      const sol = Array.from(S.path.subarray(0, d1 + d2));
      S.best = sol;
      S.bestLen = d1 + d2;
      if (d1 + d2 < S.callBestLen) {
        S.callBest = sol;
        S.callBestLen = d1 + d2;
      }
      if (S.firstOnly) S.aborted = true;
      return;
    }
    if (S.aborted) return;
  }
}

function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
  if (++S.nodes > S.cap) {
    S.aborted = true;
    return;
  }
  if (togo === 0) {
    if (flip === 0 && twist === 0 && slice === SLICE_SOLVED) {
      // Never end phase 1 in a phase-2 move: the same total solution is
      // found with that move starting phase 2 instead.
      if (depth === 0 || !IN_P2[S.path[depth - 1]]) startPhase2(depth);
    }
    return;
  }
  if (dist1(flip, twist, slice) > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path[depth] = m;
    phase1(
      depth + 1, togo - 1,
      FLIP_MV[flip * 18 + m], TWIST_MV[twist * 18 + m], SLICE_MV[slice * 18 + m],
      (m / 3) | 0,
    );
    if (S.aborted) return;
  }
}

/**
 * Iterative-deepening two-phase search on one cube (one orientation).
 * `maxLen` caps the total length, `cap` caps the total node count
 * (absolute, shared across the orientations of one cube). With `firstOnly`
 * it stops at the first solution found. Returns the best solution found
 * in this call, in this orientation's moves, or null.
 */
function runSearch(cube: Cubie, maxLen: number, cap: number, firstOnly: boolean): number[] | null {
  const flip0 = flipIndex(cube.eo);
  const twist0 = twistIndex(cube.co);
  const slice0 = slicePosIndex(cube.ep);
  S.cp0 = cube.cp;
  S.ep0 = cube.ep;
  S.cap = cap;
  S.firstOnly = firstOnly;
  S.aborted = false;
  S.callBest = null;
  S.callBestLen = 25;
  if (maxLen + 1 < S.bestLen) S.bestLen = maxLen + 1;
  for (let d1 = 0; d1 < S.bestLen && !S.aborted; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return S.callBest;
}

// Node budgets, per cube, across all orientations. The identity view gets
// the largest share; each rotated view gets a small share and only counts
// when it beats the current best. Sized from local runs: the whole
// 10-cube set (tables + search) stays well inside the 60 s wall.
const NODE_BUDGET = 44_000_000;
const ORIENT0_BUDGET = 20_000_000;
const ROT_BUDGET = 8_000_000;

function solveCube(cube: Cubie): number[] | null {
  S.nodes = 0;
  S.best = null;
  S.bestLen = 25;
  let best: number[] | null = null;
  // The identity view: find a first solution, then keep improving it.
  const first = runSearch(cube, 22, ORIENT0_BUDGET, false);
  if (first !== null) best = first;
  if (best === null) {
    // Nothing yet: one harder retry on the identity view.
    const retry = runSearch(cube, 24, NODE_BUDGET, false);
    if (retry !== null) best = retry;
  }
  // Rotated views: only a strictly shorter solution counts.
  for (const rot of ROTATIONS) {
    if (best !== null && best.length <= 17) break;
    if (S.nodes >= NODE_BUDGET) break;
    const rc = rotateCube(cube, rot);
    if (rc === null) continue;
    const cap = Math.min(NODE_BUDGET, S.nodes + ROT_BUDGET);
    const sol = runSearch(rc, S.bestLen - 1, cap, false);
    if (sol !== null && (best === null || sol.length < best.length)) {
      best = unrotateMoves(sol, rot);
    }
  }
  return best;
}

// ---------------------------------------------------------------- driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = parseFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  console.error(`${id}: ${moves === null ? 'no solution' : `${moves.length} moves, ${S.nodes} nodes`}`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
