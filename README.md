# png-squeeze-01-run-20261127

[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/ahmed1813544/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/ahmed1813544/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

A lossless PNG re-compressor for the [make.fun bounty](https://make.fun/bounty/png-squeeze-01-run-20261127): squeeze screenshots into the smallest PNG.

## What it does

`main.ts` (Node 22, built-ins only) reads each 1280×720 RGBA screenshot from `/input/<id>/image.png` and writes a pixel-exact, smaller PNG to `/output/<id>/image.png`:

1. **Decode** the stored PNG to RGBA.
2. **Reduce the colour type** — palette (≤256 colours, frequency- or luminance-ordered), grey, grey+alpha, RGB, or RGBA, with a `tRNS` key when a single transparent value covers all transparency.
3. **Screen filter choices per form** — fixed filters 0 and 4, minimum-sum and fewest-pairs per-row heuristics — keeping the cheapest by zlib level 6. There is deliberately no per-row brute-force filter search: profiling showed it costs ~9 s of CPU a set and buys almost nothing (only the grey instances gain).
4. **Encode the winner** with a hand-written optimal-parsing DEFLATE encoder (hash-chain match finding with row-stride structural matches, dynamic-programming parse at fixed then learned Huffman costs, length-limited Huffman tables, block splitting), falling back to the best zlib level 9 variant when that is smaller.

Deterministic: no clock, no randomness, no environment input — work is bounded by input size only, so two runs write byte-identical output.

## Why v3

v2 (practice 740,966) timed out on the grader: its 128-deep hash chains, 12 row-stride probes, and per-row brute-force filter search took ~39 s of CPU on one core, past the 60 s wall, so it scored nothing. v3 trims the search — 64-deep chains, six stride probes, no brute-force filter search — and keeps the second DP pass at learned costs, which is worth ~2% once the matches are good. It trades ~10k practice points for a run that actually finishes: ~25 s of CPU for the whole set on one core.

## Layout

- `main.ts` — the entrypoint the grader runs (`node /bot/main.ts`)
- `LICENSE` — MIT

## Practice-set score

Scored with the kit's scorer on the practice set (8 instances, 1280×720), verified in-session:

| Instance | Theme | Bytes | Points (×1,000) |
| --- | --- | --- | --- |
| i001 | flat | 11,546 | 765,100 |
| i002 | rich | 49,214 | 737,500 |
| i003 | alpha | 103,191 | 695,700 |
| i004 | grey | 106,122 | 693,200 |
| i005 | flat | 15,722 | 771,900 |
| i006 | rich | 172,513 | 712,700 |
| i007 | alpha | 58,485 | 726,800 |
| i008 | grey | 23,840 | 740,400 |

**Total: 730,414** (all 8 answered exactly, `passed: 1`). Two runs write byte-identical output, and the full set runs in ~25 s of CPU on one core, inside the 60 s wall budget.

The house baseline — make.fun's fixed-paeth 1.0.0 — scores **420,399** on the same practice set, so this entry beats it by 310,015 points.

## License

MIT — see [LICENSE](LICENSE).
