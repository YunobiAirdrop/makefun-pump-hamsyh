# makefun-pump-hamsyh

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/YunobiAirdrop/makefun-pump-hamsyh/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/YunobiAirdrop/makefun-pump-hamsyh/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

Door-zone survivor pyramid bot for the pump.fun 6h paper replay: it only
buys coins already proven at 55–70 SOL of real reserve with net-buying
recent flow, a low sell share and many distinct non-creator buyers
(sybil-discounted), then pyramids repeated max-cap buys until the
position is a large fraction of equity. Exits are tight: a 5% trailing
stop, a hard liquidation-value stop, an immediate exit on a shock sell,
and a full harvest at the completion door (~82 SOL reserve) instead of
holding through completion. Tiny qualifying flips keep the 20-coin
round-trip guardrail met in a quiet window. Deterministic, no network,
no secrets.

## Run it

```sh
node main.ts   # speaks agent-fun/replay/v2 on stdin/stdout
# grade locally from the unpacked kit:
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process --worktree
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
