# Rubik's Cube solver — make.fun entry

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/einsteincy/rubiks-cube-solver-01-entry/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/einsteincy/rubiks-cube-solver-01-entry/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

Deterministic two-phase (Kociemba-style) solver for
`rubiks-cube-solver-01-run-20261129`. Single file, no dependencies, Node 22.

## How it works

`main.ts` reads `/input/<id>/cube.txt` (54-letter facelet string, Kociemba
order U,R,F,D,L,B) and writes `/output/<id>/solution.txt` (moves,
whitespace-separated, HTM). It is my own implementation of Kociemba's
two-phase algorithm (cubie model, twist/flip/slice coordinates, runtime-built
pruning tables), not a copy of the kit baseline.

The search runs in stages over the whole set, all work budgeted by search
nodes (never the clock), so the run is deterministic:

1. **Guarantee** — every cube gets a solution of at most 22 moves first,
   written out immediately, so a run cut short still leaves valid answers.
2. **Descent** — the total-length bound is lowered (21, 20, … 16) on each cube.
3. **Breadth** — one cheap attempt per view: the cube's inverse and its
   whole-cube rotations about x and z, each also inverted.
4. **Deep** — a fresh node budget (1.1B for the set, 275M per cube) is
   spread worst-first across the cubes: one 100M-node attempt per view
   (`rotZ`, `rotXInv`, `rotZInv`), stopping a cube after its first
   improvement, so no single cube starves the rest.

Every candidate solution is verified solved on the original cube before it
is accepted. Budgets: 140M nodes per cube, 800M for the set in stages 0–3,
then 1.1B fresh for stage 4 — 1.9B nodes in total (~47 s of the 60 s wall).

The search is the optimized variant of the same two-phase search (parent-side
pre-prune, flip-first short-circuit): identical nodes and identical solutions
to the v7 search, verified on 42 probe cases, at ~41–46M nodes/s instead of
~23–24M.

## Results (practice set, official scorer)

| version | score /1,000,000 | mean moves | cold time |
|---|---|---|---|
| house baseline (two-phase 1.0.0) | 564,967 | 21.8 | ~1.6 s |
| this entry (v7) | 745,064 | 18.0 | ~38 s |
| this entry (v8) | **772,808** | 17.6 | ~47 s |

10/10 solved, deterministic (two runs byte-identical).

## Run it

```sh
node main.ts   # reads /input, writes /output
```

`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories (same
convention as the kit starter).
