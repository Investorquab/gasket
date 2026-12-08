import { describe, expect, it } from "vitest";
import { type SenderTx, reconcilePayer, solveSenderGas } from "../src/attribute.js";

const sponsoredTx = (fee: bigint, over: Partial<SenderTx> = {}): SenderTx => ({ fee, value: 0n, success: true, sponsored: true, ...over });
const normalTx = (fee: bigint, over: Partial<SenderTx> = {}): SenderTx => ({ fee, value: 0n, success: true, sponsored: false, ...over });

describe("solveSenderGas", () => {
  it("a lone sponsored tx: no balance change means the sponsor paid; a drop of the fee means the sender paid", () => {
    expect(solveSenderGas(0n, sponsoredTx(100n), [])).toEqual({ gas: 0n, ambiguous: false });
    expect(solveSenderGas(100n, sponsoredTx(100n), [])).toEqual({ gas: 100n, ambiguous: false });
  });

  it("removes the value the tx sent, but only if it succeeded", () => {
    expect(solveSenderGas(1_000n, sponsoredTx(100n, { value: 1_000n }), [])).toEqual({ gas: 0n, ambiguous: false });
    expect(solveSenderGas(100n, sponsoredTx(100n, { value: 1_000n, success: false }), [])).toEqual({ gas: 100n, ambiguous: false });
  });

  it("subtracts the sender's ordinary txs in the same block", () => {
    // A direct willPay call (paid by the sender, 70) and a sponsored call in one block: total drop 70.
    expect(solveSenderGas(70n, sponsoredTx(100n), [normalTx(70n)])).toEqual({ gas: 0n, ambiguous: false });
  });

  it("tries both payers for the sender's other sponsored txs", () => {
    // Two sponsored txs (fees 100 and 60), total drop 60: the other one was refused-and-included (sender paid),
    // this one was sponsored.
    expect(solveSenderGas(60n, sponsoredTx(100n), [sponsoredTx(60n)])).toEqual({ gas: 0n, ambiguous: false });
  });

  it("says ambiguous instead of guessing when two assignments fit", () => {
    // Fees 100 and 100, total drop 100: either one could be the sender-paid one.
    expect(solveSenderGas(100n, sponsoredTx(100n), [sponsoredTx(100n)])).toEqual({ ambiguous: true });
  });

  it("claims nothing when no assignment fits (for example the sender also received PHRS)", () => {
    expect(solveSenderGas(37n, sponsoredTx(100n), [])).toEqual({ ambiguous: false });
  });
});

describe("reconcilePayer", () => {
  const tx = (fee: bigint, sponsorPaid: boolean | undefined) => ({ hash: "0x01" as const, fee, status: "success" as const, sponsorPaid });

  it("matches when the locked balance drops by exactly the sponsor-paid fees", () => {
    expect(reconcilePayer(150n, [tx(100n, true), tx(50n, true), tx(70n, false)])).toEqual({ sponsorPaidTotal: 150n, reconciled: true });
  });

  it("does not match when the drop differs (a top-up or withdrawal in the same block, or a capped settlement)", () => {
    expect(reconcilePayer(140n, [tx(100n, true), tx(50n, true)])).toEqual({ sponsorPaidTotal: 150n, reconciled: false });
  });

  it("stays undecided when one tx's payer is unknown", () => {
    expect(reconcilePayer(100n, [tx(100n, true), tx(50n, undefined)]).reconciled).toBeUndefined();
  });
});
