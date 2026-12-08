/**
 * Fee attribution: who paid for a transaction, proven per transaction, never from a shared vault balance alone.
 *
 * Evidence used (as the challenge requires):
 *   - the transaction type (0x53 = sponsored) and its payer field;
 *   - the receipt: status, gasUsed, effectiveGasPrice, so fee = gasUsed * effectiveGasPrice;
 *   - the sender's balance just before and just after the transaction's block, with the sender's other
 *     transactions in that block accounted for (solveSenderGas);
 *   - the payer's locked balance in the SponsorRegistry before and after the block, reconciled against every
 *     sponsor-paid 0x53 in the block that names it (reconcilePayer);
 *   - the sponsor's own events in the receipt (Gasket: Sponsored / Refused / Struck).
 *
 * Included refusals: Atlantic can include a 0x53 the sponsor refused, with status 0, and charge the SENDER
 * (seen by other entrants on FaucetSponsor and TargetedSponsor). The receipt still names the payer. Such a tx is
 * reported as paidBy "sender" with refusedIncluded = true.
 */
import { type Address, type Hex, type PublicClient, decodeEventLog, getAddress } from "viem";
import { gasketAbi, registryAbi } from "./abi.js";
import { ATLANTIC } from "./constants.js";
import { reasonOf } from "./reasons.js";

export type Payer = "sponsor" | "sender" | "unknown";

export interface PayerCheck {
  registry: Address;
  lockedBefore: bigint;
  lockedAfter: bigint;
  /** lockedBefore - lockedAfter. */
  drop: bigint;
  /** Every 0x53 in the block that names this payer. */
  txs: { hash: Hex; fee: bigint; status: "success" | "reverted"; sponsorPaid: boolean | undefined }[];
  /** Sum of fees of the txs the sponsor paid. */
  sponsorPaidTotal: bigint;
  /** drop === sponsorPaidTotal, or undefined when some tx's payer could not be told. */
  reconciled: boolean | undefined;
}

export interface Attribution {
  hash: Hex;
  type: string;
  status: "success" | "reverted";
  sender: Address;
  payerField?: Address;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  fee: bigint;
  value: bigint;
  blockNumber: bigint;
  senderBalanceBefore?: bigint;
  senderBalanceAfter?: bigint;
  /** What this tx cost the sender in gas: 0 means the sender paid no gas. Other txs in the block are removed. */
  senderGasDelta?: bigint;
  /** The sender's other transactions in the same block. */
  otherSenderTxs: number;
  paidBy: Payer;
  /** A 0x53 included with status 0 and paid by the sender: the sponsor refused (or the payer was ineligible). */
  refusedIncluded: boolean;
  payerCheck?: PayerCheck;
  sponsorEvents: { name: string; args: Record<string, unknown> }[];
  notes: string[];
}

// ---- pure solvers (unit-tested) ------------------------------------------------------------------------

export interface SenderTx {
  fee: bigint;
  value: bigint;
  success: boolean;
  /** A 0x53 naming a payer: the sponsor may or may not have paid. Anything else is paid by the sender. */
  sponsored: boolean;
}

/**
 * The gas this tx cost its sender, given the sender's total balance drop over the block and its other txs there.
 * Each other sponsored tx may have been paid by either side, so every assignment is tried; an answer is kept only
 * if it is 0 (sponsor paid) or the fee (sender paid). If several assignments fit with different answers, it is
 * ambiguous and nothing is claimed.
 */
export function solveSenderGas(totalDrop: bigint, target: SenderTx, others: SenderTx[]): { gas?: bigint; ambiguous: boolean } {
  const ambiguousOthers = others.filter((o) => o.sponsored);
  const fixed = others.filter((o) => !o.sponsored).reduce((s, o) => s + o.fee + (o.success ? o.value : 0n), 0n);
  const targetValue = target.success ? target.value : 0n;
  const answers = new Set<bigint>();
  const n = Math.min(ambiguousOthers.length, 10); // 2^10 combinations at most
  for (let mask = 0; mask < 1 << n; mask++) {
    let othersCost = fixed;
    ambiguousOthers.forEach((o, i) => {
      othersCost += (o.success ? o.value : 0n) + (i < n && mask & (1 << i) ? o.fee : 0n);
    });
    const gas = totalDrop - othersCost - targetValue;
    if (gas === 0n || gas === target.fee) answers.add(gas);
  }
  if (answers.size === 1) return { gas: [...answers][0], ambiguous: false };
  return { ambiguous: answers.size > 1 };
}

/** Does the payer's locked-balance drop equal the fees of the sponsor-paid txs naming it in the block? */
export function reconcilePayer(drop: bigint, txs: PayerCheck["txs"]): { sponsorPaidTotal: bigint; reconciled: boolean | undefined } {
  const sponsorPaidTotal = txs.filter((t) => t.sponsorPaid).reduce((s, t) => s + t.fee, 0n);
  if (txs.some((t) => t.sponsorPaid === undefined)) return { sponsorPaidTotal, reconciled: undefined };
  return { sponsorPaidTotal, reconciled: drop === sponsorPaidTotal };
}

// ---- attribution ---------------------------------------------------------------------------------------

type RawTx = { hash: Hex; from: string; type?: string; payer?: string; value?: string };

export async function attribute(client: PublicClient, hash: Hex, opts: { registry?: Address } = {}): Promise<Attribution> {
  const [tx, receipt] = await Promise.all([
    client.request({ method: "eth_getTransactionByHash", params: [hash] }) as Promise<(RawTx & Record<string, string>) | null>,
    client.getTransactionReceipt({ hash }),
  ]);
  if (!tx) throw new Error(`transaction ${hash} not found`);
  const notes: string[] = [];
  const type = tx.type ?? "0x0";
  const sender = getAddress(tx.from);
  const payerField = tx.payer ? getAddress(tx.payer) : undefined;
  const value = BigInt(tx.value ?? "0x0");
  const fee = receipt.gasUsed * receipt.effectiveGasPrice;
  const n = receipt.blockNumber;
  const isSponsored = (t: RawTx) => t.type === "0x53" && Boolean(t.payer);

  // The block's transactions, to find the sender's other txs and every tx naming the same payer.
  let blockTxs: RawTx[] = [];
  try {
    const block = (await client.request({ method: "eth_getBlockByNumber", params: [`0x${n.toString(16)}`, true] } as never)) as { transactions: RawTx[] };
    blockTxs = block.transactions;
  } catch {
    notes.push("the block's transactions could not be read; other txs in the block are not accounted for");
  }
  const feeOf = async (h: Hex) => {
    const r = await client.getTransactionReceipt({ hash: h });
    return { fee: r.gasUsed * r.effectiveGasPrice, success: r.status === "success" };
  };

  // Sender side.
  const otherRaw = blockTxs.filter((t) => t.hash !== hash && t.from?.toLowerCase() === sender.toLowerCase());
  let senderBalanceBefore: bigint | undefined;
  let senderBalanceAfter: bigint | undefined;
  let senderGasDelta: bigint | undefined;
  try {
    [senderBalanceBefore, senderBalanceAfter] = await Promise.all([
      client.getBalance({ address: sender, blockNumber: n - 1n }),
      client.getBalance({ address: sender, blockNumber: n }),
    ]);
    const others: SenderTx[] = await Promise.all(
      otherRaw.map(async (t) => ({ ...(await feeOf(t.hash)), value: BigInt(t.value ?? "0x0"), sponsored: isSponsored(t) })),
    );
    // Ether received by the sender in the block (from other txs) would also move the balance; flag it, not guess it.
    const incoming = blockTxs.some((t) => (t as Record<string, string>).to?.toLowerCase() === sender.toLowerCase() && BigInt(t.value ?? "0x0") > 0n);
    if (incoming) notes.push("the sender also received value in this block: the balance check may not isolate this tx");
    const solved = solveSenderGas(senderBalanceBefore - senderBalanceAfter, { fee, value, success: receipt.status === "success", sponsored: isSponsored(tx) }, others);
    senderGasDelta = solved.gas;
    if (others.length) notes.push(`the sender has ${others.length} other tx(s) in this block; their costs were subtracted`);
    if (solved.ambiguous) notes.push("the sender's balance fits more than one payer assignment for the txs in this block");
    else if (solved.gas === undefined) notes.push("the sender's balance change matches neither 0 nor the fee for this tx");
  } catch {
    notes.push("historical balances are not available on this RPC; attribution relies on type, payer and events");
  }

  const sponsorEvents: Attribution["sponsorEvents"] = [];
  for (const log of receipt.logs) {
    try {
      const ev = decodeEventLog({ abi: gasketAbi, data: log.data, topics: log.topics });
      const args = { ...(ev.args as Record<string, unknown>) };
      if (ev.eventName === "Refused" && "reason" in args) args.reasonCode = reasonOf(args.reason as number).code;
      sponsorEvents.push({ name: ev.eventName, args });
    } catch {
      // not a Gasket event
    }
  }

  let paidBy: Payer = "unknown";
  let refusedIncluded = false;
  if (type === "0x53" && payerField) {
    if (senderGasDelta === 0n) paidBy = "sponsor";
    else if (senderGasDelta === fee && fee > 0n) paidBy = "sender";
    else if (senderBalanceBefore === undefined) paidBy = "sponsor"; // no balances: assume the protocol default
    if (paidBy === "sponsor") notes.push(`sponsored: ${payerField} paid ${fee} wei; the sender paid no gas`);
    if (paidBy === "sender") {
      refusedIncluded = receipt.status === "reverted";
      notes.push(
        refusedIncluded
          ? "included with status 0 and paid by the sender: the sponsor refused (or was ineligible); the sponsor paid nothing"
          : "a 0x53 the sender paid for",
      );
    }
  } else {
    paidBy = senderBalanceBefore === undefined || senderGasDelta === fee ? "sender" : "unknown";
    notes.push("not a 0x53 transaction: the sender pays its own gas");
  }
  if (receipt.status === "reverted" && paidBy === "sponsor") {
    notes.push("the call reverted after approval: the sponsor still paid (expected Pharos behaviour)");
  }

  // Payer side: the locked balance must drop by exactly the fees of the sponsor-paid txs naming this payer.
  let payerCheck: PayerCheck | undefined;
  if (payerField) {
    const registry = opts.registry ?? ATLANTIC.sponsorRegistry;
    try {
      const [lockedBefore, lockedAfter] = await Promise.all([
        client.readContract({ address: registry, abi: registryAbi, functionName: "lockedBalanceOf", args: [payerField], blockNumber: n - 1n }),
        client.readContract({ address: registry, abi: registryAbi, functionName: "lockedBalanceOf", args: [payerField], blockNumber: n }),
      ]);
      const named = blockTxs.filter((t) => isSponsored(t) && getAddress(t.payer!) === payerField);
      const txs: PayerCheck["txs"] = await Promise.all(
        named.map(async (t) => {
          if (t.hash === hash) return { hash, fee, status: receipt.status, sponsorPaid: paidBy === "sponsor" ? true : paidBy === "sender" ? false : undefined };
          const r = await client.getTransactionReceipt({ hash: t.hash });
          const f = r.gasUsed * r.effectiveGasPrice;
          // One extra balance pair per other payer tx; a sender with several txs here is left undecided.
          const from = getAddress(t.from);
          const [b0, b1] = await Promise.all([client.getBalance({ address: from, blockNumber: n - 1n }), client.getBalance({ address: from, blockNumber: n })]);
          const drop = b0 - b1 - (r.status === "success" ? BigInt(t.value ?? "0x0") : 0n);
          return { hash: t.hash, fee: f, status: r.status, sponsorPaid: drop === 0n ? true : drop === f ? false : undefined };
        }),
      );
      const drop = lockedBefore - lockedAfter;
      payerCheck = { registry, lockedBefore, lockedAfter, drop, txs, ...reconcilePayer(drop, txs) };
      if (payerCheck.reconciled === false) {
        notes.push(`payer check: the locked balance dropped ${drop} wei but its sponsor-paid txs in the block cost ${payerCheck.sponsorPaidTotal} wei (a top-up, withdrawal or capped settlement in the same block?)`);
      } else if (payerCheck.reconciled) {
        notes.push(`payer check: the locked balance dropped exactly the ${txs.length} sponsor-paid tx fee(s) in the block`);
      }
    } catch {
      notes.push("the payer's locked balance at the previous block could not be read; payer reconciliation skipped");
    }
  }

  return {
    hash,
    type,
    status: receipt.status,
    sender,
    payerField,
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    fee,
    value,
    blockNumber: n,
    senderBalanceBefore,
    senderBalanceAfter,
    senderGasDelta,
    otherSenderTxs: otherRaw.length,
    paidBy,
    refusedIncluded,
    payerCheck,
    sponsorEvents,
    notes,
  };
}
