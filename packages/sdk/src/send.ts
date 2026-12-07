/**
 * Send a sponsored transaction: preflight, sign locally, broadcast, wait, attribute.
 * Refuses to broadcast when preflight fails (unless `force`), because an approved call that reverts still
 * costs the sponsor.
 */
import type { Address, Hex, PublicClient } from "viem";
import type { LocalAccount } from "viem/accounts";
import { type Attribution, attribute } from "./attribute.js";
import { type PreflightResult, preflight } from "./preflight.js";
import { type Signed0x53, sign0x53 } from "./tx0x53.js";

export interface SendInput {
  to: Address;
  data: Hex;
  value?: bigint;
  payer: Address;
  payerData?: Hex;
  gasLimit?: bigint;
  maxFeePerGas?: bigint;
  /** Broadcast even if preflight fails (for deliberate boundary tests). */
  force?: boolean;
  /** Only sign; do not broadcast. */
  dryRun?: boolean;
}

export interface SendResult {
  preflight: PreflightResult;
  signed?: Signed0x53;
  broadcast: boolean;
  /** Set once the node accepted the transaction, even if waiting for the receipt then failed. */
  hash?: Hex;
  /** True when eth_sendRawTransaction itself was refused (the node rejected the transaction). */
  rejectedByNode?: boolean;
  attribution?: Attribution;
  error?: string;
}

export async function sendSponsored(client: PublicClient, account: LocalAccount, input: SendInput): Promise<SendResult> {
  const pf = await preflight(client, { ...input, sender: account.address });
  if (!pf.ok && !input.force) return { preflight: pf, broadcast: false, error: "preflight failed; not sending" };

  const signed = await sign0x53(account, {
    chainId: BigInt(await client.getChainId()),
    nonce: pf.nonce,
    maxPriorityFeePerGas: pf.maxPriorityFeePerGas,
    maxFeePerGas: pf.maxFeePerGas,
    gasLimit: pf.gasLimit,
    to: input.to,
    value: input.value ?? 0n,
    data: input.data,
    payer: input.payer,
    payerData: input.payerData ?? "0x",
  });
  if (input.dryRun) return { preflight: pf, signed, broadcast: false };

  let hash: Hex;
  try {
    hash = (await client.request({ method: "eth_sendRawTransaction", params: [signed.raw] })) as Hex;
  } catch (e) {
    return { preflight: pf, signed, broadcast: true, rejectedByNode: true, error: e instanceof Error ? e.message : String(e) };
  }
  try {
    await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
    return { preflight: pf, signed, broadcast: true, hash, attribution: await attribute(client, hash) };
  } catch (e) {
    return { preflight: pf, signed, broadcast: true, hash, error: e instanceof Error ? e.message : String(e) };
  }
}
