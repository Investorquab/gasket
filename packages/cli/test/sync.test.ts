import { describe, expect, it } from "vitest";
import { type SponsorState, planSync, stateFromJson, stateToJson } from "../src/sync.js";

const T = "0x00000000000000000000000000000000000000c1";
const T2 = "0x00000000000000000000000000000000000000c2";
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b1";
const SIGNER = "0x00000000000000000000000000000000000000f1";
const INC = "0x7cf5dab0";
const ZERO = `0x${"0".repeat(64)}` as const;

const state = (over: Partial<SponsorState> = {}): SponsorState => ({
  config: [86400n, 300000n, 1000000000n, 0n, 0n, 0n, 3n, 3600n, 0n, 0n],
  rules: { [`${T}:${INC}`]: { allowed: true, allowValue: false, maxGasLimit: 0n } },
  buckets: { "1": 10n, "2": 10n },
  members: { [A]: 1, [B]: 2 },
  defaultBucket: 0,
  accessMode: 0,
  merkleRoot: ZERO,
  ackTargets: { [T]: true },
  voucherSigner: SIGNER,
  ...over,
});

describe("planSync", () => {
  it("does nothing when the chain already matches the config", () => {
    expect(planSync(state(), state(), state())).toEqual([]);
  });

  it("sets everything on a fresh sponsor, signer before access mode", () => {
    const fresh = state({ rules: {}, buckets: {}, members: {}, ackTargets: {}, voucherSigner: undefined });
    const plan = planSync(state({ accessMode: 1 }), fresh);
    expect(plan.map((a) => a.fn)).toEqual(["setCallRule", "setBucket", "setBucket", "assignBucket", "assignBucket", "setAckTarget", "setVoucherSigner", "setAccessMode"]);
    expect(plan.findIndex((a) => a.fn === "setVoucherSigner")).toBeLessThan(plan.findIndex((a) => a.fn === "setAccessMode"));
  });

  it("names each changed cap", () => {
    const want = state();
    want.config[1] = 400000n;
    const [a] = planSync(want, state());
    expect(a).toMatchObject({ fn: "setConfig" });
    expect(a!.label).toContain("maxGasLimit 300000 -> 400000");
  });

  it("revokes a rule, a member, a bucket and an ack target that were removed from the config", () => {
    const applied = state({
      rules: { ...state().rules, [`${T2}:${INC}`]: { allowed: true, allowValue: false, maxGasLimit: 0n } },
      buckets: { ...state().buckets, "3": 5n },
      members: { ...state().members, [B]: 2 },
      ackTargets: { [T]: true, [T2]: true },
    });
    const onChain = applied; // the chain still holds what was applied last time
    const want = state({ members: { [A]: 1 } }); // T2 rule, bucket 3, B and the T2 ack target are gone
    const plan = planSync(want, onChain, applied);
    const revoke = plan.find((a) => a.fn === "setCallRule") as { target: string; rule: unknown } | undefined;
    expect(revoke?.target.toLowerCase()).toBe(T2);
    expect(revoke?.rule).toEqual({ allowed: false, allowValue: false, maxGasLimit: 0n });
    expect(plan).toContainEqual(expect.objectContaining({ fn: "setBucket", id: 3, budget: 0n }));
    expect(plan).toContainEqual(expect.objectContaining({ fn: "assignBucket", id: 0 }));
    expect(plan).toContainEqual(expect.objectContaining({ fn: "setAckTarget", allowed: false }));
    expect(plan.find((a) => a.fn === "setCallRule")!.label).toContain("removed from config");
  });

  it("cannot see removals without the applied record, and only touches what differs", () => {
    const onChain = state({ ackTargets: { [T]: true, [T2]: true } });
    expect(planSync(state(), onChain)).toEqual([]);
  });

  it("groups member moves by bucket and skips members already in place", () => {
    const C = "0x00000000000000000000000000000000000000c3";
    const plan = planSync(state({ members: { [A]: 2, [B]: 2, [C]: 2 } }), state());
    const moves = plan.filter((a) => a.fn === "assignBucket");
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ id: 2 });
    expect((moves[0] as { accounts: string[] }).accounts).toHaveLength(2);
  });

  it("leaves the voucher signer alone when the config has no signer key", () => {
    expect(planSync(state({ voucherSigner: undefined }), state())).toEqual([]);
  });

  it("round-trips the applied record through JSON", () => {
    const s = state();
    expect(stateFromJson(JSON.parse(JSON.stringify(stateToJson(s))))).toEqual(s);
  });
});
