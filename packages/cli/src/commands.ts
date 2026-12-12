import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type Abi,
  type Address,
  type Hex,
  encodeFunctionData,
  parseAbiItem,
  parseEther,
  parseGwei,
  toFunctionSelector,
} from "viem";
import {
  attribute,
  gasketAbi,
  preflight,
  reasonOf,
  registryAbi,
  sendSponsored,
  signVoucher,
  sponsorFunding,
  txUrl,
  voucherFor,
} from "@gasket/sdk";
import { CONFIG_FILE, Ctx, DEFAULT_CONFIG, type Role } from "./context.js";
import { type SponsorState, desiredState, planSync, policyOf, stateFromJson, stateToJson } from "./sync.js";
import { gwei, json, phrs, printPreflight } from "./format.js";

export interface Flags {
  broadcast?: boolean;
  force?: boolean;
  json?: boolean;
  [k: string]: string | boolean | undefined;
}

// ---- artifacts -------------------------------------------------------------------------------------

function artifact(ctx: Ctx, file: string, name: string): { abi: Abi; bytecode: Hex } {
  const candidates = [resolve(ctx.root, "contracts/out"), resolve(ctx.root, "../../contracts/out")];
  for (const dir of candidates) {
    const p = resolve(dir, `${file}/${name}.json`);
    if (existsSync(p)) {
      const a = JSON.parse(readFileSync(p, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
      return { abi: a.abi, bytecode: a.bytecode.object };
    }
  }
  throw new Error(`artifact ${file}/${name}.json not found: run \`forge build\` in contracts/ first`);
}

/** Build a call from a function signature and string arguments ("increment(uint256)" + ["1"]). */
export function encodeCall(signature: string, args: string[]): Hex {
  const item = parseAbiItem(`function ${signature}`) as never as { inputs: { type: string }[] };
  const values = item.inputs.map((inp, i) => {
    const a = args[i] ?? "";
    if (/^u?int/.test(inp.type)) return BigInt(a);
    if (inp.type === "bool") return a === "true";
    return a;
  });
  return encodeFunctionData({ abi: [item], args: values } as unknown as Parameters<typeof encodeFunctionData>[0]);
}

// ---- init ------------------------------------------------------------------------------------------

export function init(ctx: Ctx) {
  if (existsSync(ctx.configPath)) {
    console.log(`${CONFIG_FILE} already exists; not overwriting.`);
  } else {
    writeFileSync(ctx.configPath, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
    console.log(`wrote ${CONFIG_FILE}: edit the rules, caps and buckets, then run \`gasket deploy\`.`);
  }
  const envExample = resolve(ctx.root, ".env.example");
  if (!existsSync(envExample)) {
    writeFileSync(
      envExample,
      [
        "# Copy to .env (git-ignored) and fill in. Never commit real keys, never pass them on the command line.",
        "# A dedicated RPC (ZAN or Alchemy) is recommended: the public one allows about 500 requests per 5 minutes.",
        "PHAROS_RPC_URL=",
        "# Deploys and administers your Gasket sponsor (needs a little PHRS).",
        "DEPLOYER_PRIVATE_KEY=",
        "# Challenge accounts. A: probes. B: clean control only. C: zero-quota stranger.",
        "PRIVATE_KEY_A=",
        "PRIVATE_KEY_B=",
        "PRIVATE_KEY_C=",
        "# Signs vouchers when accessMode is VOUCHER.",
        "VOUCHER_SIGNER_PRIVATE_KEY=",
        "",
      ].join("\n"),
    );
    console.log("wrote .env.example");
  }
}

// ---- deploy ----------------------------------------------------------------------------------------

const deploymentFile = (ctx: Ctx) => resolve(ctx.root, "contracts/deployments", `${ctx.cfg.chainId}.json`);

function readDeployment(ctx: Ctx): Record<string, unknown> | undefined {
  const p = deploymentFile(ctx);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>) : undefined;
}

function writeDeployment(ctx: Ctx, patch: Record<string, unknown>) {
  mkdirSync(resolve(ctx.root, "contracts/deployments"), { recursive: true });
  const prev = readDeployment(ctx);
  // A record for a different sponsor is replaced, not merged: its applied state belongs to that sponsor.
  const base = prev && prev.sponsor === (patch.sponsor ?? ctx.cfg.sponsor) ? prev : {};
  writeFileSync(deploymentFile(ctx), `${json({ ...base, ...patch })}\n`);
}

export async function deploy(ctx: Ctx, flags: Flags) {
  const p = ctx.cfg.policy;
  const policy = policyOf(ctx);
  console.log("Plan:");
  console.log(`  GasketSponsor on chain ${ctx.cfg.chainId}, registry ${ctx.cfg.registry}`);
  console.log(`  caps: gas ${policy.maxGasLimit}, fee ${gwei(policy.maxFeePerGas)}, period = the owner-bumped epoch, strikes ${p.maxStrikes}`);
  if (ctx.cfg.deployCounter) console.log("  + GaslessCounter (GasketAware example target)");
  console.log(`  ${ctx.cfg.callRules.length} call rule(s), ${ctx.cfg.buckets.length} bucket(s), access ${ctx.cfg.accessMode}`);
  console.log("  then the rules, buckets and access settings are applied with the same sync as `gasket configure`");
  if (!flags.broadcast) {
    console.log("\nDry run. Add --broadcast to deploy (needs DEPLOYER_PRIVATE_KEY and a little PHRS).");
    return;
  }

  const w = ctx.wallet("DEPLOYER");
  const owner = ctx.account("DEPLOYER").address;
  const sp = artifact(ctx, "GasketSponsor.sol", "GasketSponsor");
  const r1 = await sendAndWait(ctx, "deploy GasketSponsor",
    w.deployContract({ abi: sp.abi, bytecode: sp.bytecode, args: [ctx.cfg.registry, owner, policy], account: w.account!, chain: ctx.chain }));
  const sponsor = r1.contractAddress!;
  ctx.cfg.sponsor = sponsor;
  ctx.saveConfig();

  if (ctx.cfg.deployCounter) {
    const c = artifact(ctx, "GaslessCounter.sol", "GaslessCounter");
    const r2 = await sendAndWait(ctx, "deploy GaslessCounter",
      w.deployContract({ abi: c.abi, bytecode: c.bytecode, args: [sponsor], account: w.account!, chain: ctx.chain }));
    ctx.cfg.counter = r2.contractAddress!;
    ctx.saveConfig();
  }
  writeDeployment(ctx, { chainId: ctx.cfg.chainId, sponsor, counter: ctx.cfg.counter, registry: ctx.cfg.registry, owner, deployedAt: new Date().toISOString() });

  await sync(ctx, true);
  console.log(`\nDeployed. Sponsor ${sponsor}. Next: \`gasket fund <PHRS> --broadcast\`.`);
}

async function sendAndWait(ctx: Ctx, label: string, hashP: Promise<Hex>) {
  const hash = await hashP;
  const r = await ctx.pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} failed: ${txUrl(hash)}`);
  console.log(`  ${label}: ${txUrl(hash)}`);
  return r;
}

// ---- configure -------------------------------------------------------------------------------------

/** Read the sponsor's live state for every key the config wants or last applied. */
async function readState(ctx: Ctx, sponsor: Address, keys: SponsorState): Promise<SponsorState> {
  const read = <T>(fn: string, args: unknown[] = []) =>
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: fn as never, args: args as never }) as Promise<T>;
  const rules: SponsorState["rules"] = {};
  const buckets: SponsorState["buckets"] = {};
  const members: SponsorState["members"] = {};
  const ackTargets: SponsorState["ackTargets"] = {};
  const [config, defaultBucket, accessMode, merkleRoot, voucherSigner] = await Promise.all([
    read<readonly bigint[]>("config"),
    read<number>("defaultBucketId"),
    read<number>("accessMode"),
    read<Hex>("merkleRoot"),
    read<Address>("voucherSigner"),
  ]);
  await Promise.all([
    ...Object.keys(keys.rules).map(async (k) => {
      const [target, selector] = k.split(":") as [Address, Hex];
      const [allowed, allowValue, maxGasLimit] = await read<readonly [boolean, boolean, bigint]>("callRules", [target, selector]);
      rules[k] = { allowed, allowValue, maxGasLimit: BigInt(maxGasLimit) };
    }),
    ...Object.keys(keys.buckets).map(async (id) => {
      buckets[id] = (await read<readonly [bigint, bigint, bigint]>("buckets", [Number(id)]))[0];
    }),
    ...Object.keys(keys.members).map(async (a) => {
      members[a] = Number((await read<readonly unknown[]>("accounts", [a]))[0]);
    }),
    ...Object.keys(keys.ackTargets).map(async (t) => {
      ackTargets[t] = await read<boolean>("ackTargets", [t]);
    }),
  ]);
  return {
    config: config.map((x) => BigInt(x)),
    rules,
    buckets,
    members,
    defaultBucket: Number(defaultBucket),
    accessMode: Number(accessMode),
    merkleRoot,
    ackTargets,
    voucherSigner: /^0x0{40}$/i.test(voucherSigner) ? undefined : voucherSigner,
  };
}

/** Plan and (with broadcast) apply the config to the deployed sponsor, then record what was applied. */
async function sync(ctx: Ctx, broadcast: boolean) {
  const sponsor = ctx.sponsor();
  const desired = desiredState(ctx);
  const record = readDeployment(ctx);
  const applied = record?.sponsor === sponsor ? stateFromJson(record.applied as Record<string, unknown> | undefined) : undefined;
  const union = (a: Record<string, unknown>, b?: Record<string, unknown>) => ({ ...(b ?? {}), ...a });
  const keys: SponsorState = {
    ...desired,
    rules: union(desired.rules, applied?.rules) as SponsorState["rules"],
    buckets: union(desired.buckets, applied?.buckets) as SponsorState["buckets"],
    members: union(desired.members, applied?.members) as SponsorState["members"],
    ackTargets: union(desired.ackTargets, applied?.ackTargets) as SponsorState["ackTargets"],
  };
  const current = await readState(ctx, sponsor, keys);
  const actions = planSync(desired, current, applied);

  if (!applied) console.log("  note: no applied-state record for this sponsor, so entries removed from the config cannot be detected yet.");
  if (!actions.length) {
    console.log("  The sponsor already matches gasket.config.json.");
  } else {
    console.log(`${broadcast ? "Applying" : "Would apply"} ${actions.length} change(s) to ${sponsor}:`);
    for (const a of actions) console.log(`  - ${a.fn}: ${a.label}`);
  }
  if (!broadcast) return actions;

  const w = ctx.wallet("DEPLOYER");
  const sp = artifact(ctx, "GasketSponsor.sol", "GasketSponsor");
  const call = (fn: string, args: unknown[], label: string) =>
    sendAndWait(ctx, label, w.writeContract({ address: sponsor, abi: sp.abi, functionName: fn as never, args: args as never, account: w.account!, chain: ctx.chain }));
  for (const a of actions) {
    if (a.fn === "setConfig") await call(a.fn, [policyOf(ctx)], a.label);
    else if (a.fn === "setCallRule") await call(a.fn, [a.target, a.selector, a.rule.allowed, a.rule.allowValue, a.rule.maxGasLimit], a.label);
    else if (a.fn === "setBucket") await call(a.fn, [a.id, a.budget], a.label);
    else if (a.fn === "assignBucket") await call(a.fn, [a.accounts, a.id], a.label);
    else if (a.fn === "setDefaultBucket") await call(a.fn, [a.id], a.label);
    else if (a.fn === "setAckTarget") await call(a.fn, [a.target, a.allowed], a.label);
    else if (a.fn === "setVoucherSigner") await call(a.fn, [a.signer], a.label);
    else if (a.fn === "setAccessMode") await call(a.fn, [a.mode, a.root], a.label);
  }
  // Record only what the config declares; keep the previous signer when the config leaves it alone.
  writeDeployment(ctx, { sponsor, applied: stateToJson({ ...desired, voucherSigner: desired.voucherSigner ?? current.voucherSigner }), appliedAt: new Date().toISOString() });
  return actions;
}

/** Make the deployed sponsor match gasket.config.json: caps, call rules, buckets and members, ack targets,
 *  voucher signer and access mode. Shows the plan first; --broadcast sends it (owner only). */
export async function configure(ctx: Ctx, flags: Flags) {
  await sync(ctx, Boolean(flags.broadcast));
  if (!flags.broadcast) console.log("Dry run. Add --broadcast to send (owner only).");
}

// ---- fund ------------------------------------------------------------------------------------------

export async function fund(ctx: Ctx, amount: string | undefined, flags: Flags) {
  if (!amount) throw new Error("usage: gasket fund <amount in PHRS> [--broadcast]");
  const sponsor = ctx.sponsor();
  const value = parseEther(amount);
  console.log(`Lock ${phrs(value)} in the SponsorRegistry for ${sponsor}.`);
  if (!flags.broadcast) return console.log("Dry run. Add --broadcast to send.");
  const w = ctx.wallet("DEPLOYER");
  const hash = await w.writeContract({ address: sponsor, abi: gasketAbi, functionName: "fund", value, account: w.account!, chain: ctx.chain });
  await ctx.pub.waitForTransactionReceipt({ hash });
  const locked = await ctx.pub.readContract({ address: ctx.cfg.registry, abi: registryAbi, functionName: "lockedBalanceOf", args: [sponsor] });
  console.log(`  ${txUrl(hash)}\n  locked balance now ${phrs(locked)}`);
}

// ---- epoch (keeper) --------------------------------------------------------------------------------

/** Advance the sponsor's period marker by one. willPay reads currentEpoch, not the block clock, so a keeper
 *  bumps this on a schedule to roll budgets, rate windows and strike cool-offs forward. Owner only. */
export async function bumpEpochCmd(ctx: Ctx, flags: Flags) {
  const sponsor = ctx.sponsor();
  const cur = (await ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "currentEpoch" })) as bigint;
  console.log(`Bump epoch on ${sponsor}: ${cur} -> ${cur + 1n}`);
  if (!flags.broadcast) return console.log("Dry run. Add --broadcast to send (owner only).");
  const w = ctx.wallet("DEPLOYER");
  const hash = await w.writeContract({ address: sponsor, abi: gasketAbi, functionName: "bumpEpoch", account: w.account!, chain: ctx.chain });
  await ctx.pub.waitForTransactionReceipt({ hash });
  const now = (await ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "currentEpoch" })) as bigint;
  console.log(`  ${txUrl(hash)}\n  current epoch now ${now}`);
}

/** Set the sponsor's period marker directly. Use monotonically. Owner only. */
export async function setEpochCmd(ctx: Ctx, value: string | undefined, flags: Flags) {
  if (value === undefined) throw new Error("usage: gasket set-epoch <n> [--broadcast]");
  const epoch = BigInt(value);
  const sponsor = ctx.sponsor();
  console.log(`Set epoch on ${sponsor} to ${epoch}.`);
  if (!flags.broadcast) return console.log("Dry run. Add --broadcast to send (owner only).");
  const w = ctx.wallet("DEPLOYER");
  const hash = await w.writeContract({ address: sponsor, abi: gasketAbi, functionName: "setEpoch", args: [epoch], account: w.account!, chain: ctx.chain });
  await ctx.pub.waitForTransactionReceipt({ hash });
  console.log(`  ${txUrl(hash)}\n  current epoch now ${epoch}`);
}

// ---- status / check-account -------------------------------------------------------------------------

export async function status(ctx: Ctx, flags: Flags) {
  const sponsor = ctx.sponsor();
  const read = <T>(fn: string, args: unknown[] = []) =>
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: fn as never, args: args as never }) as Promise<T>;
  const [cfg, paused, owner, signer, mode, locked, epoch] = await Promise.all([
    read<readonly bigint[]>("config"),
    read<boolean>("paused"),
    read<Address>("owner"),
    read<Address>("voucherSigner"),
    read<number>("accessMode"),
    read<bigint>("lockedBalance"),
    read<bigint>("currentEpoch"),
  ]);
  const buckets = await Promise.all(
    ctx.cfg.buckets.map(async (b) => ({ id: b.id, state: await read<readonly [bigint, bigint, bigint]>("buckets", [b.id]) })),
  );
  const funding = await sponsorFunding(ctx.pub, sponsor, ctx.cfg.registry);
  const out = { sponsor, owner, paused, accessMode: ["OPEN", "VOUCHER", "MERKLE"][mode], voucherSigner: signer, locked, currentEpoch: epoch, config: cfg, buckets, funding };
  if (flags.json) return console.log(json(out));
  console.log(`Sponsor ${sponsor}  owner ${owner}  ${paused ? "PAUSED" : "active"}  access ${out.accessMode}`);
  console.log(`  locked in registry: ${phrs(locked)}   current epoch: ${epoch}`);
  console.log(`  caps: gas ${cfg[1]}, fee ${gwei(cfg[2] as bigint)}, period ${cfg[0]}s, strikes ${cfg[6]} (cool-off ${cfg[7]}s)`);
  for (const b of buckets) console.log(`  bucket ${b.id}: budget ${phrs(b.state[0])}, spent ${phrs(b.state[1])} in period ${b.state[2]}`);
  console.log(`  funding: ${funding.verdict.toUpperCase()}: ${funding.detail}`);
}

export async function checkAccount(ctx: Ctx, who: string | undefined) {
  if (!who) throw new Error("usage: gasket check-account <address | $A | $B | $C>");
  const addr = ctx.resolve(who);
  const sponsor = ctx.sponsor();
  const [nonce, balance, acct, remaining, bucket] = await Promise.all([
    ctx.pub.getTransactionCount({ address: addr }),
    ctx.pub.getBalance({ address: addr }),
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "accounts", args: [addr] }),
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "remainingBudget", args: [addr] }),
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "bucketOf", args: [addr] }),
  ]);
  console.log(`${addr}`);
  console.log(`  nonce ${nonce}, balance ${phrs(balance)}`);
  console.log(`  bucket ${bucket || "none"}, remaining this period ${phrs(remaining)}`);
  console.log(`  strikes ${acct[4]}, pending ack ${acct[5]}, last sponsored ${acct[3] ? new Date(Number(acct[3]) * 1000).toISOString() : "never"}`);
}

// ---- preflight / send / voucher ----------------------------------------------------------------------

interface CallSpec {
  from: Role;
  to: Address;
  data: Hex;
  payerData?: Hex;
}

async function callSpec(ctx: Ctx, flags: Flags, positional: string[]): Promise<CallSpec> {
  const fromRef = String(flags.from ?? "$A");
  if (!fromRef.startsWith("$")) throw new Error("--from must be a role ($A, $B, $C): the key is read from .env");
  const from = fromRef.slice(1).toUpperCase() as Role;
  const to = ctx.resolve(String(flags.to ?? "counter"));
  const sig = String(flags.sig ?? "increment(uint256)");
  const data = encodeCall(sig, positional.length ? positional : ["1"]);
  let payerData = flags.payerData ? (String(flags.payerData) as Hex) : undefined;
  if (flags.voucher) {
    const v = await issueVoucherFor(ctx, ctx.account(from).address, to, data);
    payerData = v.payerData;
  }
  return { from, to, data, payerData };
}

async function issueVoucherFor(ctx: Ctx, sender: Address, to: Address, data: Hex) {
  const gasCap = BigInt(ctx.cfg.policy.maxGasLimit);
  const feeCap = parseGwei(ctx.cfg.policy.maxFeePerGasGwei);
  const nonce = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
  const epoch = (await ctx.pub.readContract({ address: ctx.sponsor(), abi: gasketAbi, functionName: "currentEpoch" })) as bigint;
  const v = voucherFor({ sender, to, data, maxGasLimit: gasCap, maxFeePerGas: feeCap, expiryEpoch: epoch + 1n, nonce });
  return signVoucher(ctx.account("SIGNER"), ctx.cfg.chainId, ctx.sponsor(), v);
}

export async function preflightCmd(ctx: Ctx, flags: Flags, positional: string[]) {
  const spec = await callSpec(ctx, flags, positional);
  const payer = flags.payer ? ctx.resolve(String(flags.payer)) : ctx.sponsor();
  const pf = await preflight(ctx.pub, { sender: ctx.account(spec.from).address, to: spec.to, data: spec.data, payer, payerData: spec.payerData });
  if (flags.json) return console.log(json(pf));
  console.log(`Preflight: ${spec.from} -> ${spec.to}, payer ${payer}`);
  printPreflight(pf);
}

export async function sendCmd(ctx: Ctx, flags: Flags, positional: string[]) {
  const spec = await callSpec(ctx, flags, positional);
  const payer = flags.payer ? ctx.resolve(String(flags.payer)) : ctx.sponsor();
  if (spec.from === "B" && flags.force) throw new Error("refusing --force with Account B: B is reserved for clean control transactions");
  const res = await sendSponsored(ctx.pub, ctx.account(spec.from), {
    to: spec.to,
    data: spec.data,
    payer,
    payerData: spec.payerData,
    force: Boolean(flags.force),
    dryRun: !flags.broadcast,
  });
  if (flags.json) return console.log(json(res));
  console.log(`Send: ${spec.from} -> ${spec.to}, payer ${payer}`);
  printPreflight(res.preflight);
  if (res.error) console.log(`  ${res.error}`);
  if (res.signed && !res.broadcast) console.log(`  signed ${res.signed.hash} (dry run: add --broadcast to send)`);
  if (res.attribution) printAttribution(res.attribution);
}

export async function voucherCmd(ctx: Ctx, flags: Flags, positional: string[]) {
  const spec = await callSpec(ctx, { ...flags, voucher: false }, positional);
  const forRef = String(flags.for ?? `$${spec.from}`);
  const v = await issueVoucherFor(ctx, ctx.resolve(forRef), spec.to, spec.data);
  console.log(json({ voucher: v.voucher, signature: v.signature, payerData: v.payerData }));
}

// ---- attribute --------------------------------------------------------------------------------------

function printAttribution(a: Awaited<ReturnType<typeof attribute>>) {
  console.log(`  tx ${txUrl(a.hash)}`);
  console.log(`  type ${a.type}, status ${a.status}, gasUsed ${a.gasUsed}, price ${gwei(a.effectiveGasPrice)}, fee ${phrs(a.fee)}`);
  if (a.senderGasDelta !== undefined) console.log(`  sender gas paid: ${phrs(a.senderGasDelta)}`);
  console.log(`  paid by: ${a.paidBy}${a.payerField ? ` (payer ${a.payerField})` : ""}${a.refusedIncluded ? "  [refused but included: the sender paid]" : ""}`);
  if (a.payerCheck) {
    const p = a.payerCheck;
    const verdict = p.reconciled === true ? "reconciled" : p.reconciled === false ? "MISMATCH" : "undecided";
    console.log(`  payer check (block ${a.blockNumber}): locked ${p.lockedBefore} -> ${p.lockedAfter} (drop ${p.drop}), sponsor-paid fees ${p.sponsorPaidTotal} over ${p.txs.length} tx(s): ${verdict}`);
  }
  for (const e of a.sponsorEvents) console.log(`  event ${e.name} ${json(e.args).replace(/\s+/g, " ")}`);
  for (const n of a.notes) console.log(`  note: ${n}`);
}

export async function attributeCmd(ctx: Ctx, hash: string | undefined, flags: Flags) {
  if (!hash) throw new Error("usage: gasket attribute <txHash>");
  const a = await attribute(ctx.pub, hash as Hex);
  if (flags.json) return console.log(json(a));
  printAttribution(a);
}

export { reasonOf };
