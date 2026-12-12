import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { BaseError } from "viem";
import { ESTIMATE_GAS_FALLBACK, payerGasCap, preflight, revertText } from "../src/preflight.js";

const SENDER = "0x00000000000000000000000000000000000000a1";
const TARGET = "0x00000000000000000000000000000000000000c1";
const PAYER = "0x00000000000000000000000000000000000000aa";
const DATA = "0x7cf5dab00000000000000000000000000000000000000000000000000000000000000001";

/**
 * A client shaped like Atlantic on 2026-12-12: eth_estimateGas with a payer reverts empty unless it carries a
 * gas limit the sponsor accepts (the node otherwise runs willPay with the block gas limit).
 */
function fake(o: { gasketCap?: bigint; ruleCap?: bigint; kitCap?: bigint; estimate?: bigint; nonce?: number; balance?: bigint }) {
  const estimates: Record<string, string>[] = [];
  const client = {
    getChainId: async () => 688689,
    getTransactionCount: async () => o.nonce ?? 11,
    getBlock: async () => ({ baseFeePerGas: 10n ** 9n }),
    getBalance: async () => o.balance ?? 0n,
    request: async ({ method, params }: { method: string; params: unknown[] }) => {
      if (method === "eth_call") return "0x";
      if (method === "eth_estimateGas") {
        const tx = params[0] as Record<string, string>;
        estimates.push(tx);
        const cap = o.gasketCap ?? o.kitCap ?? ESTIMATE_GAS_FALLBACK;
        if (tx.gas === undefined || BigInt(tx.gas) > cap) throw new Error("execution reverted: ");
        return `0x${(o.estimate ?? 164_401n).toString(16)}`;
      }
      throw new Error(method);
    },
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "config") {
        if (o.gasketCap === undefined) throw new Error("not gasket");
        return [86400n, o.gasketCap, 2n * 10n ** 9n, 0n, 0n, 0n, 3n, 3600n, 0n, 0n];
      }
      if (functionName === "callRules") return [true, false, o.ruleCap ?? 0n];
      if (functionName === "maxGasLimitPerTx") {
        if (o.kitCap === undefined) throw new Error("no kit cap");
        return o.kitCap;
      }
      throw new Error(functionName);
    },
  } as unknown as PublicClient;
  return { client, estimates };
}

describe("payerGasCap", () => {
  it("reads a Gasket sponsor's global cap, tightened by the call rule", async () => {
    expect(await payerGasCap(fake({ gasketCap: 300_000n }).client, PAYER, TARGET, DATA)).toBe(300_000n);
    expect(await payerGasCap(fake({ gasketCap: 300_000n, ruleCap: 150_000n }).client, PAYER, TARGET, DATA)).toBe(150_000n);
  });

  it("reads a starter-kit sponsor's maxGasLimitPerTx, else nothing", async () => {
    expect(await payerGasCap(fake({ kitCap: 100_000n }).client, PAYER, TARGET, DATA)).toBe(100_000n);
    expect(await payerGasCap(fake({}).client, PAYER, TARGET, DATA)).toBeUndefined();
  });
});

describe("preflight gas step", () => {
  it("estimates with the payer under its own gas cap, so the node does not refuse at the block gas limit", async () => {
    const { client, estimates } = fake({ gasketCap: 300_000n });
    const pf = await preflight(client, { sender: SENDER, to: TARGET, data: DATA, payer: PAYER });
    expect(estimates).toHaveLength(1);
    expect(BigInt(estimates[0].gas)).toBe(300_000n);
    expect(BigInt(estimates[0].maxFeePerGas)).toBe(10n ** 9n);
    expect(estimates[0].payer).toBe(PAYER);
    expect(pf.estimatedGas).toBe(164_401n);
    expect(pf.gasLimit).toBe(197_282n); // +20%, rounded up
    expect(pf.steps.find((s) => s.name === "gas")?.status).toBe("pass");
  });

  it("fails a sender that does not exist on-chain yet (no nonce, no balance: errcode 80004)", async () => {
    const pf = await preflight(fake({ gasketCap: 300_000n, nonce: 0, balance: 0n }).client, { sender: SENDER, to: TARGET, data: DATA, payer: PAYER });
    const acct = pf.steps.find((s) => s.name === "account");
    expect(acct?.status).toBe("fail");
    expect(acct?.detail).toContain("80004");
    expect(pf.ok).toBe(false);
    const funded = await preflight(fake({ gasketCap: 300_000n, nonce: 0, balance: 1n }).client, { sender: SENDER, to: TARGET, data: DATA, payer: PAYER });
    expect(funded.steps.find((s) => s.name === "account")?.status).toBe("pass");
  });

  it("clamps the +20% buffer to the payer's cap", async () => {
    const { client } = fake({ gasketCap: 180_000n });
    const pf = await preflight(client, { sender: SENDER, to: TARGET, data: DATA, payer: PAYER });
    expect(pf.gasLimit).toBe(180_000n);
    expect(pf.steps.find((s) => s.name === "gas")?.detail).toContain("clamped");
  });
});

describe("revertText", () => {
  it("shows the node's revert or errmsg from details instead of a generic RPC failure", () => {
    const e = new BaseError("RPC Request failed.", { details: "execution reverted: increment: zero" });
    expect(revertText(e)).toBe("execution reverted: increment: zero");
    const w = new BaseError("RPC Request failed.", { details: "errcode: 164, errmsg: TX_SPONSOR_BELOW_WATER_LEVEL" });
    expect(revertText(w)).toContain("TX_SPONSOR_BELOW_WATER_LEVEL");
    expect(revertText(new BaseError("RPC Request failed.", { details: "timeout" }))).toBe("RPC Request failed.");
  });
});
