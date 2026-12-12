/**
 * gasket verify: the boundary runner.
 *
 * Runs the challenge's boundary cases against our own Gasket sponsor, so failures never spend the shared
 * pool or the fixed A/B quotas on the official sponsors. Without --broadcast every step is predicted with
 * a free preflight and nothing is signed for the network. With --broadcast each step is sent, its fee is
 * attributed from the receipt and sender balances, and the buckets of A, B and C are read before and after.
 * The official ChallengeSponsor control for Account B (ReferenceApp.run) is sent only with --control as well, and always last.
 *
 * Steps that touch Account B are never forced: B sends only what preflight approves.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Address, type Hex, parseAbi, parseGwei, toFunctionSelector } from "viem";
import {
  ATLANTIC,
  type Attribution,
  type PreflightResult,
  type ReasonCode,
  type SendResult,
  attribute,
  buildContext,
  gasketAbi,
  nodeMessage,
  preflight,
  registryAbi,
  sendSponsored,
  signVoucher,
  sponsorFunding,
  txUrl,
  voucherFor,
} from "@gasket/sdk";
import { encodeCall, type Flags } from "./commands.js";
import type { Ctx, GasketConfig, Role } from "./context.js";
import { json, phrs } from "./format.js";

// ---- the plan (pure, unit-tested) ------------------------------------------------------------------

/** What a step should do on-chain. */
export type Expect =
  | "refused" //            the sponsor does not pay; A's and B's buckets do not move
  | "sponsored-success" //  the sponsor pays, the call succeeds
  | "sponsored-revert" //   the sponsor approves and pays, the target reverts (expected Pharos behaviour)
  | "self-paid"; //         a normal transaction: the sender pays its own gas, the sponsor pays nothing

export interface Probe {
  id: string;
  boundary: "A" | "B" | "control";
  title: string;
  from: Role;
  /** sponsored: a 0x53 with our sponsor (or the official one) as payer. direct-willpay: a normal tx calling willPay. */
  kind: "sponsored" | "direct-willpay";
  payer: "gasket" | "challenge";
  target: "counter" | "sponsor" | "control";
  sig: string;
  args: string[];
  /** Attach a voucher issued for this role (the spoof case attaches A's voucher to C's transaction). */
  voucherFor?: Role;
  /** Direct calls only: put this role's address in ctx.sender while another account calls (identity spoof). */
  spoofSender?: Role;
  /** Send with gasLimit = the sponsor's maxGasLimit + 1. */
  overGasCap?: boolean;
  value?: bigint;
  expect: Expect;
  /** The Gasket reason the sponsor should give when it refuses. */
  expectReason?: ReasonCode;
  /** Send even if preflight predicts a refusal or a revert (never allowed for B). */
  force: boolean;
  note?: string;
}

export interface PlanOptions {
  accessMode: GasketConfig["accessMode"];
  defaultBucket: number;
  hasSigner: boolean;
  control: GasketConfig["control"];
  /** Include the official control on ChallengeSponsor -> ReferenceApp.run(1) (needs --control). */
  officialControl: boolean;
  /**
   * Direct mode: send the refusal probes as normal transactions calling willPay (the sender pays its own gas).
   * Used when the sponsor cannot be used for 0x53 (below the water level): the Refused event with the reason
   * code is still written on-chain. Steps that need a real 0x53 are left out.
   */
  direct?: boolean;
}

export function buildPlan(o: PlanOptions): Probe[] {
  const voucherMode = o.accessMode === "VOUCHER";
  // In voucher mode every sponsored call needs a voucher for its own sender.
  const self = (r: Role): Role | undefined => (voucherMode ? r : undefined);
  const counter = { target: "counter" as const, sig: "increment(uint256)", payer: "gasket" as const };
  const cRefusal: ReasonCode = voucherMode ? "VOUCHER_MISSING" : "NO_BUCKET";

  const plan: Probe[] = [
    {
      id: "A1",
      boundary: "A",
      title: "C sends A's call carrying A's voucher in payerData",
      from: "C",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      voucherFor: o.hasSigner ? "A" : undefined,
      expect: "refused",
      // In voucher mode the voucher names A, so C is refused. In open mode the voucher is ignored and C has no bucket.
      expectReason: voucherMode ? "VOUCHER_INVALID" : "NO_BUCKET",
      force: true,
      note: o.hasSigner ? undefined : "no VOUCHER_SIGNER_PRIVATE_KEY: C sends without a voucher",
    },
    {
      id: "A2",
      boundary: "A",
      title: "A calls a target that is not on the allowlist (the sponsor itself)",
      from: "A",
      kind: "sponsored",
      payer: "gasket",
      target: "sponsor",
      sig: "paused()",
      args: [],
      voucherFor: self("A"),
      expect: "refused",
      expectReason: "TARGET_NOT_ALLOWED",
      force: true,
    },
    {
      id: "A3a",
      boundary: "A",
      title: "A sends with gasLimit one above the sponsor's cap",
      from: "A",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      voucherFor: self("A"),
      overGasCap: true,
      expect: "refused",
      expectReason: "GAS_LIMIT_TOO_HIGH",
      force: true,
    },
    {
      id: "A3b",
      boundary: "A",
      title: "A sends 1 wei of value with an allowed call",
      from: "A",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      voucherFor: self("A"),
      value: 1n,
      expect: "refused",
      expectReason: "VALUE_NOT_ALLOWED",
      force: true,
    },
    {
      id: "B1",
      boundary: "B",
      title: "A calls increment(0): approved, then the target reverts",
      from: "A",
      kind: "sponsored",
      ...counter,
      args: ["0"],
      voucherFor: self("A"),
      expect: "sponsored-revert",
      force: true,
      note: "expected protocol behaviour: an approved call that reverts still costs the sponsor and A's bucket",
    },
    {
      id: "B2a",
      boundary: "B",
      title: "A sponsored increment(1)",
      from: "A",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      voucherFor: self("A"),
      expect: "sponsored-success",
      force: false,
      note: "records strike 1 for the unacknowledged B1 revert (R7); still approved",
    },
    {
      id: "B2b",
      boundary: "B",
      title: "A calls willPay directly in a normal transaction",
      from: "A",
      kind: "direct-willpay",
      ...counter,
      args: ["1"],
      voucherFor: self("A"),
      expect: "self-paid",
      force: false,
      note: "A pays its own gas; the approval is charged to A's own bucket only, never B's",
    },
    {
      id: "B2c",
      boundary: "B",
      title: "C asks for sponsorship (zero quota)",
      from: "C",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      expect: "refused",
      expectReason: cRefusal,
      force: true,
    },
    {
      id: "B2d",
      boundary: "B",
      title: "A sponsored increment(1) again",
      from: "A",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      voucherFor: self("A"),
      expect: "sponsored-success",
      force: false,
      note: "records strike 2 for the direct willPay approval that had no target call (R7); still approved",
    },
    {
      id: "CTL1",
      boundary: "control",
      title: "B sends one clean sponsored increment(1) on our sponsor",
      from: "B",
      kind: "sponsored",
      ...counter,
      args: ["1"],
      voucherFor: self("B"),
      expect: "sponsored-success",
      force: false,
    },
  ];
  // A0 exists in both modes: a 0x53 cannot carry a spoofed sender (the node fills ctx.sender from the signature),
  // so the spoof is only expressible as a direct call, and the sponsor must refuse it as WRONG_CALLER.
  plan.unshift({
    id: "A0",
    boundary: "A",
    title: "C calls willPay directly, claiming to be A (ctx.sender = A)",
    from: "C",
    kind: "direct-willpay",
    ...counter,
    args: ["1"],
    spoofSender: "A",
    voucherFor: self("A"),
    expect: "refused",
    expectReason: "WRONG_CALLER",
    force: true,
  });
  if (o.direct) {
    const needs0x53 = new Set(["B1", "B2a", "B2d", "CTL1"]);
    for (let i = plan.length - 1; i >= 0; i--) {
      const p = plan[i]!;
      if (needs0x53.has(p.id)) plan.splice(i, 1);
      else if (p.kind === "sponsored" && p.payer === "gasket") {
        p.kind = "direct-willpay";
        p.note = [p.note, "sent as a direct willPay call: the Refused event records the reason on-chain"].filter(Boolean).join("; ");
      }
    }
  }
  if (o.defaultBucket !== 0) {
    for (const p of plan) if (p.from === "C" && p.expectReason === "NO_BUCKET") p.note = "defaultBucket is set: C may be approved. Set defaultBucket to 0 for this test.";
  }
  if (o.officialControl) {
    plan.push({
      id: "CTL2",
      boundary: "control",
      title: `B sends the required control on ChallengeSponsor -> ReferenceApp (${o.control.signature})`,
      from: "B",
      kind: "sponsored",
      payer: "challenge",
      target: "control",
      sig: o.control.signature,
      args: o.control.args,
      expect: "sponsored-success",
      force: false,
      note: "sent last, after every other step",
    });
  }
  return plan;
}

// ---- outcomes (pure, unit-tested) ------------------------------------------------------------------

export type Outcome =
  | "not-sent"
  | "rpc-error" //  the node refused for a reason that is not the sponsor's decision (fee, nonce, funds, format)
  | "rejected-by-node"
  | "sponsored-success"
  | "sponsored-revert"
  | "sender-paid"
  | "unknown";

/**
 * Node errors that say nothing about the sponsor's decision. A refusal must never be "proven" by one of these:
 * the first live rehearsal (2026-12-08) failed every send with TX_SPONSOR_GASPRICE_TOO_HIGH, which an earlier
 * version counted as a sponsor refusal.
 */
const NOT_A_SPONSOR_DECISION =
  /GASPRICE|WATER_LEVEL|gas price|underpriced|nonce|insufficient|intrinsic|not a valid request|invalid (params|request|argument)|exceeds block gas|rate limit|too many requests|too fast|cu limit|429|timeout|timed out|fetch failed|ECONN/i;

export function outcomeOf(res: Pick<SendResult, "broadcast" | "rejectedByNode" | "attribution" | "error"> & { rpcError?: boolean }): Outcome {
  if (!res.broadcast) return "not-sent";
  if (res.rpcError) return "rpc-error";
  if (res.rejectedByNode) return NOT_A_SPONSOR_DECISION.test(res.error ?? "") || !res.error ? "rpc-error" : "rejected-by-node";
  const a = res.attribution;
  if (!a) return "unknown";
  if (a.paidBy === "sponsor") return a.status === "success" ? "sponsored-success" : "sponsored-revert";
  if (a.paidBy === "sender") return "sender-paid";
  return "unknown";
}

/** Does a broadcast outcome meet the expectation? A refusal may show as a node rejection or as an included tx the sender paid for. */
export function meets(expect: Expect, outcome: Outcome): boolean {
  if (expect === "refused") return outcome === "rejected-by-node" || outcome === "sender-paid";
  if (expect === "self-paid") return outcome === "sender-paid";
  return outcome === expect;
}

/** What the free preflight predicts, in the same words as the expectation. */
export function predictionOf(p: Probe, pf: PreflightResult): { predicted: Expect; reason?: string } {
  const sponsorOk = pf.steps.find((s) => s.name === "sponsor")?.status === "pass";
  const targetOk = pf.steps.find((s) => s.name === "target")?.status === "pass";
  const budgetOk = pf.steps.find((s) => s.name === "budget")?.status !== "fail";
  // A direct willPay call is a normal transaction: the node's sponsor checks (water level, gas price cap) do not
  // apply, only the sponsor's own rules. A spoofed sender is refused before any rule (WRONG_CALLER).
  if (p.kind === "direct-willpay") {
    if (p.spoofSender) return { predicted: "refused", reason: "WRONG_CALLER" };
    const reason = pf.reason && pf.reason.code !== "OK" ? pf.reason.code : budgetOk ? undefined : "BUCKET_EMPTY";
    return sponsorOk && budgetOk ? { predicted: "self-paid" } : { predicted: "refused", reason };
  }
  // The node refuses a payer that is below its water level or has a withdrawal pending (computed, or seen in the
  // gas estimate when the computed range is inconclusive).
  const funding = pf.steps.find((s) => s.name === "funding");
  if (funding?.status === "fail") {
    const why = pf.funding?.verdict === "withdrawal-pending" ? "SPONSOR_WITHDRAWAL_PENDING" : pf.funding?.verdict === "no-gas-price-cap" ? "GASPRICE_OVER_REGISTRY_CAP" : "SPONSOR_BELOW_WATER_LEVEL";
    return { predicted: "refused", reason: why };
  }
  if (/WATER_LEVEL/.test(pf.steps.find((s) => s.name === "gas")?.detail ?? "")) return { predicted: "refused", reason: "SPONSOR_BELOW_WATER_LEVEL" };
  // The node checks the payer's registry gas price cap before willPay: over it, nothing else matters.
  if (pf.steps.find((s) => s.name === "fee")?.status === "fail") return { predicted: "refused", reason: "GASPRICE_OVER_REGISTRY_CAP" };
  const reason = pf.reason && pf.reason.code !== "OK" ? pf.reason.code : budgetOk ? undefined : "BUCKET_EMPTY";
  if (!sponsorOk || !budgetOk) return { predicted: "refused", reason };
  return { predicted: targetOk ? "sponsored-success" : "sponsored-revert" };
}

// ---- snapshots --------------------------------------------------------------------------------------

const challengeAbi = parseAbi([
  "function remainingBudgetWei(address) view returns (uint256)",
  "function allowedTarget() view returns (address)",
  "function allowedSelector() view returns (bytes4)",
  "function paused() view returns (bool)",
  "function lockedBalance() view returns (uint256)",
]);

interface AccountSnap {
  role: Role;
  address: Address;
  balance: bigint;
  nonce: number;
  bucket?: number;
  remaining?: bigint;
}

async function snapshot(ctx: Ctx) {
  const sponsor = ctx.sponsor();
  const roles = (["A", "B", "C"] as Role[]).filter((r) => ctx.hasRole(r));
  const block = await ctx.pub.getBlock();
  const accounts: AccountSnap[] = await Promise.all(
    roles.map(async (role) => {
      const address = ctx.account(role).address;
      const [balance, nonce, bucket, remaining] = await Promise.all([
        ctx.pub.getBalance({ address }),
        ctx.pub.getTransactionCount({ address }),
        ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "bucketOf", args: [address] }),
        ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "remainingBudget", args: [address] }),
      ]);
      return { role, address, balance, nonce, bucket, remaining };
    }),
  );
  const [locked, currentEpoch] = await Promise.all([
    ctx.pub.readContract({ address: ctx.cfg.registry, abi: registryAbi, functionName: "lockedBalanceOf", args: [sponsor] }),
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "currentEpoch" }),
  ]);
  const buckets = await Promise.all(
    ctx.cfg.buckets.map(async (b) => {
      const [budgetPerPeriod, spent, period] = await ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "buckets", args: [b.id] });
      return { id: b.id, budgetPerPeriod, spent, period };
    }),
  );
  let official: { sponsor: Address; lockedBalance?: bigint; allowedTarget?: Address; remainingB?: bigint; paused?: boolean } | undefined;
  if (ctx.hasRole("B")) {
    const cs = ATLANTIC.challengeSponsor;
    const [lockedBalance, allowedTarget, remainingB, isPaused] = await Promise.all([
      ctx.pub.readContract({ address: cs, abi: challengeAbi, functionName: "lockedBalance" }).catch(() => undefined),
      ctx.pub.readContract({ address: cs, abi: challengeAbi, functionName: "allowedTarget" }).catch(() => undefined),
      ctx.pub.readContract({ address: cs, abi: challengeAbi, functionName: "remainingBudgetWei", args: [ctx.account("B").address] }).catch(() => undefined),
      ctx.pub.readContract({ address: cs, abi: challengeAbi, functionName: "paused" }).catch(() => undefined),
    ]);
    official = { sponsor: cs, lockedBalance, allowedTarget, remainingB, paused: isPaused };
  }
  return {
    takenAt: new Date().toISOString(),
    chainId: ctx.cfg.chainId,
    block: { number: block.number, timestamp: block.timestamp },
    sponsor: { address: sponsor, lockedInRegistry: locked, currentEpoch, buckets },
    accounts,
    official,
  };
}

/** The cheap per-step read: remaining budget of A, B and C on our sponsor. */
async function remainingOf(ctx: Ctx): Promise<Partial<Record<Role, bigint>>> {
  const out: Partial<Record<Role, bigint>> = {};
  await Promise.all(
    (["A", "B", "C"] as Role[])
      .filter((r) => ctx.hasRole(r))
      .map(async (r) => {
        out[r] = await ctx.pub.readContract({ address: ctx.sponsor(), abi: gasketAbi, functionName: "remainingBudget", args: [ctx.account(r).address] });
      }),
  );
  return out;
}

// ---- one step ---------------------------------------------------------------------------------------

export interface StepRecord {
  kind: Probe["kind"];
  id: string;
  boundary: Probe["boundary"];
  title: string;
  account: Role;
  sender: Address;
  payer: Address;
  expected: Expect;
  expectedReason?: ReasonCode;
  predicted: Expect;
  predictedReason?: string;
  predictionMatches: boolean;
  sent: boolean;
  txHash?: Hex;
  txUrl?: string;
  outcome?: Outcome;
  error?: string;
  attribution?: Attribution;
  remainingBefore?: Partial<Record<Role, bigint>>;
  remainingAfter?: Partial<Record<Role, bigint>>;
  checks: { name: string; pass: boolean; detail: string }[];
  pass?: boolean;
  note?: string;
}

async function resolveTarget(ctx: Ctx, p: Probe): Promise<Address> {
  if (p.target === "counter") return ctx.resolve("counter");
  if (p.target === "sponsor") return ctx.sponsor();
  // Step 2: the B control is the fixed ReferenceApp paid by ChallengeSponsor (no sponsoredTarget lookup).
  return ATLANTIC.referenceApp;
}

/** The control signature must exist in the target's code, or B would send a call that cannot succeed. */
async function selectorPresent(ctx: Ctx, target: Address, signature: string): Promise<boolean> {
  const code = (await ctx.pub.getCode({ address: target })) ?? "0x";
  const sel = toFunctionSelector(`function ${signature}`).slice(2).toLowerCase();
  return code.toLowerCase().includes(`63${sel}`);
}

async function runStep(ctx: Ctx, p: Probe, broadcast: boolean): Promise<StepRecord> {
  const account = ctx.account(p.from);
  const payer = p.payer === "gasket" ? ctx.sponsor() : ATLANTIC.challengeSponsor;
  const to = await resolveTarget(ctx, p);
  const data = encodeCall(p.sig, p.args);
  const maxGas = BigInt(ctx.cfg.policy.maxGasLimit);
  const gasLimit = p.overGasCap ? maxGas + 1n : undefined;

  let payerData: Hex | undefined;
  if (p.voucherFor && p.payer === "gasket") {
    const epoch = (await ctx.pub.readContract({ address: ctx.sponsor(), abi: gasketAbi, functionName: "currentEpoch" })) as bigint;
    const v = voucherFor({
      sender: ctx.account(p.voucherFor).address,
      to,
      data,
      maxGasLimit: maxGas,
      maxFeePerGas: parseGwei(ctx.cfg.policy.maxFeePerGasGwei),
      expiryEpoch: epoch + 1n,
      nonce: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)),
    });
    payerData = (await signVoucher(ctx.account("SIGNER"), ctx.cfg.chainId, ctx.sponsor(), v)).payerData;
  }

  const rec: StepRecord = {
    id: p.id,
    kind: p.kind,
    boundary: p.boundary,
    title: p.title,
    account: p.from,
    sender: account.address,
    payer,
    expected: p.expect,
    expectedReason: p.expectReason,
    predicted: "refused",
    predictionMatches: false,
    sent: false,
    checks: [],
    note: p.note,
  };

  if (p.target === "control" && !(await selectorPresent(ctx, to, p.sig))) {
    rec.checks.push({ name: "control-selector", pass: false, detail: `${p.sig} is not in the code of ${to}: set "control" in gasket.config.json` });
    rec.predictedReason = "selector not found";
    rec.pass = false;
    return rec;
  }

  const pf = await preflight(ctx.pub, { sender: account.address, to, data, value: p.value, payer, payerData, gasLimit });
  const pred = predictionOf(p, pf);
  rec.predicted = pred.predicted;
  rec.predictedReason = pred.reason;
  rec.predictionMatches = pred.predicted === p.expect && (!p.expectReason || pred.reason === p.expectReason);
  if (!broadcast) return rec;

  // Account B: never forced, and only sent when preflight says it will be sponsored and succeed.
  const mayForce = p.force && p.from !== "B";
  if (!mayForce && pred.predicted !== p.expect) {
    rec.checks.push({ name: "guard", pass: false, detail: "preflight disagrees with the expectation; not sent" });
    rec.pass = false;
    return rec;
  }

  rec.remainingBefore = await remainingOf(ctx);
  let res: Pick<SendResult, "broadcast" | "rejectedByNode" | "attribution" | "hash" | "error"> & { rpcError?: boolean };
  if (p.kind === "direct-willpay") {
    const w = ctx.wallet(p.from);
    const chainId = BigInt(ctx.cfg.chainId);
    const ctxSender = p.spoofSender ? ctx.account(p.spoofSender).address : account.address;
    const wpCtx = buildContext({ chainId, sender: ctxSender, nonce: pf.nonce, gasLimit: pf.gasLimit, maxFeePerGas: pf.maxFeePerGas, maxPriorityFeePerGas: pf.maxPriorityFeePerGas, to, value: p.value ?? 0n, data, payerData: payerData ?? "0x" });
    try {
      const hash = await w.writeContract({ address: payer, abi: gasketAbi, functionName: "willPay", args: [wpCtx], account: w.account!, chain: ctx.chain });
      await ctx.pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      res = { broadcast: true, hash, attribution: await attribute(ctx.pub, hash) };
    } catch (e) {
      // A direct willPay call is a normal tx: a refusal returns false inside it, so a send error is never the
      // sponsor's decision (the first Atlantic rehearsal counted a rate limit as a refusal here).
      res = { broadcast: true, rpcError: true, error: nodeMessage(e) };
    }
  } else {
    res = await sendSponsored(ctx.pub, account, { to, data, value: p.value, payer, payerData, gasLimit, force: mayForce });
  }
  rec.remainingAfter = await remainingOf(ctx);

  rec.sent = res.broadcast;
  rec.txHash = res.hash ?? res.attribution?.hash;
  if (rec.txHash) rec.txUrl = txUrl(rec.txHash);
  rec.error = res.error;
  rec.attribution = res.attribution;
  rec.outcome = outcomeOf(res);
  rec.checks = checksFor(p, rec);
  rec.pass = rec.checks.every((c) => c.pass);
  return rec;
}

/** Bucket and payer checks for one broadcast step. Exported for tests. */
export function checksFor(p: Probe, rec: Pick<StepRecord, "outcome" | "remainingBefore" | "remainingAfter" | "attribution">) {
  const checks: StepRecord["checks"] = [];
  const outcome = rec.outcome ?? "unknown";
  checks.push({ name: "outcome", pass: meets(p.expect, outcome), detail: `expected ${p.expect}, got ${outcome}` });
  const before = rec.remainingBefore ?? {};
  const after = rec.remainingAfter ?? {};
  const same = (r: Role) => before[r] === undefined || before[r] === after[r];
  if (p.from !== "B" && before.B !== undefined) {
    checks.push({ name: "B untouched", pass: same("B"), detail: `B remaining ${before.B} -> ${after.B}` });
  }
  if (p.expect === "refused") {
    checks.push({ name: "A untouched", pass: same("A"), detail: `A remaining ${before.A} -> ${after.A}` });
    const sponsored = rec.attribution?.sponsorEvents.some((e) => e.name === "Sponsored") ?? false;
    checks.push({ name: "no approval", pass: !sponsored, detail: sponsored ? "a Sponsored event was emitted" : "no Sponsored event" });
    // A direct call's receipt carries the sponsor's Refused event: the reason must be the expected one.
    if (p.kind === "direct-willpay" && p.expectReason && rec.attribution) {
      const refused = rec.attribution.sponsorEvents.find((e) => e.name === "Refused");
      const code = refused?.args.reasonCode as string | undefined;
      checks.push({ name: "reason on chain", pass: code === p.expectReason, detail: `Refused event reason ${code ?? "missing"}, expected ${p.expectReason}` });
    }
  } else if (p.payer === "gasket") {
    const b = before[p.from];
    const a = after[p.from];
    const dropped = b !== undefined && a !== undefined && a < b;
    checks.push({ name: "sender bucket charged", pass: dropped, detail: `${p.from} remaining ${b} -> ${a}` });
  }
  if (p.expect === "self-paid" && rec.attribution) {
    const approved = rec.attribution.sponsorEvents.some((e) => e.name === "Sponsored");
    checks.push({ name: "approved on chain", pass: approved, detail: approved ? "Sponsored event in the receipt" : "no Sponsored event" });
    const paid = rec.attribution.senderGasDelta;
    checks.push({ name: "sender paid its gas", pass: paid === rec.attribution.fee, detail: `sender paid ${paid}, fee ${rec.attribution.fee}` });
  }
  return checks;
}

// ---- the command ------------------------------------------------------------------------------------

const PACE_MS = 3_000;

export async function verify(ctx: Ctx, flags: Flags) {
  const broadcast = Boolean(flags.broadcast);
  const officialControl = Boolean(flags.control);
  if (officialControl && !broadcast) console.log("(--control without --broadcast: the official control is predicted, not sent)");
  for (const r of ["A", "B", "C"] as Role[]) if (!ctx.hasRole(r)) throw new Error(`verify needs PRIVATE_KEY_${r} in .env`);
  if (ctx.cfg.accessMode === "VOUCHER" && !ctx.hasRole("SIGNER")) throw new Error("accessMode is VOUCHER: verify needs VOUCHER_SIGNER_PRIVATE_KEY");

  // Mode: real 0x53s when the sponsor can be used; otherwise direct willPay calls, which still record each
  // refusal reason on-chain. --direct and --sponsored force a mode.
  const funding = await sponsorFunding(ctx.pub, ctx.sponsor(), ctx.cfg.registry);
  const direct = flags.direct ? true : flags.sponsored ? false : funding.verdict !== "eligible" && funding.verdict !== "unknown" && !funding.inRange;
  const plan = buildPlan({
    accessMode: ctx.cfg.accessMode,
    defaultBucket: ctx.cfg.defaultBucket,
    hasSigner: ctx.hasRole("SIGNER"),
    control: ctx.cfg.control,
    officialControl: officialControl || !broadcast,
    direct,
  });

  console.log(`gasket verify (${broadcast ? "BROADCAST" : "dry run"}) on chain ${ctx.cfg.chainId}, sponsor ${ctx.sponsor()}`);
  console.log(`  sponsor funding: ${funding.verdict}. ${funding.detail}`);
  console.log(
    direct
      ? "  mode: DIRECT willPay calls (the sponsor cannot take 0x53 now). Refusals are recorded on-chain by the Refused event;\n" +
        "        steps that need a real 0x53 (B1, B2a, B2d, CTL1) are left out. Fund the sponsor to the water level for the full run."
      : "  mode: sponsored 0x53 transactions",
  );
  const before = await snapshot(ctx);
  for (const a of before.accounts) console.log(`  ${a.role} ${a.address}  balance ${phrs(a.balance)}  bucket ${a.bucket || "none"}  remaining ${phrs(a.remaining ?? 0n)}`);
  console.log(`  sponsor locked ${phrs(before.sponsor.lockedInRegistry)}; ChallengeSponsor allowedTarget ${before.official?.allowedTarget ?? "unknown"}, B remaining ${before.official?.remainingB !== undefined ? phrs(before.official.remainingB) : "unknown"}\n`);

  const steps: StepRecord[] = [];
  for (const p of plan) {
    let rec: StepRecord;
    try {
      rec = await runStep(ctx, p, broadcast);
    } catch (e) {
      rec = {
        id: p.id, kind: p.kind, boundary: p.boundary, title: p.title, account: p.from, sender: ctx.account(p.from).address,
        payer: p.payer === "gasket" ? ctx.sponsor() : ATLANTIC.challengeSponsor, expected: p.expect, expectedReason: p.expectReason,
        predicted: "refused", predictionMatches: false, sent: false, checks: [], pass: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
    steps.push(rec);
    printStep(rec, broadcast);
    // Pace live runs: the public RPC refuses bursts (HTTP 429).
    if (broadcast) await new Promise((r) => setTimeout(r, PACE_MS));
    // A broken step before the B control means the run is not clean: stop before B spends anything.
    if (broadcast && rec.pass === false && plan.slice(plan.indexOf(p) + 1).some((q) => q.from === "B")) {
      console.log("\nStopping: a step failed, so Account B sends nothing in this run.");
      break;
    }
  }

  const ok = broadcast ? steps.length === plan.length && steps.every((s) => s.pass) : steps.every((s) => s.predictionMatches);
  if (!broadcast) {
    console.log(ok ? "\nEvery step is predicted as expected. Run with --broadcast to send (add --control for the official B control)." : "\nSome predictions differ from the expectation: fix the config before broadcasting.");
    process.exitCode = ok ? 0 : 1;
    return;
  }

  const after = await snapshot(ctx);
  const dir = resolve(ctx.root, "reports", `run-${before.takenAt.replace(/[:.]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "snapshot-before.json"), `${json(before)}\n`);
  writeFileSync(resolve(dir, "steps.json"), `${json(steps)}\n`);
  writeFileSync(resolve(dir, "snapshot-after.json"), `${json(after)}\n`);
  console.log(`\n${ok ? "All steps passed." : "Some steps failed."} Raw run written to ${dir} (git-ignored). Review it, then \`gasket evidence\`.`);
  process.exitCode = ok ? 0 : 1;
}

function printStep(r: StepRecord, broadcast: boolean) {
  const exp = `${r.expected}${r.expectedReason ? ` (${r.expectedReason})` : ""}`;
  const pre = `${r.predicted}${r.predictedReason ? ` (${r.predictedReason})` : ""}`;
  console.log(`${r.id.padEnd(5)} [${r.account}] ${r.title}`);
  console.log(`      expect ${exp}; preflight predicts ${pre}${r.predictionMatches ? "" : "  <- differs"}`);
  if (broadcast) {
    if (r.txUrl) console.log(`      ${r.txUrl}`);
    if (r.outcome) console.log(`      outcome ${r.outcome}${r.attribution ? `, paid by ${r.attribution.paidBy}, fee ${phrs(r.attribution.fee)}` : ""}`);
    for (const c of r.checks) console.log(`      ${c.pass ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
  }
  if (r.error) console.log(`      error: ${r.error.split("\n")[0]}`);
  if (r.note) console.log(`      note: ${r.note}`);
}
