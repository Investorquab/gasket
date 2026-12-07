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
 *      itself costs gas (about 5.3k on Atlantic);
 *   3. the sponsor approves: previewWillPay on a Gasket sponsor (returns the reason), otherwise an eth_call
 *      of willPay from the sender (verified on Atlantic: it predicts approval exactly and writes nothing).
 *      eth_estimateGas does NOT predict approval: it returns an estimate even for unapproved senders.
 *   4. on a Gasket sponsor, the reservation fits the sender's remaining budget.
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
import { gasketAbi, sponsorAbi } from "./abi.js";
import { GAS_BUFFER_BPS } from "./constants.js";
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
  /** Use this fee instead of eth_gasPrice. */
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
}

export type StepStatus = "pass" | "fail" | "skip";

export interface PreflightStep {
  name: "account" | "target" | "gas" | "sponsor" | "budget";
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
  contextFlags?: bigint;
}) {
  return {
    chainId: args.chainId,
    sender: args.sender,
    nonce: args.nonce,
    contextFlags: args.contextFlags ?? 0n,
    gasLimit: args.gasLimit,
    maxFeePerGas: args.maxFeePerGas,
    calls: [{ to: args.to, value: args.value, data: args.data }],
    payerData: args.payerData,
  } as const;
}

function revertText(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) return r.reason ?? r.shortMessage;
    return e.shortMessage;
  }
  return String(e);
}

export async function preflight(client: PublicClient, input: PreflightInput): Promise<PreflightResult> {
  const steps: PreflightStep[] = [];
  const value = input.value ?? 0n;
  const payerData = input.payerData ?? "0x";
  const chainId = BigInt(await client.getChainId());

  // 1. account
  const nonce = BigInt(await client.getTransactionCount({ address: input.sender, blockTag: "pending" }));
  steps.push({
    name: "account",
    status: "pass",
    detail:
      `pending nonce ${nonce}. Activation is not inferred from the nonce (a nonce-0 sender was sponsored on ` +
      `Atlantic); the sponsor check below is what decides.`,
  });

  // 2. target simulation
  let targetOk = true;
  try {
    await client.call({ account: input.sender, to: input.to, data: input.data, value });
    steps.push({ name: "target", status: "pass", detail: "the call simulates without reverting" });
  } catch (e) {
    targetOk = false;
    steps.push({
      name: "target",
      status: "fail",
      detail: `the call would revert (${revertText(e)}). Not sending it: an approved revert still costs the sponsor.`,
    });
  }

  // 3. fees and gas
  // Sponsored txs on Atlantic pay the base fee (1 gwei), while eth_gasPrice suggests 10 gwei. The node refuses a
  // 0x53 priced above its sponsor cap (TX_SPONSOR_GASPRICE_TOO_HIGH, seen 2026-12-08), and real sponsored txs
  // use maxFeePerGas = base fee, so that is the default. eth_gasPrice is only the fallback.
  const maxFeePerGas = input.maxFeePerGas ?? (await client.getBlock()).baseFeePerGas ?? (await client.getGasPrice());
  const maxPriorityFeePerGas = input.maxPriorityFeePerGas ?? 0n;
  let gasLimit = input.gasLimit ?? 0n;
  let estimatedGas: bigint | undefined;
  if (input.gasLimit === undefined) {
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
          } as never,
          "latest",
        ],
      } as never)) as Hex;
      estimatedGas = BigInt(est);
      gasLimit = (estimatedGas * GAS_BUFFER_BPS + 9_999n) / 10_000n;
      steps.push({ name: "gas", status: "pass", detail: `estimate ${estimatedGas} with the payer, limit ${gasLimit} (+20%)` });
    } catch (e) {
      gasLimit = 200_000n;
      steps.push({ name: "gas", status: targetOk ? "fail" : "skip", detail: `estimate failed (${revertText(e)}); fallback ${gasLimit}` });
    }
  } else {
    steps.push({ name: "gas", status: "pass", detail: `gas limit ${gasLimit} (given)` });
  }
  const reservation = gasLimit * maxFeePerGas;

  // 4. sponsor approval
  const ctx = buildContext({ chainId, sender: input.sender, nonce, gasLimit, maxFeePerGas, to: input.to, value, data: input.data, payerData });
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
      const res = await client.call({
        account: input.sender,
        to: input.payer,
        data: encodeFunctionData({ abi: sponsorAbi, functionName: "willPay", args: [ctx] }),
      });
      sponsorOk = res.data ? decodeFunctionResult({ abi: sponsorAbi, functionName: "willPay", data: res.data }) : false;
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
  return { ok, steps, reason, isGasket, nonce, gasLimit, estimatedGas, maxFeePerGas, maxPriorityFeePerGas, reservation, remainingBudget };
}
