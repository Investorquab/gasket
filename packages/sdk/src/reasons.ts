/**
 * Gasket reason codes. The index of each entry is the on-chain `Reason` value in
 * contracts/src/GasketTypes.sol; a test parses that file and fails if the two drift apart.
 */
export const REASONS = [
  { code: "OK", rule: "-", message: "Approved." },
  { code: "PAUSED", rule: "R9", message: "The sponsor is paused by its owner." },
  { code: "WRONG_CALLER", rule: "-", message: "willPay was called by someone other than the sender." },
  { code: "WRONG_CHAIN", rule: "-", message: "The transaction is for a different chain." },
  { code: "BAD_CALL_COUNT", rule: "-", message: "A sponsored transaction must carry exactly one call." },
  { code: "TARGET_NOT_ALLOWED", rule: "R1", message: "This contract or function is not on the sponsor's allowlist." },
  { code: "VALUE_NOT_ALLOWED", rule: "R1", message: "Sending native value is not allowed for this call." },
  { code: "GAS_LIMIT_TOO_HIGH", rule: "R2", message: "The gas limit is above the sponsor's cap. Lower it and retry." },
  { code: "FEE_TOO_HIGH", rule: "R2", message: "maxFeePerGas is above the sponsor's cap. Lower it and retry." },
  { code: "NO_BUCKET", rule: "R3", message: "This account has no sponsorship budget." },
  { code: "BUCKET_EMPTY", rule: "R3", message: "This account's budget for the current period is used up." },
  { code: "RATE_LIMITED", rule: "R4", message: "Too many sponsored calls in the current window. Wait and retry." },
  { code: "COOLDOWN", rule: "R4", message: "Called again too soon after the last sponsored call. Wait and retry." },
  { code: "VOUCHER_MISSING", rule: "R5", message: "This sponsor needs a voucher in payerData." },
  { code: "VOUCHER_INVALID", rule: "R5", message: "The voucher is not signed by the sponsor's signer, or is for a different call." },
  { code: "VOUCHER_EXPIRED", rule: "R5", message: "The voucher has expired. Ask for a new one." },
  { code: "VOUCHER_USED", rule: "R5", message: "The voucher was already used or revoked." },
  { code: "NOT_ON_ALLOWLIST", rule: "R6", message: "The sender is not on the sponsor's allowlist (missing or bad Merkle proof)." },
  { code: "STRIKED_OUT", rule: "R7", message: "Too many recent sponsored calls reverted. Sponsorship is paused for this account for a while." },
  { code: "GLOBAL_CAP", rule: "R8", message: "The sponsor's total budget for this period is used up." },
  { code: "LOW_BALANCE", rule: "R8", message: "The sponsor's locked balance is too low. The owner needs to top it up." },
] as const;

export type ReasonCode = (typeof REASONS)[number]["code"];

export interface ReasonInfo {
  index: number;
  code: ReasonCode | "UNKNOWN";
  rule: string;
  message: string;
}

export function reasonOf(index: number | bigint): ReasonInfo {
  const i = Number(index);
  const r = REASONS[i];
  return r ? { index: i, ...r } : { index: i, code: "UNKNOWN", rule: "-", message: `Unknown reason code ${i}.` };
}
