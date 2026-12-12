/**
 * Preflight: everything that can be checked before a sponsored transaction is signed, for free.
 *
 * Why it matters on Pharos: once a sponsor approves, the sponsor pays even if the call reverts, and the
 * reservation (gasLimit * maxFeePerGas) is charged against its budget. Catching a bad call before it is
 * sent is the only way to not pay for it.
 *
 * Checks, in order:
 *   1. the target call simulates without reverting (eth_call from the sender);
 *   2. gas is sized with the payer included (eth_estimateGas with payer/payerData, +20%), because willPay
 *      itself costs gas (about 5.3k on Atlantic). The estimate carries an explicit `gas` at the payer's own
 *      gas-limit cap: without one the node runs willPay with the block gas limit, the sponsor refuses it, and
 *      the estimate fails with an empty revert (seen on GasketSponsor and ChallengeSponsor, 2026-12-12);
 *   3. the sponsor approves: previewWillPay on a Gasket sponsor (returns the reason), otherwise an eth_call
 *      of willPay from the sender (verified on Atlantic: it predicts approval exactly and writes nothing).
 *      eth_estimateGas does NOT predict approval: it returns an estimate even for unapproved senders.
 *   4. on a Gasket sponsor, the reservation fits the sender's remaining budget;
 *   5. maxFeePerGas is within the payer's gas price cap in the SponsorRegistry. The node refuses anything above
 *      it (TX_SPONSOR_GASPRICE_TOO_HIGH), and a sponsor that never set a cap has 0, so it can sponsor nothing.
 */
import {
  type Address,
  type Hex,
  type PublicClient,
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionResult,
  encodeFunctionData,
  numberToHex,
} from "viem";
import { gasketAbi, registryAbi, sponsorAbi } from "./abi.js";
import { ATLANTIC, GAS_BUFFER_BPS } from "./constants.js";
import { type Funding, sponsorFunding } from "./funding.js";
import { type ReasonInfo, reasonOf } from "./reasons.js";

export interface PreflightInput {
  sender: Address;
  to: Address;
  data: Hex;
  value?: bigint;
  payer: Address;
  payerData?: Hex;
  /** Use this gas limit instead of estimating. */
  gasLimit?: bigint;
  /** The SponsorRegistry to read the payer's gas price cap from. Default: the payer's own `registry()` if it
   *  is a Gasket sponsor, otherwise the Atlantic registry. */
  registry?: Address;
  /** Use this fee instead of the latest base fee. */
  maxFeePerGas?: bigint;
  /** Gas limit sent with the payer-included estimate. Default: the payer's own cap (Gasket `config` and call
   *  rule, or `maxGasLimitPerTx`), else ESTIMATE_GAS_FALLBACK. */
  estimateGasCap?: bigint;
  maxPriorityFeePerGas?: bigint;
}

export type StepStatus = "pass" | "fail" | "skip";

export interface PreflightStep {
  name: "account" | "target" | "gas" | "fee" | "funding" | "sponsor" | "budget";
  status: StepStatus;
  detail: string;
}

export interface PreflightResult {
  ok: boolean;
  steps: PreflightStep[];
  /** Filled when a Gasket sponsor refused. */
  reason?: ReasonInfo;
  isGasket: boolean;
  nonce: bigint;
  gasLimit: bigint;
  estimatedGas?: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** gasLimit * maxFeePerGas: what the sponsor reserves up front. */
  reservation: bigint;
  remainingBudget?: bigint;
  /** The payer's gas price cap in the SponsorRegistry, when readable. */
  payerMaxGasPrice?: bigint;
  /** The payer's water level and withdrawal state, when readable. */
  funding?: Funding;
}

/** Gas for simulating the target call: the spec's willPay cap, generous for any single call. */
const SIM_GAS = 20_000_000n;

/** Gas sent with the payer-included estimate when the payer's own cap is not readable. */
export const ESTIMATE_GAS_FALLBACK = 200_000n;

const capAbi = [
  { type: "function", name: "maxGasLimitPerTx", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

/**
 * The largest gasLimit the payer will approve for this call, when it says so: a Gasket sponsor's global cap
 * (and the tighter call rule cap, if set), or a starter-kit sponsor's `maxGasLimitPerTx`.
 */
export async function payerGasCap(client: PublicClient, payer: Address, to: Address, data: Hex): Promise<bigint | undefined> {
  try {
    const cfg = (await client.readContract({ address: payer, abi: gasketAbi, functionName: "config" })) as readonly bigint[];
    let cap = BigInt(cfg[1] ?? 0n);
    try {
      const rule = (await client.readContract({
        address: payer,
        abi: gasketAbi,
        functionName: "callRules",
        args: [to, (data.length >= 10 ? data.slice(0, 10) : "0x00000000") as Hex],
      })) as readonly [boolean, boolean, bigint];
      const ruleCap = BigInt(rule[2]);
      if (ruleCap > 0n && (cap === 0n || ruleCap < cap)) cap = ruleCap;
    } catch {
      /* no call rule readable: the global cap stands */
    }
    if (cap > 0n) return cap;
  } catch {
    /* not a Gasket sponsor */
  }
  try {
    const cap = await client.readContract({ address: payer, abi: capAbi, functionName: "maxGasLimitPerTx" });
    if (cap > 0n) return cap;
  } catch {
    /* no readable cap */
  }
  return undefined;
}

/**
 * eth_call at a real fee. Without a gas price, Atlantic runs eth_call with base fee 0, so a sponsor that charges
 * gasLimit x min(maxFee, baseFee + priorityFee) charges nothing and may approve what it would refuse for real
 * (checked on the FaucetSponsor, 2026-12-08). Passing gasPrice gives the real base fee. The sender's balance is
 * raised for this call only (state override), so a sponsored sender with no PHRS can still be simulated.
 */
export async function callAtFee(
  client: PublicClient,
  a: { from: Address; to: Address; data: Hex; value: bigint; gas: bigint; gasPrice: bigint },
): Promise<Hex> {
  const balance = await client.getBalance({ address: a.from });
  return (await client.request({
    method: "eth_call",
    params: [
      { from: a.from, to: a.to, data: a.data, value: numberToHex(a.value), gas: numberToHex(a.gas), gasPrice: numberToHex(a.gasPrice) },
      "latest",
      { [a.from]: { balance: numberToHex(balance + a.gas * a.gasPrice + a.value) } },
    ] as never,
  } as never)) as Hex;
}

export function buildContext(args: {
  chainId: bigint;
  sender: Address;
  nonce: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  to: Address;
  value: bigint;
  data: Hex;
  payerData: Hex;
  maxPriorityFeePerGas?: bigint;
}) {
  // Field order of the protocol spec (see contracts/src/interfaces/ISponsor.sol).
  return {
    chainId: args.chainId,
    sender: args.sender,
    nonce: args.nonce,
    gasLimit: args.gasLimit,
    maxFeePerGas: args.maxFeePerGas,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas ?? 0n,
    calls: [{ to: args.to, value: args.value, data: args.data }],
    payerData: args.payerData,
  } as const;
}

export function revertText(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) return r.reason ?? r.shortMessage;
    // Pharos node errors ("errcode: 164, errmsg: TX_SPONSOR_BELOW_WATER_LEVEL") are only in `details`, and so is
    // a raw-RPC revert ("execution reverted: ..."), which viem's shortMessage reduces to "RPC Request failed.".
    if (/errmsg|revert/i.test(e.details ?? "")) return e.details;
    return e.shortMessage;
  }
  return String(e);
}

export async function preflight(client: PublicClient, input: PreflightInput): Promise<PreflightResult> {
  const steps: PreflightStep[] = [];
  const value = input.value ?? 0n;
  const payerData = input.payerData ?? "0x";
  const chainId = BigInt(await client.getChainId());

  // 1. account. The node refuses a 0x53 from an address that does not exist in state yet: errcode 80004,
  // INVALID_ACCOUNT_ADDRESS (a brand-new wallet, checked live 2026-12-12; nothing is charged). eth_estimateGas
  // does not catch it, so check here: no nonce and no balance means the address has never been touched.
  const nonce = BigInt(await client.getTransactionCount({ address: input.sender, blockTag: "pending" }));
  const senderBalance = nonce === 0n ? await client.getBalance({ address: input.sender }) : undefined;
  if (nonce === 0n && senderBalance === 0n) {
    steps.push({
      name: "account",
      status: "fail",
      detail:
        "the sender has no transactions and no balance, so it does not exist on-chain yet: the node would refuse " +
        "it (errcode 80004, INVALID_ACCOUNT_ADDRESS). Fund it once (a faucet transfer) and try again.",
    });
  } else {
    steps.push({
      name: "account",
      status: "pass",
      detail: `pending nonce ${nonce}${senderBalance !== undefined ? `, balance ${senderBalance} wei` : ""}: the account exists on-chain`,
    });
  }

  // Sponsored txs on Atlantic pay the base fee (1 gwei), while eth_gasPrice suggests 10 gwei. The node refuses a
  // 0x53 priced above its sponsor cap (TX_SPONSOR_GASPRICE_TOO_HIGH, seen 2026-12-08), and real sponsored txs
  // use maxFeePerGas = base fee, so that is the default. eth_gasPrice is only the fallback.
  const maxFeePerGas = input.maxFeePerGas ?? (await client.getBlock()).baseFeePerGas ?? (await client.getGasPrice());
  const maxPriorityFeePerGas = input.maxPriorityFeePerGas ?? 0n;

  // 2. target simulation (at the real fee: see callAtFee)
  let targetOk = true;
  try {
    await callAtFee(client, { from: input.sender, to: input.to, data: input.data, value, gas: SIM_GAS, gasPrice: maxFeePerGas });
    steps.push({ name: "target", status: "pass", detail: "the call simulates without reverting" });
  } catch (e) {
    targetOk = false;
    steps.push({
      name: "target",
      status: "fail",
      detail: `the call would revert (${revertText(e)}). Not sending it: an approved revert still costs the sponsor.`,
    });
  }

  // 3. gas
  let gasLimit = input.gasLimit ?? 0n;
  let estimatedGas: bigint | undefined;
  if (input.gasLimit === undefined) {
    const cap = input.estimateGasCap ?? (await payerGasCap(client, input.payer, input.to, input.data)) ?? ESTIMATE_GAS_FALLBACK;
    try {
      const est = (await client.request({
        method: "eth_estimateGas",
        params: [
          {
            from: input.sender,
            to: input.to,
            data: input.data,
            value: numberToHex(value),
            payer: input.payer,
            payerData,
            gas: numberToHex(cap),
            maxFeePerGas: numberToHex(maxFeePerGas),
            maxPriorityFeePerGas: numberToHex(maxPriorityFeePerGas),
          } as never,
          "latest",
        ],
      } as never)) as Hex;
      estimatedGas = BigInt(est);
      const buffered = (estimatedGas * GAS_BUFFER_BPS + 9_999n) / 10_000n;
      gasLimit = buffered > cap ? cap : buffered;
      steps.push({
        name: "gas",
        status: "pass",
        detail: `estimate ${estimatedGas} with the payer (under its cap ${cap}), limit ${gasLimit}${buffered > cap ? " (+20% clamped to the cap)" : " (+20%)"}`,
      });
    } catch (e) {
      gasLimit = cap < ESTIMATE_GAS_FALLBACK ? cap : ESTIMATE_GAS_FALLBACK;
      steps.push({ name: "gas", status: targetOk ? "fail" : "skip", detail: `estimate failed (${revertText(e)}); fallback ${gasLimit}` });
    }
  } else {
    steps.push({ name: "gas", status: "pass", detail: `gas limit ${gasLimit} (given)` });
  }
  const reservation = gasLimit * maxFeePerGas;

  // 3b. the payer's gas price cap in the registry (the node checks this before willPay)
  let payerMaxGasPrice: bigint | undefined;
  const registry =
    input.registry ??
    (await client.readContract({ address: input.payer, abi: gasketAbi, functionName: "registry" }).catch(() => ATLANTIC.sponsorRegistry));
  try {
    payerMaxGasPrice = await client.readContract({ address: registry, abi: registryAbi, functionName: "maxGasPriceOf", args: [input.payer] });
    const ok = maxFeePerGas <= payerMaxGasPrice;
    steps.push({
      name: "fee",
      status: ok ? "pass" : "fail",
      detail: ok
        ? `maxFeePerGas ${maxFeePerGas} wei is within the payer's registry cap ${payerMaxGasPrice}`
        : payerMaxGasPrice === 0n
          ? "the payer has no gas price cap in the SponsorRegistry (0): the node refuses every request (TX_SPONSOR_GASPRICE_TOO_HIGH)"
          : `maxFeePerGas ${maxFeePerGas} wei is above the payer's registry cap ${payerMaxGasPrice}: the node would refuse it (TX_SPONSOR_GASPRICE_TOO_HIGH)`,
    });
  } catch {
    steps.push({ name: "fee", status: "skip", detail: "the payer's registry gas price cap is not readable here" });
  }

  // 3c. funding: the water level and pending withdrawals (the node checks these before willPay too)
  let funding: Funding | undefined;
  try {
    funding = await sponsorFunding(client, input.payer, registry);
    // Inside the computed range, a successful gas estimate with this payer proves it is above its water level.
    if (estimatedGas !== undefined && (funding.verdict === "unknown" || (funding.verdict === "below-water-level" && funding.inRange))) {
      funding = { ...funding, verdict: "eligible", detail: `${funding.detail.replace(/: inside the range.*$/, "")}: eligible (the gas estimate with this payer passed)` };
    }
    const status = funding.verdict === "eligible" ? "pass" : funding.verdict === "unknown" ? "skip" : "fail";
    steps.push({ name: "funding", status, detail: funding.detail });
  } catch {
    steps.push({ name: "funding", status: "skip", detail: "the payer's registry funding is not readable here" });
  }

  // 4. sponsor approval
  const ctx = buildContext({ chainId, sender: input.sender, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas, to: input.to, value, data: input.data, payerData });
  let isGasket = false;
  let reason: ReasonInfo | undefined;
  let sponsorOk = false;
  try {
    const [approved, code] = await client.readContract({ address: input.payer, abi: gasketAbi, functionName: "previewWillPay", args: [ctx] });
    isGasket = true;
    reason = reasonOf(code);
    sponsorOk = approved;
    steps.push({ name: "sponsor", status: approved ? "pass" : "fail", detail: approved ? "Gasket sponsor approves" : `${reason.code} (${reason.rule}): ${reason.message}` });
  } catch {
    try {
      const data = await callAtFee(client, {
        from: input.sender,
        to: input.payer,
        data: encodeFunctionData({ abi: sponsorAbi, functionName: "willPay", args: [ctx] }),
        value: 0n,
        gas: gasLimit,
        gasPrice: maxFeePerGas,
      });
      sponsorOk = data && data !== "0x" ? decodeFunctionResult({ abi: sponsorAbi, functionName: "willPay", data }) : false;
      steps.push({ name: "sponsor", status: sponsorOk ? "pass" : "fail", detail: sponsorOk ? "willPay approves (eth_call from the sender)" : "willPay refuses (eth_call from the sender)" });
    } catch (e) {
      steps.push({ name: "sponsor", status: "fail", detail: `willPay reverted (${revertText(e)})` });
    }
  }

  // 5. budget (Gasket only)
  let remainingBudget: bigint | undefined;
  if (isGasket) {
    remainingBudget = await client.readContract({ address: input.payer, abi: gasketAbi, functionName: "remainingBudget", args: [input.sender] });
    steps.push({
      name: "budget",
      status: remainingBudget >= reservation ? "pass" : "fail",
      detail: `reservation ${reservation} wei, remaining ${remainingBudget} wei this period`,
    });
  } else {
    steps.push({ name: "budget", status: "skip", detail: "not a Gasket sponsor: budget is not readable in a standard way" });
  }

  const ok = steps.every((s) => s.status !== "fail") && sponsorOk && targetOk;
  return { ok, steps, reason, isGasket, nonce, gasLimit, estimatedGas, maxFeePerGas, maxPriorityFeePerGas, reservation, remainingBudget, payerMaxGasPrice, funding };
}
