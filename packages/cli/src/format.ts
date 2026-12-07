import { formatEther, formatGwei } from "viem";
import type { PreflightResult } from "@gasket/sdk";

export const phrs = (wei: bigint) => `${formatEther(wei)} PHRS`;
export const gwei = (wei: bigint) => `${formatGwei(wei)} gwei`;

const mark = { pass: "PASS", fail: "FAIL", skip: "skip" } as const;

export function printPreflight(pf: PreflightResult) {
  for (const s of pf.steps) console.log(`  ${mark[s.status].padEnd(4)}  ${s.name.padEnd(8)} ${s.detail}`);
  console.log(`  gas limit ${pf.gasLimit}, max fee ${gwei(pf.maxFeePerGas)}, reservation ${phrs(pf.reservation)}`);
  console.log(pf.ok ? "  => would be sponsored" : `  => would NOT be sponsored${pf.reason ? ` (${pf.reason.code})` : ""}`);
}

/** JSON.stringify that prints bigints as strings. */
export const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);
