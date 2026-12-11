# The epoch model and the keeper

Atlantic's sponsor policy says `willPay` must read no block clock (see `docs/POLICY_COMPLIANCE.md`). So Gasket does not measure time in seconds. Instead it keeps an **epoch**: a counter the owner advances. Everything that used to be time-based now counts in epochs:

- budget periods (R3) and the circuit-breaker period (R8) roll when the epoch changes;
- rate windows and cooldowns (R4) are measured in epochs;
- strike cool-off (R7) is measured in epochs;
- voucher expiry (R5) is an epoch.

The config fields keep their `Seconds` names for ABI stability, but their unit is epochs. For example, with `cooldownSeconds = 1` an account must wait one epoch between sponsored calls.

## Advancing the epoch

The owner advances it:

```bash
pnpm gasket bump-epoch            # dry run: shows N -> N+1
pnpm gasket bump-epoch --broadcast  # send it (owner key in .env)

pnpm gasket set-epoch 42 --broadcast  # set it directly (use monotonically)
```

`gasket status` shows the current epoch.

## Running a keeper

A **keeper** is just a scheduled `bump-epoch`. The epoch cadence you choose is what "one period" means. If you bump once an hour, then `windowSeconds = 24` is a one-day rate window, and a voucher with `expiryEpoch = currentEpoch + 1` lasts up to an hour.

Pick a cadence that matches your rules, then schedule it. On Linux or macOS with cron, one line (bump hourly):

```cron
0 * * * * cd /path/to/gasket && pnpm gasket bump-epoch --broadcast >> /var/log/gasket-epoch.log 2>&1
```

Or a minimal loop, anywhere Node runs:

```bash
while true; do
  pnpm gasket bump-epoch --broadcast
  sleep 3600   # one hour per epoch
done
```

The keeper wallet is the sponsor owner (`DEPLOYER_PRIVATE_KEY` in `.env`); `bumpEpoch` is owner-only and costs one small transaction. Keep a little PHRS in that wallet for gas.

## For a demo or the challenge run

You do not need a running keeper to show the rules. Because the owner controls the epoch, you can bump it by hand between steps to demonstrate a window resetting, a cooldown clearing or a voucher expiring, which is exactly what the rule tests do (`contracts/test/GasketRules.t.sol`). A keeper is for a live deployment that should roll periods on its own.
