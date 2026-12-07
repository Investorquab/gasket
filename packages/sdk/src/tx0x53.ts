/**
 * Pharos sponsored transactions (type 0x53): encode, sign, hash, decode and recover the sender.
 *
 * Envelope (14 RLP fields, after the 0x53 type byte):
 *   [chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value, data, accessList,
 *    payer, payerData, yParity, r, s]
 * The sender signs keccak256(0x53 || rlp(first 11 fields)). Only the sender signs; the payer (a sponsor
 * contract) authorises on-chain in `willPay`.
 *
 * Integers use minimal RLP encoding (0 -> empty string, no leading zero bytes), including r and s:
 * about 1 in 128 signatures has a scalar that starts with 0x00, and leaving that byte in makes the node
 * reject the transaction intermittently.
 *
 * Format reference: the challenge starter kit's lib/sponsored_tx.js (Apache-2.0). Verified here against
 * real Atlantic transactions (test/fixtures/atlantic-0x53.json): rebuilding their envelope reproduces the
 * on-chain hash and recovers the on-chain sender.
 */
import {
  type Address,
  type Hex,
  bytesToHex,
  concatHex,
  fromRlp,
  getAddress,
  hexToBigInt,
  isHex,
  keccak256,
  recoverAddress,
  serializeSignature,
  toRlp,
} from "viem";
import type { LocalAccount } from "viem/accounts";

export const TX_TYPE_0X53 = 0x53;
export const TX_TYPE_BYTE: Hex = "0x53";

export interface AccessListItem {
  address: Address;
  storageKeys: Hex[];
}

/** The fields the sender signs. */
export interface Sponsored0x53Fields {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  to: Address;
  value?: bigint;
  data?: Hex;
  accessList?: AccessListItem[];
  /** The sponsor contract that will pay. */
  payer: Address;
  /** Extra data passed to the sponsor's willPay (a Gasket voucher, a Merkle proof, or empty). */
  payerData?: Hex;
}

export interface Signature0x53 {
  yParity: 0 | 1;
  r: Hex;
  s: Hex;
}

export interface Signed0x53 extends Sponsored0x53Fields, Signature0x53 {
  /** The full raw transaction, ready for eth_sendRawTransaction. */
  raw: Hex;
  /** keccak256(raw): the transaction hash. */
  hash: Hex;
  /** The sender (recovered from the signature). */
  from: Address;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Minimal RLP integer: 0 -> "0x", otherwise big-endian with no leading zero bytes. */
export function rlpInt(value: bigint | number): Hex {
  const n = BigInt(value);
  if (n < 0n) throw new Error(`cannot RLP-encode a negative integer: ${n}`);
  if (n === 0n) return "0x";
  const h = n.toString(16);
  return `0x${h.length % 2 ? "0" : ""}${h}`;
}

function rlpAddress(a: Address | null | undefined): Hex {
  if (!a) return "0x";
  return getAddress(a).toLowerCase() as Hex;
}

function rlpBytes(h: Hex | undefined): Hex {
  return h && h !== "0x" ? (h.toLowerCase() as Hex) : "0x";
}

function rlpAccessList(list: AccessListItem[] | undefined): Hex[][] | (Hex | Hex[])[][] {
  return (list ?? []).map((item) => [
    rlpAddress(item.address),
    item.storageKeys.map((k) => k.toLowerCase().padEnd(66, "0") as Hex),
  ]);
}

function unsignedFields(f: Sponsored0x53Fields) {
  if (!f.payer || getAddress(f.payer) === ZERO_ADDRESS) throw new Error("payer (a sponsor contract) is required");
  return [
    rlpInt(f.chainId),
    rlpInt(f.nonce),
    rlpInt(f.maxPriorityFeePerGas),
    rlpInt(f.maxFeePerGas),
    rlpInt(f.gasLimit),
    rlpAddress(f.to),
    rlpInt(f.value ?? 0n),
    rlpBytes(f.data),
    rlpAccessList(f.accessList),
    rlpAddress(f.payer),
    rlpBytes(f.payerData),
  ] as const;
}

/** The digest the sender signs: keccak256(0x53 || rlp(unsigned fields)). */
export function signingDigest(f: Sponsored0x53Fields): Hex {
  return keccak256(concatHex([TX_TYPE_BYTE, toRlp(unsignedFields(f) as never)]));
}

/** Build the raw transaction from fields and a signature. */
export function serialize0x53(f: Sponsored0x53Fields, sig: Signature0x53): Hex {
  const fields = [...unsignedFields(f), rlpInt(sig.yParity), rlpInt(hexToBigInt(sig.r)), rlpInt(hexToBigInt(sig.s))];
  return concatHex([TX_TYPE_BYTE, toRlp(fields as never)]);
}

/** Sign a sponsored transaction locally. The key never leaves the account object. */
export async function sign0x53(account: LocalAccount, f: Sponsored0x53Fields): Promise<Signed0x53> {
  if (!account.sign) throw new Error("this account cannot sign raw digests");
  const digest = signingDigest(f);
  const sigHex = await account.sign({ hash: digest });
  const r = `0x${sigHex.slice(2, 66)}` as Hex;
  const s = `0x${sigHex.slice(66, 130)}` as Hex;
  const v = parseInt(sigHex.slice(130, 132), 16);
  const yParity = (v >= 27 ? v - 27 : v) as 0 | 1;
  const raw = serialize0x53(f, { yParity, r, s });
  return { ...normalise(f), yParity, r, s, raw, hash: keccak256(raw), from: account.address };
}

function normalise(f: Sponsored0x53Fields): Sponsored0x53Fields {
  return {
    ...f,
    to: getAddress(f.to),
    payer: getAddress(f.payer),
    value: f.value ?? 0n,
    data: f.data ?? "0x",
    accessList: f.accessList ?? [],
    payerData: f.payerData ?? "0x",
  };
}

const big = (h: Hex | Uint8Array): bigint => {
  const hex = typeof h === "string" ? h : bytesToHex(h);
  return hex === "0x" ? 0n : hexToBigInt(hex);
};

const pad32 = (h: Hex): Hex => `0x${h.slice(2).padStart(64, "0")}` as Hex;

/** Decode a raw 0x53 transaction and recover its sender. Throws if it is not a well-formed 0x53 envelope. */
export async function decode0x53(raw: Hex): Promise<Signed0x53> {
  if (!isHex(raw) || !raw.toLowerCase().startsWith("0x53")) throw new Error("not a 0x53 transaction");
  const fields = fromRlp(`0x${raw.slice(4)}`, "hex") as (Hex | Hex[])[];
  if (!Array.isArray(fields) || fields.length !== 14) {
    throw new Error(`expected 14 RLP fields in a 0x53 envelope, got ${Array.isArray(fields) ? fields.length : "none"}`);
  }
  const [chainId, nonce, tip, maxFee, gas, to, value, data, al, payer, payerData, yParity, r, s] = fields as [
    Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex[][], Hex, Hex, Hex, Hex, Hex,
  ];
  const f: Sponsored0x53Fields = {
    chainId: big(chainId),
    nonce: big(nonce),
    maxPriorityFeePerGas: big(tip),
    maxFeePerGas: big(maxFee),
    gasLimit: big(gas),
    to: getAddress(to),
    value: big(value),
    data,
    accessList: al.map((item) => ({ address: getAddress(item[0] as unknown as Hex), storageKeys: item[1] as unknown as Hex[] })),
    payer: getAddress(payer),
    payerData,
  };
  const sig: Signature0x53 = { yParity: Number(big(yParity)) as 0 | 1, r: pad32(r), s: pad32(s) };
  const from = await recoverSender(f, sig);
  return { ...f, ...sig, raw, hash: keccak256(raw), from };
}

/** Recover the sender of a sponsored transaction from its fields and signature. */
export async function recoverSender(f: Sponsored0x53Fields, sig: Signature0x53): Promise<Address> {
  return recoverAddress({
    hash: signingDigest(f),
    signature: serializeSignature({ r: sig.r, s: sig.s, yParity: sig.yParity }),
  });
}
