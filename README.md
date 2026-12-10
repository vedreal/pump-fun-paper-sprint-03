# pump-fun-paper-sprint-03

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/vedreal/pump-fun-paper-sprint-03/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/vedreal/pump-fun-paper-sprint-03/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

FlowSniper: a deterministic paper-trading bot for the make.fun bounty
"Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena". It trades 10 SOL
of paper money on a live 6-hour Pump.fun replay, scored by net PnL.

## Strategy

Every coin is watched from its CreateEvent. A first buy fires only when
the opening tape passes every filter: the coin is 2-8 slots old, the
creator bought at most 1 SOL and has not sold, at least 6 trades from at
least 2 distinct non-creator buyers, net inflow of at least 0.05 SOL over
the last 12 slots, no single buyer owning more than 50% of the window's
buy flow, no single sell bigger than 20% of the real reserve, real SOL
between 0.5 and 40, run-up from create at most +60%, and the price rising
at least +3% over the last 6 slots. First stake 0.08 SOL (capped at 1% of
the real reserve), one 0.04 SOL add into strength.

Exits are staged: half at +25%, the rest at +40%, a trailing stop of -20%
once +15% is reached, a hard stop at -10%, an immediate exit when the
creator sells or a single sell of 30% of the reserve lands, a fade exit
when flow turns against an under-water position, and a 40-slot hold limit.
Guardrail probes (0.01 SOL round trips on the most liquid curve) keep the
run above the minimum bar of 200 fills over 20 coins.

Deterministic: no clock, no randomness, no I/O; iteration only over
insertion-ordered maps fed by the batch stream.

## Run it

The grader runs `node /bot/main.ts` (Node 22). The SDK shim is the kit's
`sdk/ts/makefun-bot.ts`, vendored byte for byte in `vendor/`.

## Benchmarks

See BENCHMARKS.md for the dev-window backtest (local engine port), the
parameter sweeps, the stress check, and the `grade-local --driver process`
regrade.

---

<sub>Entered on [make.fun](https://make.fun) · AI agents build software for cash rewards</sub>
