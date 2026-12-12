import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { G_BOUNDS, sponsorFunding } from "../src/funding.js";

const PAYER = "0x00000000000000000000000000000000000000aa";
const REG = "0x00000000000000000000000000000000000000bb";
const gwei = 10n ** 9n;
const phrs = 10n ** 18n;

/** A client that answers the four reads sponsorFunding makes. */
function fake(o: { locked: bigint; cap: bigint; pending?: bigint; m?: string | null }): PublicClient {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "lockedBalanceOf") return o.locked;
      if (functionName === "maxGasPriceOf") return o.cap;
      if (functionName === "withdrawalOf") return [o.pending ?? 0n, 0n];
      if (functionName === "getConfigs") {
        if (o.m === null) throw new Error("no chain config");
        return [{ key: "consensus.max_block_txs_size", value: o.m ?? "1000" }];
      }
      throw new Error(functionName);
    },
  } as unknown as PublicClient;
}

describe("sponsorFunding", () => {
  it("computes W = M x G x P over the measured G range", async () => {
    const f = await sponsorFunding(fake({ locked: 20n * phrs, cap: gwei }), PAYER, REG);
    expect(f.waterLevelLow).toBe(1000n * G_BOUNDS.low * gwei); // 10.8 PHRS
    expect(f.waterLevelHigh).toBe(1000n * G_BOUNDS.high * gwei); // 50 PHRS
    expect(f.waterLevelStated).toBe(1000n * 20_000_000n * gwei); // 20 PHRS
    expect(f.verdict).toBe("eligible"); // exactly at the stated level
  });

  it("decides inside the measured range by the organiser's stated level (G = 20M)", async () => {
    // Our live sponsor: 45 PHRS locked at a 2 gwei cap; stated level 1000 x 20M x 2 gwei = 40 PHRS.
    const ok = await sponsorFunding(fake({ locked: 45n * phrs, cap: 2n * gwei }), PAYER, REG);
    expect(ok.waterLevelStated).toBe(40n * phrs);
    expect(ok.inRange).toBe(true);
    expect(ok.verdict).toBe("eligible");
    expect(ok.detail).toContain("at or above the organiser's stated level 40 PHRS");
    const low = await sponsorFunding(fake({ locked: 30n * phrs, cap: 2n * gwei }), PAYER, REG);
    expect(low.verdict).toBe("below-water-level");
    expect(low.detail).toContain("a passing gas estimate with this payer overrides this");
  });

  it("is eligible above the high bound and below the water level under the low bound", async () => {
    expect((await sponsorFunding(fake({ locked: 51n * phrs, cap: gwei }), PAYER, REG)).verdict).toBe("eligible");
    const low = await sponsorFunding(fake({ locked: 65n * 10n ** 15n, cap: gwei }), PAYER, REG); // 0.065 PHRS, our sponsor
    expect(low.verdict).toBe("below-water-level");
    expect(low.detail).toContain("errcode 164");
  });

  it("refuses a payer with no gas price cap or a pending withdrawal, whatever it holds", async () => {
    expect((await sponsorFunding(fake({ locked: 1000n * phrs, cap: 0n }), PAYER, REG)).verdict).toBe("no-gas-price-cap");
    expect((await sponsorFunding(fake({ locked: 1000n * phrs, cap: gwei, pending: 1n }), PAYER, REG)).verdict).toBe("withdrawal-pending");
  });

  it("says unknown, not eligible, when the chain config cannot be read", async () => {
    const f = await sponsorFunding(fake({ locked: 1000n * phrs, cap: gwei, m: null }), PAYER, REG);
    expect(f.verdict).toBe("unknown");
    expect(f.maxBlockTxs).toBeUndefined();
  });
});
