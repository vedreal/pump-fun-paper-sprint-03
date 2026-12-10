# Benchmarks

Kit dev window (24 h, 128,058 events, 1,222 coins; the final window is 6 h
of new coins, so the dev score is a proxy, not a forecast).

## Local engine port (kit's pilot sim, tools/sim.ts)

FlowSniper at the shipped defaults:

- net +0.056 SOL, 251 fills, 123 coins, 123 trips, 15 wins, max DD 0.0047,
  0 rejected, 7 failed txs
- without failed txs +0.072; at 2x fees -0.008
- best trip +0.066; net without it -0.009 (one fail-key draw)

Mean over 4 fail keys (sweep driver): net +0.074, worst +0.066, net without
the best trip +0.008, halves [-0.044, +0.117], 253 fills, 124 coins.

## Real harness (grade-local --driver process, worktree)

- net PnL +0.0704 SOL (return 0.00704, 90% interval -0.037 .. +0.216)
- 254 fills over 124 coins, 124 round trips, win rate 12.1%, max drawdown
  0.0049, 0 rejected, 5 failed txs
- fees 0.0423 SOL curve + 0.0272 SOL tx; at 2x fees net +0.0003 SOL
- guardrails met (124 coins hold a round trip of at least 0.01 SOL)
- L1 regrade reproduced byte for byte (deterministic)
- top 3 coins made 85% of the gains; without them net PnL is -0.05 SOL
  (concentration is inherent to this game: most coins go to zero)

## Baselines on the same dev window (kit pilots, defaults)

- momentum pilot: net -9.387 SOL
- sniper pilot (defaults): -0.489 SOL (best swept: -0.330 SOL)
- reversion pilot: -4.016 SOL
- hold-cash: 0.000 SOL

## Sweeps that shaped the defaults

- Entry filters (minTrades 6, maxBuyerShare 50%, price rise +3% over 6
  slots, creator buy at most 1 SOL) flipped the strategy from -0.11 mean
  to +0.014 mean; every other entry knob barely moved the score.
- Exits: TP1 +25% / TP2 +40% beat +15% / +60% (+0.030 vs +0.014 mean).
- Trailing stop -20% beat -10% (+0.074 vs +0.030 mean); the arm level
  does not matter.
- Stake size does not matter (the 1% of real reserve cap binds first);
  0.08 SOL first buy + 0.04 SOL add kept.
- Stop loss and hold limit do not bind (positions exit on take-profit,
  fade, or creator sell first).

## Stress (grade-local --stress)

10-copy stress run hit the local 280 s timeout after 5 copies; all 5
finished copies lost money: blocks-01 -0.07, blocks-02 -0.11, blocks-03
-0.10, blocks-04 -0.07, blocks-05 -0.03 SOL. The dev score leans on this
window's particular coins (the top 3 made 85% of the gains), so the final
6-hour window is a fresh draw: the bot can land either side of zero there.
It is still the only design tested here with a positive dev score (every
kit pilot loses on dev), the guardrails are met with margin, and entry is
free, so it goes in as built.
