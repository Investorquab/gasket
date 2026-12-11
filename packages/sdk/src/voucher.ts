/**
 * Gasket vouchers (rule R5): an EIP-712 permission for exactly one sponsored call, carried in payerData.
 * The typed data must match GasketSponsor.VOUCHER_TYPEHASH and the domain ("Gasket", "1", chainId, sponsor).
 */
import { type Address, type Hex, encodeAbiParameters, hashTypedData, keccak256, slice } from "viem";
import type { LocalAccount } from "viem/accounts";

export interface Voucher {
  sender: Address;
  target: Address;
  selector: Hex; // 4 bytes
  dataHash: Hex; // keccak256(calldata), or 0x00..00 for any calldata with this selector
  maxGasLimit: bigint;
  maxFeePerGas: bigint;
  expiryEpoch: bigint; // sponsor epoch after which the voucher is dead (willPay reads no block clock)
  nonce: bigint; // single use per signer
}

export const VOUCHER_TYPES = {
  Voucher: [
    { name: "sender", type: "address" },
    { name: "target", type: "address" },
    { name: "selector", type: "bytes4" },
    { name: "dataHash", type: "bytes32" },
    { name: "maxGasLimit", type: "uint64" },
    { name: "maxFeePerGas", type: "uint128" },
    { name: "expiryEpoch", type: "uint64" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

const VOUCHER_TUPLE = {
  type: "tuple",
  components: VOUCHER_TYPES.Voucher.map((f) => ({ name: f.name, type: f.type })),
} as const;

export const ANY_CALLDATA: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";

export function voucherDomain(chainId: number | bigint, sponsor: Address) {
  return { name: "Gasket", version: "1", chainId: BigInt(chainId), verifyingContract: sponsor } as const;
}

/** The digest the voucher signer signs (equals GasketSponsor.voucherDigest(v)). */
export function voucherDigest(chainId: number | bigint, sponsor: Address, v: Voucher): Hex {
  return hashTypedData({ domain: voucherDomain(chainId, sponsor), types: VOUCHER_TYPES, primaryType: "Voucher", message: v });
}

/** Build a voucher bound to one exact call. */
export function voucherFor(args: {
  sender: Address;
  to: Address;
  data: Hex;
  maxGasLimit: bigint;
  maxFeePerGas: bigint;
  expiryEpoch: bigint; // read the sponsor's currentEpoch() and add a margin (e.g. +1)
  nonce: bigint;
  anyCalldata?: boolean;
}): Voucher {
  return {
    sender: args.sender,
    target: args.to,
    selector: args.data.length >= 10 ? slice(args.data, 0, 4) : "0x00000000",
    dataHash: args.anyCalldata ? ANY_CALLDATA : keccak256(args.data),
    maxGasLimit: args.maxGasLimit,
    maxFeePerGas: args.maxFeePerGas,
    expiryEpoch: args.expiryEpoch,
    nonce: args.nonce,
  };
}

/** Sign a voucher with the sponsor's voucher-signer key and return payerData: abi.encode(Voucher, bytes sig). */
export async function signVoucher(
  signer: LocalAccount,
  chainId: number | bigint,
  sponsor: Address,
  v: Voucher,
): Promise<{ voucher: Voucher; signature: Hex; payerData: Hex }> {
  const signature = await signer.signTypedData({
    domain: voucherDomain(chainId, sponsor),
    types: VOUCHER_TYPES,
    primaryType: "Voucher",
    message: v,
  });
  return { voucher: v, signature, payerData: encodeVoucherPayerData(v, signature) };
}

export function encodeVoucherPayerData(v: Voucher, signature: Hex): Hex {
  return encodeAbiParameters([VOUCHER_TUPLE, { type: "bytes" }], [v, signature]);
}

/** payerData for MERKLE mode: abi.encode(bytes32[] proof). */
export function encodeMerkleProof(proof: Hex[]): Hex {
  return encodeAbiParameters([{ type: "bytes32[]" }], [proof]);
}
