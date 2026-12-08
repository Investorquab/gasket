import { describe, expect, it } from "vitest";
import type { Attribution } from "@gasket/sdk";
import { type Probe, buildPlan, checksFor, meets, outcomeOf } from "../src/verify.js";

const base = { defaultBucket: 0, hasSigner: true, control: { signature: "increment(uint256)", args: ["1"] } };

describe("buildPlan", () => {
  it("covers boundary A and B, then B's controls, with the official control last", () => {
    const plan = buildPlan({ ...base, accessMode: "OPEN", officialControl: true });
    expect(plan.map((p) => p.id)).toEqual(["A0", "A1", "A2", "A3a", "A3b", "B1", "B2a", "B2b", "B2c", "B2d", "CTL1", "CTL2"]);
    expect(plan.at(-1)!.payer).toBe("targeted");
    expect(plan.filter((p) => p.payer === "targeted")).toHaveLength(1);
  });

  it("never forces a step from Account B, and B appears only in the controls", () => {
    for (const mode of ["OPEN", "VOUCHER"] as const) {
      const plan = buildPlan({ ...base, accessMode: mode, officialControl: true });
      for (const p of plan.filter((q) => q.from === "B")) {
        expect(p.force).toBe(false);
        expect(p.boundary).toBe("control");
        expect(p.expect).toBe("sponsored-success");
      }
    }
  });

  it("leaves the official control out unless asked", () => {
    const plan = buildPlan({ ...base, accessMode: "OPEN", officialControl: false });
    expect(plan.some((p) => p.payer === "targeted")).toBe(false);
  });

  it("expects the reason that the contract checks first in each access mode", () => {
    const open = buildPlan({ ...base, accessMode: "OPEN", officialControl: false });
    const voucher = buildPlan({ ...base, accessMode: "VOUCHER", officialControl: false });
    const by = (plan: Probe[], id: string) => plan.find((p) => p.id === id)!;
    expect(by(open, "A1").expectReason).toBe("NO_BUCKET");
    expect(by(voucher, "A1").expectReason).toBe("VOUCHER_INVALID");
    expect(by(voucher, "A1").voucherFor).toBe("A");
    expect(by(voucher, "B2c").expectReason).toBe("VOUCHER_MISSING");
    expect(by(voucher, "B2a").voucherFor).toBe("A");
    expect(by(open, "B2a").voucherFor).toBeUndefined();
    expect(by(open, "A3a").expectReason).toBe("GAS_LIMIT_TOO_HIGH");
    expect(by(open, "A3b").expectReason).toBe("VALUE_NOT_ALLOWED");
  });
});

const attr = (over: Partial<Attribution>): Attribution => ({
  hash: "0x01",
  type: "0x53",
  status: "success",
  sender: "0x0000000000000000000000000000000000000001",
  gasUsed: 50_000n,
  effectiveGasPrice: 1n,
  fee: 50_000n,
  value: 0n,
  senderGasDelta: 0n,
  paidBy: "sponsor",
  sponsorEvents: [],
  notes: [],
  ...over,
});

describe("outcomes", () => {
  it("classifies node rejections, sponsored success and revert, and sender-paid", () => {
    expect(outcomeOf({ broadcast: false })).toBe("not-sent");
    expect(outcomeOf({ broadcast: true, rejectedByNode: true, error: "errcode: 170, errmsg: TX_SPONSOR_REFUSED" })).toBe("rejected-by-node");
    expect(outcomeOf({ broadcast: true, attribution: attr({}) })).toBe("sponsored-success");
    expect(outcomeOf({ broadcast: true, attribution: attr({ status: "reverted" }) })).toBe("sponsored-revert");
    expect(outcomeOf({ broadcast: true, attribution: attr({ paidBy: "sender" }) })).toBe("sender-paid");
    expect(outcomeOf({ broadcast: true })).toBe("unknown");
  });

  it("never counts a fee, nonce, funds or format error as a sponsor refusal", () => {
    for (const error of [
      "errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH",
      "errcode: 164, errmsg: TX_SPONSOR_BELOW_WATER_LEVEL",
      "JSON is not a valid request object.",
      "nonce too low",
      "insufficient funds for gas * price + value",
      "transaction underpriced",
      "The request took too long to respond (timed out)",
      "cu limit exceeded; Request too fast per second. Please visit https://zan.top/ and register to unlock more.",
      undefined,
    ]) {
      expect(outcomeOf({ broadcast: true, rejectedByNode: true, error })).toBe("rpc-error");
    }
    expect(meets("refused", "rpc-error")).toBe(false);
    // A failed direct willPay send is always an RPC error, whatever the message says.
    expect(outcomeOf({ broadcast: true, rpcError: true, error: "anything at all" })).toBe("rpc-error");
  });

  it("accepts a refusal shown either way, and nothing else", () => {
    expect(meets("refused", "rejected-by-node")).toBe(true);
    expect(meets("refused", "sender-paid")).toBe(true);
    expect(meets("refused", "sponsored-success")).toBe(false);
    expect(meets("refused", "sponsored-revert")).toBe(false);
    expect(meets("sponsored-revert", "sponsored-revert")).toBe(true);
    expect(meets("self-paid", "sender-paid")).toBe(true);
  });
});

describe("checksFor", () => {
  const plan = buildPlan({ ...base, accessMode: "OPEN", officialControl: false });
  const probe = (id: string) => plan.find((p) => p.id === id)!;

  it("fails a refusal if A's or B's bucket moved", () => {
    const ok = checksFor(probe("A2"), { outcome: "rejected-by-node", remainingBefore: { A: 10n, B: 10n }, remainingAfter: { A: 10n, B: 10n } });
    expect(ok.every((c) => c.pass)).toBe(true);
    const leaked = checksFor(probe("A2"), { outcome: "rejected-by-node", remainingBefore: { A: 10n, B: 10n }, remainingAfter: { A: 9n, B: 10n } });
    expect(leaked.find((c) => c.name === "A untouched")!.pass).toBe(false);
    const bLeak = checksFor(probe("A1"), { outcome: "sender-paid", remainingBefore: { A: 10n, B: 10n }, remainingAfter: { A: 10n, B: 8n } });
    expect(bLeak.find((c) => c.name === "B untouched")!.pass).toBe(false);
  });

  it("fails a refusal if the sponsor emitted Sponsored", () => {
    const c = checksFor(probe("B2c"), {
      outcome: "sender-paid",
      remainingBefore: { A: 1n, B: 1n },
      remainingAfter: { A: 1n, B: 1n },
      attribution: attr({ paidBy: "sender", sponsorEvents: [{ name: "Sponsored", args: {} }] }),
    });
    expect(c.find((x) => x.name === "no approval")!.pass).toBe(false);
  });

  it("requires the sender's own bucket to be charged for an approval, and B's to stay put", () => {
    const good = checksFor(probe("B1"), { outcome: "sponsored-revert", remainingBefore: { A: 10n, B: 10n }, remainingAfter: { A: 7n, B: 10n } });
    expect(good.every((c) => c.pass)).toBe(true);
    const notCharged = checksFor(probe("B1"), { outcome: "sponsored-revert", remainingBefore: { A: 10n, B: 10n }, remainingAfter: { A: 10n, B: 10n } });
    expect(notCharged.find((c) => c.name === "sender bucket charged")!.pass).toBe(false);
  });

  it("requires a direct willPay call to be paid by the sender", () => {
    const paid = checksFor(probe("B2b"), {
      outcome: "sender-paid",
      remainingBefore: { A: 10n, B: 10n },
      remainingAfter: { A: 8n, B: 10n },
      attribution: attr({ type: "0x2", paidBy: "sender", senderGasDelta: 50_000n, sponsorEvents: [{ name: "Sponsored", args: {} }] }),
    });
    expect(paid.every((c) => c.pass)).toBe(true);
  });
});

describe("direct mode (sponsor below the water level)", () => {
  const plan = buildPlan({ ...base, accessMode: "OPEN", officialControl: true, direct: true });
  const by = (id: string) => plan.find((p) => p.id === id);

  it("keeps the A cases and C's refusal as direct calls, and leaves out what needs a real 0x53", () => {
    expect(plan.map((p) => p.id)).toEqual(["A0", "A1", "A2", "A3a", "A3b", "B2b", "B2c", "CTL2"]);
    for (const id of ["A0", "A1", "A2", "A3a", "A3b", "B2b", "B2c"]) expect(by(id)!.kind).toBe("direct-willpay");
    expect(by("CTL2")!.kind).toBe("sponsored"); // the official control uses the funded TargetedSponsor
  });

  it("A0 spoofs the sender and expects WRONG_CALLER", () => {
    expect(by("A0")).toMatchObject({ from: "C", spoofSender: "A", expect: "refused", expectReason: "WRONG_CALLER" });
  });

  it("requires the Refused event to carry the expected reason", () => {
    const run = (reasonCode: string) =>
      checksFor(by("A2")!, {
        outcome: "sender-paid",
        remainingBefore: { A: 1n, B: 1n },
        remainingAfter: { A: 1n, B: 1n },
        attribution: attr({ type: "0x2", paidBy: "sender", senderGasDelta: 50_000n, sponsorEvents: [{ name: "Refused", args: { reasonCode } }] }),
      }).find((c) => c.name === "reason on chain")!.pass;
    expect(run("TARGET_NOT_ALLOWED")).toBe(true);
    expect(run("NO_BUCKET")).toBe(false);
  });
});

