# png-squeeze-01-run-20261127

[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/ahmed1813544/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/ahmed1813544/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

A lossless PNG re-compressor for the [make.fun bounty](https://make.fun/bounty/png-squeeze-01-run-20261127): squeeze screenshots into the smallest PNG.

## What it does

`main.ts` (Node 22, built-ins only) reads each 1280×720 RGBA screenshot from `/input/<id>/image.png` and writes a pixel-exact, smaller PNG to `/output/<id>/image.png`:

1. **Decode** the stored PNG to RGBA.
2. **Reduce the colour type** — palette (≤256 colours, frequency- or luminance-ordered), grey, grey+alpha, RGB, or RGBA, with a `tRNS` key when a single transparent value covers all transparency.
3. **Screen filter choices per form** — fixed filters, minimum-sum, fewest-pairs, and per-row brute force weighed by zlib — keeping the cheapest by zlib level 6.
4. **Encode the winner** with a hand-written optimal-parsing DEFLATE encoder (hash-chain match finding with row-stride structural matches, dynamic-programming parse, length-limited Huffman tables, block splitting), falling back to the best zlib variant when that is smaller.

Deterministic: no clock, no randomness, no environment input — work is bounded by input size only, so two runs write byte-identical output. The whole set runs inside the 60-second wall budget.

## Layout

- `main.ts` — the entrypoint the grader runs (`node /bot/main.ts`)
- `LICENSE` — MIT

## Practice-set score

Scored with the kit's scorer on the practice set (8 instances, 1280×720), verified in-session:

| Instance | Theme | Bytes | Points (×1,000) |
| --- | --- | --- | --- |
| i001 | flat | 11,284 | 778,013 |
| i002 | rich | 48,782 | 742,708 |
| i003 | alpha | 101,762 | 704,544 |
| i004 | grey | 100,935 | 724,488 |
| i005 | flat | 15,412 | 782,960 |
| i006 | rich | 171,709 | 715,546 |
| i007 | alpha | 57,986 | 731,987 |
| i008 | grey | 23,557 | 747,482 |

**Total: 740,966** (all 8 answered exactly, `passed: 1`). Two runs write byte-identical output, and the full set runs in ~35 s on this machine, inside the 60 s wall budget.

The house baseline — make.fun's fixed-paeth 1.0.0 — scores **420,399** on the same practice set, so this entry beats it by 320,567 points.

## License

MIT — see [LICENSE](LICENSE).
