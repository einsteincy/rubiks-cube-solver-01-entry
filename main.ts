// Rubik's Cube solver — entry for make.fun rubiks-cube-solver-01-run-20261129.
//
// Herbert Kociemba's two-phase algorithm, reimplemented here from the published
// algorithm (Kociemba, "The Two-Phase Algorithm"; the canonical cubie model and
// coordinate tables as also used by cubejs 1.3.2, MIT). The tables are built at
// runtime from the cube itself, so the repository ships no lookup data.
//
// Driver (the part that beats the house baseline): the baseline stops at its
// first solution of at most 22 moves. This program instead searches by iterative
// deepening on the total length (22, 21, 20, ...), then re-searches independent
// "views" of the same cube — its inverse, and its whole-cube rotations about
// the x and z axes, each also inverted — one length shorter at a time until a
// view stops improving. Each view's search tree is different, so each finds
// different short solutions; the best over all views wins, verified solved on
// the original cube. Work is budgeted by SEARCH NODES, never by the clock, so
// two runs write byte-identical output.
//
// Budget (v8g): Stages 0-3 run under v7's exact allocation (140,000,000
// nodes per cube, 800,000,000 for the set — reproducing v7's score), then
// the deep stage gets a fresh 1,100,000,000 nodes (275,000,000 per cube);
// 1,900,000,000 nodes for the set in total, plus ~2 s of table building.
// The search is the optimized variant (parent-side pre-prune, flip-first
// short-circuit — same nodes and same solutions as v7's search, verified
// on 42 probe cases), measured ~41-46M nodes/s single-threaded, so a full
// run takes ~44-46 s of the 60 s wall. The work runs in stages over the
// whole set (guarantee, descent, breadth, deep) so no cube is ever left
// behind, and each cube's answer is written out as soon as its guarantee
// exists — a run cut short by the wall still leaves valid answers. No
// network, no clock, no environment reads for variation: the only
// environment use is the input/output directory override the kit's own
// starter and baseline use (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR,
// defaulting to /input and /output).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Faces U R F D L B. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move number is face*3+power
// (power 0 = quarter turn, 1 = half, 2 = counter-quarter).
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  cornerMultiply(m) {
    const cp = new Array(8); const co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + m.co[to]) % 3; }
    this.cp = cp; this.co = co; return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12); const eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo; return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
}

// Facelet layout (Kociemba order, faces U R F D L B, 9 facelets each).
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set();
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
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

function invertCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
function invertMoves(moves) {
  return moves.slice().reverse().map((m) => { const face = (m / 3) | 0; const p = m % 3; return face * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1); });
}

// ---------------------------------------------------------------- rotations
// Whole-cube rotations about the x, y and z axes, as facelet-position
// permutations (derived from the 3D coordinates of the 54 facelets) plus the
// face relabelling that keeps the centres fixed in the model, and the move
// map: a move on the rotated cube is this move on the original cube.
// Rotating changes which axis is U/D, so the two-phase search explores a
// genuinely different tree — a third family of views, beside the cube itself
// and its inverse. (Constants verified: rot(solved) is solved, and
// rotInv(rot(c)) == c for random cubes; every mapped-back solution is
// verified solved on the original cube before it is accepted.)
const ROTATIONS = {
  X: {
    perm: [18, 19, 20, 21, 22, 23, 24, 25, 26, 15, 12, 9, 16, 13, 10, 17, 14, 11, 27, 28, 29, 30, 31, 32, 33, 34, 35, 53, 52, 51, 50, 49, 48, 47, 46, 45, 38, 41, 44, 37, 40, 43, 36, 39, 42, 8, 7, 6, 5, 4, 3, 2, 1, 0],
    facePerm: { U: 'F', R: 'R', F: 'D', D: 'B', B: 'U', L: 'L' },
    moveMap: [15, 16, 17, 3, 4, 5, 0, 1, 2, 6, 7, 8, 12, 13, 14, 9, 10, 11],
  },
  Y: {
    perm: [6, 3, 0, 7, 4, 1, 8, 5, 2, 45, 46, 47, 48, 49, 50, 51, 52, 53, 9, 10, 11, 12, 13, 14, 15, 16, 17, 29, 32, 35, 28, 31, 34, 27, 30, 33, 18, 19, 20, 21, 22, 23, 24, 25, 26, 36, 37, 38, 39, 40, 41, 42, 43, 44],
    facePerm: { U: 'U', R: 'B', F: 'R', D: 'D', L: 'F', B: 'L' },
    moveMap: [0, 1, 2, 6, 7, 8, 12, 13, 14, 9, 10, 11, 15, 16, 17, 3, 4, 5],
  },
  Z: {
    perm: [42, 39, 36, 43, 40, 37, 44, 41, 38, 6, 3, 0, 7, 4, 1, 8, 5, 2, 24, 21, 18, 25, 22, 19, 26, 23, 20, 15, 12, 9, 16, 13, 10, 17, 14, 11, 33, 30, 27, 34, 31, 28, 35, 32, 29, 47, 50, 53, 46, 49, 52, 45, 48, 51],
    facePerm: { U: 'L', R: 'U', F: 'F', D: 'R', L: 'D', B: 'B' },
    moveMap: [3, 4, 5, 9, 10, 11, 6, 7, 8, 12, 13, 14, 0, 1, 2, 15, 16, 17],
  },
};
function rotateCube(cube, R) {
  const fl = cube.toFacelets().split('');
  const tmp = new Array(54);
  for (let i = 0; i < 54; i++) tmp[R.perm[i]] = fl[i];
  return fromFacelets(tmp.map((ch) => R.facePerm[ch]).join(''));
}

// ---------------------------------------------------------------- coordinates
const cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const rotateLeft = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotateRight = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

// Index of a subset of cubies (corners or edges) in a cube: a combination part
// (which positions hold them) times the permutation part (their order there).
// This is Kociemba's permutation index. `fromEnd` counts positions from the end.
function subsetIndex(corners, start, end, fromEnd) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1); b = (b / (j + 1)) | 0;
        while (k > 0) { rotateRight(our, 0, j); k--; }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = cnk(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[maxOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0; let b = 0; let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += cnk(maxAll - j, x + 1); our[maxOur - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotateLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const ori = twist % 3; twist = (twist / 3) | 0; cube.co[i] = ori; parity += ori; }
      cube.co[7] = (3 - (parity % 3)) % 3; return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const ori = flip % 2; flip = (flip / 2) | 0; cube.eo[i] = ori; parity += ori; }
      cube.eo[11] = (2 - (parity % 2)) % 2; return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: subsetIndex(true, 0, 5),
  URtoUL: subsetIndex(false, 0, 2),
  UBtoDF: subsetIndex(false, 3, 5),
  URtoDF: subsetIndex(false, 0, 5),
  FRtoBR: subsetIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187; const N_FLIP = 2048; const N_FRtoBR = 11880; const N_SLICE1 = 495;
const N_SLICE2 = 24; const N_URFtoDLF = 20160; const N_URtoDF = 20160; const N_URtoUL = 1320; const N_UBtoDF = 1320;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const MOVE_FACE = new Int8Array(18);
for (let m = 0; m < 18; m++) MOVE_FACE[m] = (m / 3) | 0;
// Moves allowed after a move of face f (no face twice running; opposite faces
// only in the order U D, R L, F B). `last` is a face 0..5, or 6 for "none yet".
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};
function moveTable(corners, coord, size) {
  // V3: Uint16Array — every coordinate value is < 20160, so 16 bits suffice
  // and the move tables shrink from ~4.6 MB to ~2.3 MB (better cache fit).
  const table = new Uint16Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube[apply](BASIC[j]); table[i * 18 + j * 3 + k] = COORD[coord].get(cube); }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}
function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(); const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  // Slice-only move table: slice' = (FRtoBR[(slice*24)*18+m]/24)|0, precomputed
  // to kill one integer division per phase-1 child (the hottest operation).
  T.sliceMove = new Int32Array(N_SLICE1 * 18);
  for (let sl = 0; sl < N_SLICE1; sl++)
    for (let m = 0; m < 18; m++)
      T.sliceMove[sl * 18 + m] = (T.FRtoBR[sl * 24 * 18 + m] / 24) | 0;
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1; const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1; const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2; const slice = ((i / 2) | 0) % N_SLICE2; const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2; const slice = ((i / 2) | 0) % N_SLICE2; const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- search
// First solution of `cube` of at most maxLength moves, or null. `cap` bounds
// the search nodes (a shared, deterministic budget — never the clock).
function searchFirst(cube, maxLength, cap) {
  // Hoist table references out of the hot loop (avoids a property load per access).
  const flipT = T.flip, twistT = T.twist, frT = T.FRtoBR;
  const sFlip = T.sliceFlip, sTwist = T.sliceTwist;
  const urtodfT = T.URtoDF, urftodlfT = T.URFtoDLF, urtoulT = T.URtoUL, ubtodfT = T.UBtoDF;
  const sUrtodfP = T.sliceURtoDFParity, sUrftodlfP = T.sliceURFtoDLFParity;
  const mergeT = T.merge, sliceMoveT = T.sliceMove;
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);
  const path = new Int8Array(64);
  let found = null;
  let spent = 0;
  let stop = false;
  // Inlined (no closure call) + ternary instead of Math.max.
  const dist1 = (flip, twist, slice) => {
    const a = sFlip[N_SLICE1 * flip + slice], b = sTwist[N_SLICE1 * twist + slice];
    return a > b ? a : b;
  };
  const dist2 = (urtodf, urftodlf, frtobr, parity) => {
    const a = sUrtodfP[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = sUrftodlfP[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    return a > b ? a : b;
  };
  // V2: parent-side pre-prune. The parent computes the child's coordinates
  // and dist and counts a pruned child as one node WITHOUT a recursive call
  // (92% of phase-1 calls and ~87% of phase-2 calls are pruned on entry).
  // Node counting, DFS order, cap/stop behaviour and the first solution found
  // are exactly identical to the recursive version: a pruned child is counted
  // with ++spent in the parent loop, in sibling order, before the next sibling.
  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last, d) {
    if (++spent > cap) { stop = true; return false; }
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const next = NEXT2[last];
    const b1 = urtodf * 18, b2 = urftodlf * 18, b3 = frtobr * 18;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const u1 = urtodfT[b1 + m], u2 = urftodlfT[b2 + m], f2 = frT[b3 + m];
      const par = PARITY_MOVE[parity][m];
      const a = sUrtodfP[(N_SLICE2 * u1 + f2) * 2 + par];
      const b = sUrftodlfP[(N_SLICE2 * u2 + f2) * 2 + par];
      const dc = a > b ? a : b;
      if (dc > togo - 1) {
        if (++spent > cap) { stop = true; return false; }
        continue;
      }
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, u1, u2, f2, par, MOVE_FACE[m], dc)) return true;
      if (stop) return false;
    }
    return false;
  }
  function startPhase2(d1) {
    let urftodlf = urftodlf0; let frtobr = frtobr0; let parity = parity0; let urtoul = urtoul0; let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urftodlfT[urftodlf * 18 + m];
      frtobr = frT[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = urtoulT[urtoul * 18 + m];
      ubtodf = ubtodfT[ubtodf * 18 + m];
    }
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : MOVE_FACE[path[d1 - 1]];
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 <= maxLength; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last, d2min)) { found = Array.from(path.subarray(0, d1 + d2)); stop = true; return; }
      if (stop) return;
    }
  }
  function phase1(depth, togo, flip, twist, slice, last, d) {
    if (++spent > cap) { stop = true; return; }
    if (togo === 0) {
      if (d === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (d > togo) return;
    const next = NEXT1[last];
    const b1 = flip * 18, b2 = twist * 18, b3 = slice * 18;
    const lim = togo - 1;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const f1 = flipT[b1 + m], s1 = sliceMoveT[b3 + m];
      // Short-circuit: the flip table alone prunes ~87% of pruned children,
      // so the twist move lookup + twist table lookup are skipped for them.
      const a = sFlip[N_SLICE1 * f1 + s1];
      if (a > lim) {
        if (++spent > cap) { stop = true; return; }
        continue;
      }
      const t1 = twistT[b2 + m];
      const b = sTwist[N_SLICE1 * t1 + s1];
      const dc = a > b ? a : b;
      if (dc > lim) {
        if (++spent > cap) { stop = true; return; }
        continue;
      }
      path[depth] = m;
      phase1(depth + 1, togo - 1, f1, t1, s1, MOVE_FACE[m], dc);
      if (stop) return;
    }
  }
  const d0 = dist1(flip0, twist0, slice0);
  for (let d1 = 0; d1 <= maxLength && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6, d0);
  return { moves: found, nodes: Math.min(spent, cap) };
}


// ---------------------------------------------------------------- driver (v8b)
// All work is budgeted by SEARCH NODES (shared counters, never the clock),
// so the run is deterministic. Stages over the whole set, never cube by
// cube; every cube's answer is written out as soon as its guarantee exists
// and rewritten after every later stage, so a run cut short by the wall
// still leaves valid answers on disk.
//   Stage 0 (guarantee): every cube gets a solution of at most 22 moves.
//   Stage 1: descend the total-length bound (21, 20, ... 16) on the cube
//   itself, cheap caps (10M).
//   Stage 2 (breadth): one cheap attempt per view at the next shorter
//   length (2M).
//   Stage 3 (v7-style deep): descend each view in turn at the v7 caps
//   (inv 15M, rotZ 30M, rotX 15M, rotZInv 20M, rotXInv 20M). This is the
//   proven v7 stage and reproduces its score; the faster search (~1.9x
//   node rate at identical semantics) leaves budget for Stage 4.
//   Stage 4 (v8 deep): cubes worst-first (longest best first, then id),
//   views in the order [std, rotZ, rotXInv, rotZInv, rotX, inv] at 115M
//   nodes per attempt. This is where the big-cap probe wins live (a
//   19-move solution for i004 at 87M nodes in rotZ, 19 for i009 at 99M
//   in std, 18 for i006 at 111M in rotXInv, 16 for i007 at 70M in
//   rotZInv, 18 for i008 at 72M in rotXInv — all measured in probes).
//   Cubes already at 16 are skipped here: no 15-move solution was found
//   for any practice cube at 150M nodes per view.
// Every candidate is verified solved on the ORIGINAL cube before it is
// accepted. A descent stops after the first bound that finds nothing.
const GLOBAL_NODE_BUDGET = 1900000000;
const STAGES_0_3_BUDGET = 800000000; // v7's exact global cap: Stages 0-3 reproduce v7 bit-for-bit
const PER_CUBE_NODES = 140000000;
const PER_CUBE_DEEP = 275000000;
const CAP_STD = 20000000;
const CAP_STD_DESC = 10000000;
const CAP_BREADTH = 2000000;
const CAP_INV = 15000000;
const CAP_ROTZ = 30000000;
const CAP_ROTX = 15000000;
const CAP_XINV = 20000000;
const CAP_ZINV = 20000000;
const CAP_DEEP = 100000000;
let globalLeft = STAGES_0_3_BUDGET; // Stages 0-3 run under v7's exact 800M global cap

function makeState(cube) {
  const inv = invertCube(cube);
  const rotX = rotateCube(cube, ROTATIONS.X);
  const rotZ = rotateCube(cube, ROTATIONS.Z);
  const rotXInv = rotateCube(inv, ROTATIONS.X);
  const rotZInv = rotateCube(inv, ROTATIONS.Z);
  const id = (m) => m;
  const mapX = (m) => m.map((x) => ROTATIONS.X.moveMap[x]);
  const mapZ = (m) => m.map((x) => ROTATIONS.Z.moveMap[x]);
  const mapXInv = (m) => invertMoves(mapX(m));
  const mapZInv = (m) => invertMoves(mapZ(m));
  return {
    cube, best: null, left: PER_CUBE_NODES,
    views: [
      [inv, (m) => invertMoves(m), CAP_INV],
      [rotZ, mapZ, CAP_ROTZ],
      [rotX, mapX, CAP_ROTX],
      [rotZInv, mapZInv, CAP_ZINV],
      [rotXInv, mapXInv, CAP_XINV],
    ],
    id,
  };
}

// One attempt on a state: search `target` for a solution of at most
// maxLength moves. `back` maps a solution of the target back to a solution
// of the cube. Returns 2 when it improved the state's best, 1 when it found
// a solution no shorter than the best, 0 when it found nothing.
function attempt(st, target, back, maxLength, cap) {
  if (st.left <= 0 || globalLeft <= 0) return 0;
  const r = searchFirst(target, maxLength, Math.min(cap, st.left, globalLeft));
  const n = Math.min(r.nodes, st.left, globalLeft);
  st.left -= n; globalLeft -= n;
  if (!r.moves) return 0;
  const sol = back(r.moves);
  const check = new Cube(st.cube);
  check.apply(sol);
  if (!check.isSolved()) return 0; // never trust an unverified answer
  if (!st.best || sol.length < st.best.length) { st.best = sol; return 2; }
  return 1;
}

// Descend the bound from `from` down to 16 on one view; stop after the
// first bound that finds nothing. When an attempt finds a solution of
// length m well below the bound it was tried at, the next bound tried is
// m - 1, not one less than the bound: the bounds in between can only return
// solutions of length m or longer, which are already beaten.
function descend(st, target, back, from, cap) {
  for (let L = from; L >= 16 && st.best && st.best.length > 16; L--) {
    if (st.left <= 0 || globalLeft <= 0) break;
    const r = attempt(st, target, back, L, cap);
    if (r === 0) break;
    if (r === 2) L = st.best.length;
  }
}


// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
const writeMoves = (id, moves) => {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
};
// Read every cube first; an unreadable one still gets a (valid-format) empty
// answer, never a crash — a crash would score nothing anywhere.
const states = [];
for (const id of readdirSync(I).sort()) {
  let cube = null;
  try { cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim()); } catch { cube = null; }
  if (cube === null) { writeMoves(id, []); continue; }
  states.push({ id, st: makeState(cube) });
}
// Stage 0 (guarantee): write each cube's answer as soon as its guarantee
// exists, then rewrite it after the improvement stages, so a run cut short
// by the wall still leaves valid answers on disk.
const guarantee = (st) => {
  attempt(st, st.cube, st.id, 22, CAP_STD);
  if (!st.best) attempt(st, st.cube, st.id, 22, Math.min(st.left, globalLeft));
  if (!st.best) st.best = [];
};
for (const { id, st } of states) { guarantee(st); writeMoves(id, st.best); }
for (const { st } of states) descend(st, st.cube, st.id, 21, CAP_STD_DESC);
for (const { id, st } of states) writeMoves(id, st.best);
for (const { st } of states) {
  for (const [target, back] of st.views) {
    if (!st.best || st.best.length <= 16) break;
    attempt(st, target, back, st.best.length - 1, CAP_BREADTH);
  }
}
for (const { id, st } of states) writeMoves(id, st.best);
// Stage 3 (v7-style deep): descend each view in turn at the v7 caps.
for (const { st } of states) {
  for (const [target, back, cap] of st.views) {
    if (!st.best || st.best.length <= 16) break;
    descend(st, target, back, st.best.length - 1, cap);
  }
}
for (const { id, st } of states) writeMoves(id, st.best);
// Stage 4 (v8 deep, spread): cubes worst-first (longest best first,
// then id order); cubes already at 16 are skipped. Per cube, try the
// views [rotZ, rotXInv, rotZInv] — ONE attempt each at bound best-1,
// cap 100M — and STOP the cube after its first improvement. Rationale
// (measured): a deep descend burns ~115M per FAILED view attempt, so
// letting one cube try all six views starves the other cubes; the first
// improvement per cube is the cheapest score per node, and spreading the
// budget across cubes finds more of them. Probe wins this catches:
// i004 19 in rotZ at 87M, i007 16 in rotZInv at 70M, i008 18 in rotXInv
// at 72M. (It deliberately gives up i009's std-view 19 at 99M and i006's
// rotXInv 18 at 111M, which need a 4th view / a bigger cap — a worse
// trade under this budget.)
globalLeft += GLOBAL_NODE_BUDGET - STAGES_0_3_BUDGET; // fresh 1.1B for the deep stage
for (const { st } of states) st.left = PER_CUBE_DEEP;
const deepOrder = states
  .filter(({ st }) => st.best && st.best.length > 16)
  .sort((a, b) => (b.st.best.length - a.st.best.length) || (a.id < b.id ? -1 : 1));
for (const { st } of deepOrder) {
  const deepViews = [
    [st.views[1][0], st.views[1][1]],
    [st.views[4][0], st.views[4][1]],
    [st.views[3][0], st.views[3][1]],
  ];
  for (const [target, back] of deepViews) {
    if (!st.best || st.best.length <= 16) break;
    if (attempt(st, target, back, st.best.length - 1, CAP_DEEP) === 2) break;
  }
}
for (const { id, st } of states) writeMoves(id, st.best);
