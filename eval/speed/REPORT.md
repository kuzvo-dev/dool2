# Speed harness report

- Date: 2026-11-29T02:34:07.415Z
- Command: `node eval/speed/run.mjs --builtin-browser --reps 5 --report eval/speed/REPORT.md --out /tmp/speed.json`
- Reps per flow: 5; scripted think time per AI round: 1700 ms (v1 measured about 1.7 s, ADR 0034)
- Node v24.18.0, darwin/arm64

Task: search a word, open the first result, add it to the cart, open the cart (4 steps; a run counts only when the
cart has that word). Data path: the search read as one GET (1 step). p50 over the good runs.

## HTTP fixture page (no browser)

| Flow          | OK  | AI rounds | Task p50 (ms) | Per step p50 (ms) | Tool time per step p50 (ms) | vs AI-per-click                          |
| ------------- | --- | --------- | ------------- | ----------------- | --------------------------- | ---------------------------------------- |
| ai-per-click  | 5/5 | 5         | 8552          | 2138              | 9                           | baseline                                 |
| code-batched  | 5/5 | 2         | 3417          | 854               | 3                           | 2.5x faster per step                     |
| recipe-replay | 5/5 | 2         | 3426          | 856               | 5                           | 2.5x faster per step                     |
| data-path     | 5/5 | 2         | 3419          | 3419              | 13                          | tool time 13 ms vs 9 ms for a click step |

Recipe replay saved 5185 ms per task (p50) against the steps it was learned from.
Recipe `recipe-127-0-0-1-34c36363`: template `find {q} and put it in the cart`, 4 steps, offered 5, hits 5, misses 0.

## Built-in Chromium

| Flow          | OK  | AI rounds | Task p50 (ms) | Per step p50 (ms) | Tool time per step p50 (ms) | vs AI-per-click                            |
| ------------- | --- | --------- | ------------- | ----------------- | --------------------------- | ------------------------------------------ |
| ai-per-click  | 5/5 | 5         | 9286          | 2322              | 193                         | baseline                                   |
| code-batched  | 5/5 | 2         | 4139          | 1035              | 183                         | 2.2x faster per step                       |
| recipe-replay | 5/5 | 2         | 4138          | 1034              | 183                         | 2.2x faster per step                       |
| data-path     | 5/5 | 2         | 3421          | 3421              | 16                          | tool time 16 ms vs 193 ms for a click step |

Recipe replay saved 6492 ms per task (p50) against the steps it was learned from.
Recipe `recipe-127-0-0-1-34c36363`: template `find {q} and put it in the cart`, 4 steps, offered 5, hits 5, misses 0.

## Built-in Chromium, single calls

| Measure                                                   | p50 (ms) | Samples |
| --------------------------------------------------------- | -------- | ------- |
| snapshot (first after the page loaded)                    | 2        | 10      |
| snapshot (page unchanged, served from the snapshot cache) | 0.3      | 20      |
| click -> snapshot                                         | 217      | 10      |
