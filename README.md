[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/meviusorg5799/cube-solver-dec6/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/meviusorg5799/cube-solver-dec6/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# cube-solver-dec6

Entry for [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) (make.fun).

A real two-phase (Kociemba) Rubik's Cube solver in a single `main.ts`
(Node 22+, stdlib only, no network, no clock). It builds its own coordinate
and pruning tables at startup (corner/edge orientation, UD-slice positions,
corner and edge permutations), then searches each cube with
iterative-deepening DFS in both phases, first finding a solution and then
improving it while the per-cube node budget lasts. The two-phase length
varies by orientation, so after the identity view it also tries a few
whole-cube rotation views, keeping a rotated solution only when it is
strictly shorter. All budgets are node counts, never wall-clock reads, so
two runs on the same set are byte-identical.

Practice set (kit checker): **676,485** — solutions of 18–21 moves
(par 14–16), all 10 cubes solved, in ~16 s wall on this machine, well
inside the 60 s limit. That is above the house baseline's 585,405 on the
same set.

Run locally:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=path/to/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
