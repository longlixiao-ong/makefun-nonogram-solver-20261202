# Nonogram Solver

A deterministic nonogram solver for make.fun's `nonogram-solver-01-run-20261202`
($150 bounty). One program, `main.ts`, answers all 10 instances of a set in a
single run (Node 22, no dependencies, no network, no clock).

## How it works

- **Exact line solving.** Each row/column is solved with a dynamic program
  over its block placements (prefix/suffix feasibility tables). A cell is
  forced filled when no valid placement leaves it empty, forced empty when
  no valid placement fills it. Lines are propagated to a fixed point through
  a work queue, so a changed cell only re-solves the lines it touches.
- **Full probing.** Every unknown cell is tried both ways with propagation;
  a value that leads to a contradiction forces the other value. This cracks
  the mid-size puzzles that line solving alone cannot finish.
- **Depth-first search.** When probing stalls, the solver branches on the
  first unknown cell (filled first, since the planted density is above one
  half) with propagation after each guess.
- **Deterministic budgets.** All work is capped by counters (DFS nodes,
  probe propagations), never by the wall clock, so two runs write identical
  bytes. Big loose puzzles get a smaller budget and fail fast instead of
  eating the 60-second wall.

## Results (practice set, `grade-local`)

- Score **600,000** (6 of 10 instances solved, all 10 answered in format)
- Both executions ~5 s of the 60 s wall budget, byte-identical outputs

## Layout

- `main.ts` — the solver (reads `/input/<id>/puzzle.txt`, writes
  `/output/<id>/solution.txt`)
- `LICENSE` — MIT
