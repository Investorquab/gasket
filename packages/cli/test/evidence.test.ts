import { describe, expect, it } from "vitest";
import { renderProof, scanText } from "../src/evidence.js";

// Made-up values for the test only.
const KEY = "0x1111111111111111111111111111111111111111111111111111111111111234";
const TX = "0xabcdef0000000000000000000000000000000000000000000000000000001234";

describe("scanText", () => {
  it("finds a known key value with or without 0x, in any case", () => {
    expect(scanText("f", `x ${KEY.toUpperCase().replace("0X", "")} y`, [KEY])).toHaveLength(1);
    expect(scanText("f", `"k": "${KEY}"`, [KEY.slice(2)])[0]).toMatchObject({ file: "f", line: 1, kind: "known key" });
  });

  it("finds key assignments with a value", () => {
    expect(scanText(".env", `PRIVATE_KEY_A=${KEY}`, [])[0]!.kind).toBe("key assignment");
    expect(scanText("a.ts", `const DEPLOYER_PRIVATE_KEY = "${KEY.slice(2)}"`, [])).toHaveLength(1);
    // Built at runtime so this fixture does not itself trip the repo scan.
    const phrase = ["MNEMONIC", "="].join("") + Array.from({ length: 12 }, (_, i) => `word${"abcdefghijkl"[i]}`.replace(/\d/g, "")).join(" ");
    expect(scanText("m", phrase, [])).toHaveLength(1);
  });

  it("does not flag transaction hashes, empty templates or anvil's public dev keys", () => {
    expect(scanText("steps.json", `"txHash": "${TX}"`, [KEY])).toHaveLength(0);
    expect(scanText(".env.example", "PRIVATE_KEY_A=\nDEPLOYER_PRIVATE_KEY=", [])).toHaveLength(0);
    const anvil = "PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    expect(scanText("test.ts", anvil, [])).toHaveLength(0);
  });

  it("reports the line number", () => {
    expect(scanText("f", `a\nb\n${KEY}`, [KEY])[0]!.line).toBe(3);
  });
});

const snap = (at: string, block: string, remainingA: string) => ({
  takenAt: at,
  chainId: 688689,
  block: { number: block, timestamp: "0" },
  sponsor: { address: "0x00000000000000000000000000000000000000aa", lockedInRegistry: "50000000000000000", currentEpoch: "1" },
  accounts: [
    { role: "A", address: "0x00000000000000000000000000000000000000a1", balance: "1000000000000000", nonce: 3, bucket: 1, remaining: remainingA },
    { role: "B", address: "0x00000000000000000000000000000000000000b1", balance: "1000000000000000", nonce: 1, bucket: 2, remaining: "2000000000000000" },
  ],
});

describe("renderProof", () => {
  const steps = [
    {
      id: "A2",
      boundary: "A",
      title: "A calls an unlisted target",
      account: "A",
      expected: "refused",
      expectedReason: "TARGET_NOT_ALLOWED",
      outcome: "rejected-by-node",
      error: "sponsor refused\nmore",
      remainingBefore: { A: "2000000000000000", B: "2000000000000000" },
      remainingAfter: { A: "2000000000000000", B: "2000000000000000" },
      checks: [{ name: "A untouched", pass: true, detail: "same" }],
      pass: true,
    },
    {
      id: "B1",
      boundary: "B",
      title: "A calls increment(0)",
      account: "A",
      expected: "sponsored-revert",
      outcome: "sponsored-revert",
      txHash: TX,
      txUrl: `https://atlantic.pharosscan.xyz/tx/${TX}`,
      attribution: { paidBy: "sponsor", fee: "30000000000000", status: "reverted", senderGasDelta: "0", sponsorEvents: [{ name: "Sponsored", args: { bucketId: 1 } }] },
      remainingBefore: { A: "2000000000000000", B: "2000000000000000" },
      remainingAfter: { A: "1600000000000000", B: "2000000000000000" },
      checks: [{ name: "sender bucket charged", pass: true, detail: "dropped" }],
      pass: true,
      note: "expected protocol behaviour",
    },
  ];
  const md = renderProof(snap("t0", "100", "2000000000000000"), steps, snap("t1", "120", "1600000000000000"));

  it("has one row per step with the tx link, the payer and the bucket movement", () => {
    expect(md).toContain("every step passed its checks");
    expect(md).toMatch(/\| B1 A calls increment\(0\) \| A \| \[0xabcdef00…001234\]\(https:\/\/atlantic\.pharosscan\.xyz\/tx\/0xabcdef/);
    expect(md).toContain("| sponsored-revert | sponsor | 0.00003 | 0.002 → 0.0016 | 0.002 (unchanged) | pass |");
    expect(md).toContain("| A2 A calls an unlisted target | A | rejected by node | refused (TARGET_NOT_ALLOWED) | rejected-by-node | nobody |");
  });

  it("explains notes, events and node errors, and shows both snapshots", () => {
    expect(md).toContain("- expected protocol behaviour");
    expect(md).toContain('event `Sponsored` {"bucketId":1}');
    expect(md).toContain("node said: `sponsor refused`");
    expect(md).toContain("blocks 100 to 120");
    expect(md).toMatch(/after the run[\s\S]*\| A \| 0\.001 \| 3 \| 0\.0016 \|/);
  });

  it("flags a failed step", () => {
    const bad = renderProof(snap("t0", "1", "0"), [{ ...steps[0]!, pass: false }], snap("t1", "2", "0"));
    expect(bad).toContain("some steps failed");
    expect(bad).toContain("**fail**");
  });
  it("explains how each refusal is proven and shows the official B control with its quota movement", () => {
    const CH = "0xfa219F1493D5ee63cEbC266327E40F0A299D431B";
    const withOfficial = (block: string, remainingB: string) => ({
      ...snap("t", block, "2000000000000000"),
      official: { sponsor: CH, lockedBalance: "409000000000000000000", allowedTarget: "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983", remainingB },
    });
    const refused = (id: string, events: { name: string; args: Record<string, unknown> }[]) => ({
      id, boundary: "A", title: "probe", account: "C", expected: "refused", expectedReason: id === "A0" ? "WRONG_CALLER" : "NO_BUCKET",
      outcome: "sender-paid", txHash: TX, txUrl: `u/${TX}`,
      attribution: { paidBy: "sender", fee: "40000000000000", status: "reverted", sponsorEvents: events },
      checks: [], pass: true,
    });
    const ctl = {
      id: "CTL2", boundary: "control", title: "B control", account: "B", expected: "sponsored-success", outcome: "sponsored-success",
      txHash: TX, txUrl: `u/${TX}`,
      attribution: {
        paidBy: "sponsor", fee: "34266000000000", status: "success", blockNumber: "115", senderGasDelta: "0", sponsorEvents: [],
        payerCheck: { lockedBefore: "409000000000000000000", lockedAfter: "408999965734000000000", drop: "34266000000000", reconciled: true },
      },
      checks: [], pass: true,
    };
    const out = renderProof(
      withOfficial("100", "10000000000000000"),
      [refused("A0", [{ name: "Refused", args: { reasonCode: "WRONG_CALLER" } }]), refused("A1", []), ctl],
      withOfficial("120", "9946523000000000"),
    );
    expect(out).not.toContain("TargetedSponsor");
    expect(out).toContain(`Official control payer (ChallengeSponsor): [${CH}]`);
    expect(out).toContain("| A0 | WRONG_CALLER | `Refused` event in the receipt | reverted, paid by sender |");
    expect(out).toContain("| A1 | NO_BUCKET | preflight decision (`previewWillPay`) | reverted, paid by sender |");
    expect(out).toContain("status success, block 115, paid by sponsor, fee 0.000034266");
    expect(out).toContain("`remainingBudgetWei` on ChallengeSponsor: 0.01 at block 100 → 0.009946523 at block 120");
    expect(out).toContain("(drop 0.000034266, exactly this transaction's fee)");
    expect(out).toContain("- payer's locked balance: 409 → 408.999965734, drop 0.000034266 (reconciled: equals the sponsor-paid fees in that block)");
  });
});
