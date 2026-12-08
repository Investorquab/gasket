/**
 * Sponsor funding: is the payer eligible to be used at all?
 *
 * The node refuses every request for a contract payer whose locked balance is below its "water level"
 * (errcode 164, TX_SPONSOR_BELOW_WATER_LEVEL), or that has a withdrawal pending. Per the protocol spec
 * (PharosNetwork/pharos-proposal, sponsored_transaction.md) and the organisers (2026-12-08):
 *
 *     W = M x G x P
 *
 *   M = max transactions per block, read live from the ChainConfig contract (consensus.max_block_txs_size);
 *   P = the payer's gas price cap in the SponsorRegistry (maxGasPriceOf);
 *   G = max gas per transaction. Atlantic's ChainConfig does not expose it. Our own measurements bound it:
 *       10.8M < G <= 50M (docs/research/RESEARCH.md, "the water level scales"). So W is reported as a range,
 *       and the verdict is "unknown" when the locked balance falls inside it. The gas estimate is then the test.
 */
import { type Address, type PublicClient, parseAbi } from "viem";
import { registryAbi } from "./abi.js";

export const CHAIN_CONFIG = "0x3100000000000000000000000000000000000000" as Address;
/** Measured bounds for G (max gas per transaction) on Atlantic, 2026-12-08. Assumption until published. */
export const G_BOUNDS = { low: 10_800_000n, high: 50_000_000n } as const;

const chainConfigAbi = parseAbi(["function getConfigs() view returns ((string key, string value)[])"]);

export interface Funding {
  locked: bigint;
  maxGasPrice: bigint;
  /** M, from ChainConfig; undefined if it could not be read. */
  maxBlockTxs?: bigint;
  /** W for the low and high bound of G. */
  waterLevelLow?: bigint;
  waterLevelHigh?: bigint;
  pendingWithdrawal: bigint;
  verdict: "eligible" | "below-water-level" | "unknown" | "withdrawal-pending" | "no-gas-price-cap";
  detail: string;
}

export async function readMaxBlockTxs(client: PublicClient): Promise<bigint | undefined> {
  try {
    const cfg = await client.readContract({ address: CHAIN_CONFIG, abi: chainConfigAbi, functionName: "getConfigs" });
    const v = cfg.find((c) => c.key === "consensus.max_block_txs_size")?.value;
    return v ? BigInt(v) : undefined;
  } catch {
    return undefined;
  }
}

const phrs = (wei: bigint) => `${Number(wei) / 1e18} PHRS`;

export async function sponsorFunding(client: PublicClient, payer: Address, registry: Address): Promise<Funding> {
  const [locked, maxGasPrice, withdrawal, maxBlockTxs] = await Promise.all([
    client.readContract({ address: registry, abi: registryAbi, functionName: "lockedBalanceOf", args: [payer] }),
    client.readContract({ address: registry, abi: registryAbi, functionName: "maxGasPriceOf", args: [payer] }),
    client.readContract({ address: registry, abi: registryAbi, functionName: "withdrawalOf", args: [payer] }).catch(() => [0n, 0n] as const),
    readMaxBlockTxs(client),
  ]);
  const pendingWithdrawal = withdrawal[0];
  const base = { locked, maxGasPrice, maxBlockTxs, pendingWithdrawal };
  if (maxGasPrice === 0n) {
    return { ...base, verdict: "no-gas-price-cap", detail: "the payer has no gas price cap in the registry (0): every request is refused (errcode 165)" };
  }
  if (pendingWithdrawal > 0n) {
    return { ...base, verdict: "withdrawal-pending", detail: `a withdrawal of ${phrs(pendingWithdrawal)} is pending: the payer is not eligible until it is claimed` };
  }
  if (maxBlockTxs === undefined) {
    return { ...base, verdict: "unknown", detail: `locked ${phrs(locked)}; the water level could not be computed (ChainConfig not readable)` };
  }
  const waterLevelLow = maxBlockTxs * G_BOUNDS.low * maxGasPrice;
  const waterLevelHigh = maxBlockTxs * G_BOUNDS.high * maxGasPrice;
  const range = `water level M x G x P = ${maxBlockTxs} x G x ${maxGasPrice} wei, between ${phrs(waterLevelLow)} and ${phrs(waterLevelHigh)} (G measured between 10.8M and 50M)`;
  const verdict = locked >= waterLevelHigh ? "eligible" : locked < waterLevelLow ? "below-water-level" : "unknown";
  const said =
    verdict === "eligible"
      ? "above it"
      : verdict === "below-water-level"
        ? "below it: the node refuses every request (errcode 164). Lock more PHRS or lower the gas price cap"
        : "inside the range: the gas estimate decides";
  return { ...base, waterLevelLow, waterLevelHigh, verdict, detail: `locked ${phrs(locked)}, ${range}: ${said}` };
}
