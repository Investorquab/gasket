/**
 * Sync a deployed GasketSponsor with gasket.config.json: one file is the source of truth.
 *
 * The planner is pure: it compares the state the config wants with the state read from the chain and returns
 * the owner calls that close the gap, in a safe order. It is idempotent (nothing to do when they match), and it
 * revokes what was removed from the config, using the last applied state saved in contracts/deployments/.
 * A mapping cannot be listed on-chain, so without that record removals cannot be detected; the plan says so.
 */
import { type Address, type Hex, getAddress, parseEther, parseGwei, toFunctionSelector } from "viem";
import type { Ctx } from "./context.js";

export const ACCESS_MODES = ["OPEN", "VOUCHER", "MERKLE"] as const;
const ZERO_ROOT = `0x${"0".repeat(64)}` as Hex;

export interface Rule {
  allowed: boolean;
  allowValue: boolean;
  maxGasLimit: bigint;
}

/** Everything configure controls. Keys are lowercase: "target:selector" for rules, addresses elsewhere. */
export interface SponsorState {
  /** The Config struct fields, in contract order. */
  config: bigint[];
  rules: Record<string, Rule>;
  buckets: Record<string, bigint>;
  members: Record<string, number>;
  defaultBucket: number;
  accessMode: number;
  merkleRoot: Hex;
  ackTargets: Record<string, boolean>;
  /** Undefined in the desired state means "leave the signer alone" (no VOUCHER_SIGNER_PRIVATE_KEY). */
  voucherSigner?: Address;
}

export type Action =
  | { fn: "setConfig"; label: string }
  | { fn: "setCallRule"; label: string; target: Address; selector: Hex; rule: Rule }
  | { fn: "setBucket"; label: string; id: number; budget: bigint }
  | { fn: "assignBucket"; label: string; accounts: Address[]; id: number }
  | { fn: "setDefaultBucket"; label: string; id: number }
  | { fn: "setAckTarget"; label: string; target: Address; allowed: boolean }
  | { fn: "setVoucherSigner"; label: string; signer: Address }
  | { fn: "setAccessMode"; label: string; mode: number; root: Hex };

export const CONFIG_FIELDS = [
  "periodSeconds",
  "maxGasLimit",
  "maxFeePerGas",
  "maxCallsPerWindow",
  "windowSeconds",
  "cooldownSeconds",
  "maxStrikes",
  "strikeCooldown",
  "globalCapPerPeriod",
  "minLockedBalance",
] as const;

const OFF: Rule = { allowed: false, allowValue: false, maxGasLimit: 0n };
const sameRule = (a: Rule, b: Rule) => a.allowed === b.allowed && a.allowValue === b.allowValue && a.maxGasLimit === b.maxGasLimit;

/** The calls that turn `current` into `desired`. `applied` is the last state configure wrote, if known. */
export function planSync(desired: SponsorState, current: SponsorState, applied?: SponsorState): Action[] {
  const out: Action[] = [];

  const changed = CONFIG_FIELDS.filter((_, i) => desired.config[i] !== current.config[i]);
  if (changed.length) {
    out.push({ fn: "setConfig", label: `caps: ${changed.map((f) => `${f} ${current.config[CONFIG_FIELDS.indexOf(f)]} -> ${desired.config[CONFIG_FIELDS.indexOf(f)]}`).join(", ")}` });
  }

  // R1 call rules: set what differs, switch off what the config no longer lists.
  const ruleKeys = new Set([...Object.keys(desired.rules), ...Object.keys(applied?.rules ?? {})]);
  for (const key of [...ruleKeys].sort()) {
    const want = desired.rules[key] ?? OFF;
    const have = current.rules[key] ?? OFF;
    if (sameRule(want, have)) continue;
    const [target, selector] = key.split(":") as [string, Hex];
    const what = desired.rules[key] ? (want.allowed ? "allow" : "disallow") : "revoke (removed from config)";
    out.push({ fn: "setCallRule", label: `${what} ${selector} on ${target}`, target: getAddress(target), selector, rule: want });
  }

  // R3 bucket budgets: a removed bucket gets budget 0.
  const bucketIds = new Set([...Object.keys(desired.buckets), ...Object.keys(applied?.buckets ?? {})]);
  for (const id of [...bucketIds].sort((a, b) => Number(a) - Number(b))) {
    const want = desired.buckets[id] ?? 0n;
    if (want === (current.buckets[id] ?? 0n)) continue;
    out.push({ fn: "setBucket", label: `bucket ${id}: budget ${current.buckets[id] ?? 0n} -> ${want} wei per period`, id: Number(id), budget: want });
  }

  // Bucket membership, one call per target bucket. A removed member goes to bucket 0 (no budget).
  const memberKeys = new Set([...Object.keys(desired.members), ...Object.keys(applied?.members ?? {})]);
  const moves = new Map<number, Address[]>();
  for (const addr of [...memberKeys].sort()) {
    const want = desired.members[addr] ?? 0;
    if (want === (current.members[addr] ?? 0)) continue;
    moves.set(want, [...(moves.get(want) ?? []), getAddress(addr)]);
  }
  for (const [id, accounts] of [...moves].sort((a, b) => a[0] - b[0])) {
    out.push({ fn: "assignBucket", label: `${accounts.length} account(s) -> bucket ${id || "none"}`, accounts, id });
  }

  if (desired.defaultBucket !== current.defaultBucket) {
    out.push({ fn: "setDefaultBucket", label: `default bucket ${current.defaultBucket} -> ${desired.defaultBucket}`, id: desired.defaultBucket });
  }

  // R7 ack targets.
  const ackKeys = new Set([...Object.keys(desired.ackTargets), ...Object.keys(applied?.ackTargets ?? {})]);
  for (const t of [...ackKeys].sort()) {
    const want = desired.ackTargets[t] ?? false;
    if (want === (current.ackTargets[t] ?? false)) continue;
    out.push({ fn: "setAckTarget", label: `${want ? "add" : "remove"} ack target ${t}`, target: getAddress(t), allowed: want });
  }

  // The signer before the access mode: switching to VOUCHER first would refuse everyone until the signer is set.
  if (desired.voucherSigner && desired.voucherSigner.toLowerCase() !== (current.voucherSigner ?? "").toLowerCase()) {
    out.push({ fn: "setVoucherSigner", label: `voucher signer ${current.voucherSigner ?? "none"} -> ${desired.voucherSigner}`, signer: desired.voucherSigner });
  }
  if (desired.accessMode !== current.accessMode || desired.merkleRoot.toLowerCase() !== current.merkleRoot.toLowerCase()) {
    out.push({
      fn: "setAccessMode",
      label: `access ${ACCESS_MODES[current.accessMode]} -> ${ACCESS_MODES[desired.accessMode]}${desired.merkleRoot !== ZERO_ROOT ? ` (root ${desired.merkleRoot})` : ""}`,
      mode: desired.accessMode,
      root: desired.merkleRoot,
    });
  }
  return out;
}

// ---- building the desired state from the config file ------------------------------------------------

/** The Config struct, from gasket.config.json. */
export function policyOf(ctx: Ctx) {
  const p = ctx.cfg.policy;
  return {
    periodSeconds: BigInt(p.periodSeconds),
    maxGasLimit: BigInt(p.maxGasLimit),
    maxFeePerGas: parseGwei(p.maxFeePerGasGwei),
    maxCallsPerWindow: p.maxCallsPerWindow,
    windowSeconds: BigInt(p.windowSeconds),
    cooldownSeconds: BigInt(p.cooldownSeconds),
    maxStrikes: p.maxStrikes,
    strikeCooldown: BigInt(p.strikeCooldown),
    globalCapPerPeriod: parseEther(p.globalCapPerPeriodPhrs),
    minLockedBalance: parseEther(p.minLockedBalancePhrs),
  };
}

export function desiredState(ctx: Ctx): SponsorState {
  const policy = policyOf(ctx);
  const rules: Record<string, Rule> = {};
  for (const r of ctx.cfg.callRules) {
    const key = `${ctx.resolve(r.target).toLowerCase()}:${toFunctionSelector(`function ${r.signature}`)}`;
    rules[key] = { allowed: r.allowed ?? true, allowValue: r.allowValue ?? false, maxGasLimit: BigInt(r.maxGasLimit ?? 0) };
  }
  const buckets: Record<string, bigint> = {};
  const members: Record<string, number> = {};
  for (const b of ctx.cfg.buckets) {
    buckets[String(b.id)] = parseEther(b.budgetPhrs);
    for (const a of b.accounts) {
      try {
        members[ctx.resolve(a).toLowerCase()] = b.id;
      } catch (e) {
        console.log(`  (skipping ${a}: ${(e as Error).message})`);
      }
    }
  }
  const ackTargets: Record<string, boolean> = {};
  for (const t of ctx.cfg.ackTargets) ackTargets[ctx.resolve(t).toLowerCase()] = true;
  return {
    config: CONFIG_FIELDS.map((f) => BigInt(policy[f])),
    rules,
    buckets,
    members,
    defaultBucket: ctx.cfg.defaultBucket,
    accessMode: ACCESS_MODES.indexOf(ctx.cfg.accessMode),
    merkleRoot: ctx.cfg.merkleRoot ?? ZERO_ROOT,
    ackTargets,
    voucherSigner: ctx.hasRole("SIGNER") ? ctx.account("SIGNER").address : undefined,
  };
}

// ---- the applied-state record ------------------------------------------------------------------------

export const stateToJson = (s: SponsorState) => JSON.parse(JSON.stringify(s, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

export function stateFromJson(j: Record<string, unknown> | undefined): SponsorState | undefined {
  if (!j) return undefined;
  const s = j as unknown as SponsorState & { config: string[]; buckets: Record<string, string>; rules: Record<string, Rule & { maxGasLimit: string }> };
  return {
    ...s,
    config: s.config.map((x) => BigInt(x)),
    buckets: Object.fromEntries(Object.entries(s.buckets).map(([k, v]) => [k, BigInt(v)])),
    rules: Object.fromEntries(Object.entries(s.rules).map(([k, r]) => [k, { ...r, maxGasLimit: BigInt(r.maxGasLimit) }])),
  };
}
