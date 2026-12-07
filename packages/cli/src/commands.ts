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
  txUrl,
  voucherFor,
} from "@gasket/sdk";
import { CONFIG_FILE, Ctx, DEFAULT_CONFIG, type Role } from "./context.js";
import { gwei, json, phrs, printPreflight } from "./format.js";

export interface Flags {
  broadcast?: boolean;
  force?: boolean;
  json?: boolean;
  [k: string]: string | boolean | undefined;
}

const ACCESS = { OPEN: 0, VOUCHER: 1, MERKLE: 2 } as const;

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

/** The on-chain Config struct, from the policy in gasket.config.json. */
function policyOf(ctx: Ctx) {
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

export async function deploy(ctx: Ctx, flags: Flags) {
  const p = ctx.cfg.policy;
  const policy = policyOf(ctx);
  console.log("Plan:");
  console.log(`  GasketSponsor on chain ${ctx.cfg.chainId}, registry ${ctx.cfg.registry}`);
  console.log(`  caps: gas ${policy.maxGasLimit}, fee ${gwei(policy.maxFeePerGas)}, period ${p.periodSeconds}s, strikes ${p.maxStrikes}`);
  if (ctx.cfg.deployCounter) console.log("  + GaslessCounter (GasketAware example target)");
  console.log(`  ${ctx.cfg.callRules.length} call rule(s), ${ctx.cfg.buckets.length} bucket(s), access ${ctx.cfg.accessMode}`);
  if (!flags.broadcast) {
    console.log("\nDry run. Add --broadcast to deploy (needs DEPLOYER_PRIVATE_KEY and a little PHRS).");
    return;
  }

  const w = ctx.wallet("DEPLOYER");
  const owner = ctx.account("DEPLOYER").address;
  const send = async (label: string, hashP: Promise<Hex>) => {
    const hash = await hashP;
    const r = await ctx.pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${label} failed: ${txUrl(hash)}`);
    console.log(`  ${label}: ${txUrl(hash)}`);
    return r;
  };

  const sp = artifact(ctx, "GasketSponsor.sol", "GasketSponsor");
  const r1 = await send(
    "deploy GasketSponsor",
    w.deployContract({ abi: sp.abi, bytecode: sp.bytecode, args: [ctx.cfg.registry, owner, policy], account: w.account!, chain: ctx.chain }),
  );
  const sponsor = r1.contractAddress!;
  ctx.cfg.sponsor = sponsor;
  ctx.saveConfig();

  if (ctx.cfg.deployCounter) {
    const c = artifact(ctx, "GaslessCounter.sol", "GaslessCounter");
    const r2 = await send(
      "deploy GaslessCounter",
      w.deployContract({ abi: c.abi, bytecode: c.bytecode, args: [sponsor], account: w.account!, chain: ctx.chain }),
    );
    ctx.cfg.counter = r2.contractAddress!;
    ctx.saveConfig();
  }

  const call = (fn: string, args: unknown[], label: string) =>
    send(label, w.writeContract({ address: sponsor, abi: sp.abi, functionName: fn as never, args: args as never, account: w.account!, chain: ctx.chain }));

  for (const rule of ctx.cfg.callRules) {
    const target = ctx.resolve(rule.target);
    await call("setCallRule", [target, toFunctionSelector(`function ${rule.signature}`), true, rule.allowValue ?? false, BigInt(rule.maxGasLimit ?? 0)], `allow ${rule.signature} on ${target}`);
  }
  for (const b of ctx.cfg.buckets) {
    await call("setBucket", [b.id, parseEther(b.budgetPhrs)], `bucket ${b.id}: ${b.budgetPhrs} PHRS per period`);
    const members = b.accounts.flatMap((a) => {
      try {
        return [ctx.resolve(a)];
      } catch (e) {
        console.log(`  (skipping ${a}: ${(e as Error).message})`);
        return [];
      }
    });
    if (members.length) await call("assignBucket", [members, b.id], `assign ${members.length} account(s) to bucket ${b.id}`);
  }
  if (ctx.cfg.defaultBucket) await call("setDefaultBucket", [ctx.cfg.defaultBucket], `default bucket ${ctx.cfg.defaultBucket}`);
  for (const t of ctx.cfg.ackTargets) await call("setAckTarget", [ctx.resolve(t), true], `ack target ${t}`);
  if (ctx.hasRole("SIGNER")) await call("setVoucherSigner", [ctx.account("SIGNER").address], "voucher signer");
  if (ctx.cfg.accessMode !== "OPEN") {
    await call("setAccessMode", [ACCESS[ctx.cfg.accessMode], ctx.cfg.merkleRoot ?? `0x${"0".repeat(64)}`], `access mode ${ctx.cfg.accessMode}`);
  }

  const dir = resolve(ctx.root, "contracts/deployments");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `${ctx.cfg.chainId}.json`),
    `${json({ chainId: ctx.cfg.chainId, sponsor, counter: ctx.cfg.counter, registry: ctx.cfg.registry, owner, deployedAt: new Date().toISOString() })}\n`,
  );
  console.log(`\nDeployed. Sponsor ${sponsor}. Next: \`gasket fund <PHRS> --broadcast\`.`);
}

// ---- configure -------------------------------------------------------------------------------------

/** Push the policy caps from gasket.config.json to a deployed sponsor (setConfig). Shows what changes first. */
export async function configure(ctx: Ctx, flags: Flags) {
  const sponsor = ctx.sponsor();
  const want = policyOf(ctx);
  const have = await ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "config" });
  const keys = Object.keys(want) as (keyof typeof want)[];
  const changes = keys.filter((k, i) => BigInt(want[k]) !== BigInt(have[i]!));
  if (!changes.length) return console.log("The sponsor's caps already match gasket.config.json.");
  console.log(`Change the caps of ${sponsor}:`);
  for (const k of changes) console.log(`  ${k}: ${have[keys.indexOf(k)]} -> ${want[k]}`);
  if (!flags.broadcast) return console.log("Dry run. Add --broadcast to send setConfig (owner only).");
  const w = ctx.wallet("DEPLOYER");
  const sp = artifact(ctx, "GasketSponsor.sol", "GasketSponsor");
  const hash = await w.writeContract({ address: sponsor, abi: sp.abi, functionName: "setConfig" as never, args: [want] as never, account: w.account!, chain: ctx.chain });
  const r = await ctx.pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`setConfig failed: ${txUrl(hash)}`);
  console.log(`  ${txUrl(hash)}`);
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

// ---- status / check-account -------------------------------------------------------------------------

export async function status(ctx: Ctx, flags: Flags) {
  const sponsor = ctx.sponsor();
  const read = <T>(fn: string, args: unknown[] = []) =>
    ctx.pub.readContract({ address: sponsor, abi: gasketAbi, functionName: fn as never, args: args as never }) as Promise<T>;
  const [cfg, paused, owner, signer, mode, locked, globalSpent] = await Promise.all([
    read<readonly bigint[]>("config"),
    read<boolean>("paused"),
    read<Address>("owner"),
    read<Address>("voucherSigner"),
    read<number>("accessMode"),
    read<bigint>("lockedBalance"),
    read<bigint>("globalSpent"),
  ]);
  const buckets = await Promise.all(
    ctx.cfg.buckets.map(async (b) => ({ id: b.id, state: await read<readonly [bigint, bigint, bigint]>("buckets", [b.id]) })),
  );
  const out = { sponsor, owner, paused, accessMode: ["OPEN", "VOUCHER", "MERKLE"][mode], voucherSigner: signer, locked, globalSpent, config: cfg, buckets };
  if (flags.json) return console.log(json(out));
  console.log(`Sponsor ${sponsor}  owner ${owner}  ${paused ? "PAUSED" : "active"}  access ${out.accessMode}`);
  console.log(`  locked in registry: ${phrs(locked)}   global spent this period: ${phrs(globalSpent)}`);
  console.log(`  caps: gas ${cfg[1]}, fee ${gwei(cfg[2] as bigint)}, period ${cfg[0]}s, strikes ${cfg[6]} (cool-off ${cfg[7]}s)`);
  for (const b of buckets) console.log(`  bucket ${b.id}: budget ${phrs(b.state[0])}, spent ${phrs(b.state[1])} in period ${b.state[2]}`);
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
  const v = voucherFor({ sender, to, data, maxGasLimit: gasCap, maxFeePerGas: feeCap, ttlSeconds: 900, nonce });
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
  console.log(`  paid by: ${a.paidBy}${a.payerField ? ` (payer ${a.payerField})` : ""}`);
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
