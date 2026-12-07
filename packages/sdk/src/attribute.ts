/**
 * Fee attribution: who paid for a transaction, proven per transaction, never from a shared vault balance.
 *
 * Evidence used (as the challenge requires):
 *   - the transaction type (0x53 = sponsored) and its payer field;
 *   - the receipt: status, gasUsed, effectiveGasPrice, so fee = gasUsed * effectiveGasPrice;
 *   - the sender's balance just before and just after the transaction's block;
 *   - the sponsor's own events in the receipt (Gasket: Sponsored / Refused / Struck).
 */
import { type Address, type Hex, type PublicClient, decodeEventLog, getAddress } from "viem";
import { gasketAbi } from "./abi.js";
import { reasonOf } from "./reasons.js";

export type Payer = "sponsor" | "sender" | "unknown";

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
  senderBalanceBefore?: bigint;
  senderBalanceAfter?: bigint;
  /** sender balance change excluding the transferred value: 0 means the sender paid no gas. */
  senderGasDelta?: bigint;
  paidBy: Payer;
  sponsorEvents: { name: string; args: Record<string, unknown> }[];
  notes: string[];
}

export async function attribute(client: PublicClient, hash: Hex): Promise<Attribution> {
  const [tx, receipt] = await Promise.all([
    client.request({ method: "eth_getTransactionByHash", params: [hash] }) as Promise<Record<string, string> | null>,
    client.getTransactionReceipt({ hash }),
  ]);
  if (!tx) throw new Error(`transaction ${hash} not found`);
  const notes: string[] = [];
  const type = tx.type ?? "0x0";
  const sender = getAddress(tx.from!);
  const payerField = tx.payer ? getAddress(tx.payer) : undefined;
  const value = BigInt(tx.value ?? "0x0");
  const fee = receipt.gasUsed * receipt.effectiveGasPrice;

  let senderBalanceBefore: bigint | undefined;
  let senderBalanceAfter: bigint | undefined;
  let senderGasDelta: bigint | undefined;
  try {
    [senderBalanceBefore, senderBalanceAfter] = await Promise.all([
      client.getBalance({ address: sender, blockNumber: receipt.blockNumber - 1n }),
      client.getBalance({ address: sender, blockNumber: receipt.blockNumber }),
    ]);
    // Positive = what the sender lost beyond the value it sent. Other txs by the sender in the same block
    // would also show up here; the note below flags that case.
    senderGasDelta = senderBalanceBefore - senderBalanceAfter - (receipt.status === "success" ? value : 0n);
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
  if (type === "0x53" && payerField) {
    if (senderGasDelta === undefined) paidBy = "sponsor";
    else if (senderGasDelta === 0n) paidBy = "sponsor";
    else if (senderGasDelta === fee) paidBy = "sender";
    else notes.push(`sender balance moved by ${senderGasDelta} wei, not 0 or the fee: another tx in the block?`);
    if (paidBy === "sponsor") notes.push(`sponsored: ${payerField} paid ${fee} wei; the sender paid no gas`);
  } else {
    paidBy = senderGasDelta === undefined || senderGasDelta === fee ? "sender" : "unknown";
    notes.push("not a 0x53 transaction: the sender pays its own gas");
  }
  if (receipt.status === "reverted" && paidBy === "sponsor") {
    notes.push("the call reverted after approval: the sponsor still paid (expected Pharos behaviour)");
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
    senderBalanceBefore,
    senderBalanceAfter,
    senderGasDelta,
    paidBy,
    sponsorEvents,
    notes,
  };
}
