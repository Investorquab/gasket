import { parseAbi } from "viem";

// Field 6 is the effective priority fee; the protocol and starter kit name it `effectivePriorityFeePerGas`.
// viem encodes this tuple by position, so the local key stays `maxPriorityFeePerGas` to match the SDK's context builder.
const PAYMENT_CONTEXT =
  "(uint256 chainId,address sender,uint64 nonce,uint64 gasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,(address to,uint256 value,bytes data)[] calls,bytes payerData)";

/** The Pharos sponsor hook (selector 0x1e0cf379). */
export const sponsorAbi = parseAbi([`function willPay(${PAYMENT_CONTEXT} ctx) returns (bool)`]);

/** The shared SponsorRegistry. */
export const registryAbi = parseAbi([
  "function lockFor(address sponsor) payable",
  "function lockedBalanceOf(address sponsor) view returns (uint256)",
  "function maxGasPriceOf(address sponsor) view returns (uint256)",
  "function withdrawalOf(address sponsor) view returns (uint256 amount, uint256 unlockBlock)",
]);

/** GasketSponsor: the parts the SDK and CLI read and write. */
export const gasketAbi = parseAbi([
  `function willPay(${PAYMENT_CONTEXT} ctx) returns (bool)`,
  `function previewWillPay(${PAYMENT_CONTEXT} ctx) view returns (bool approved, uint8 reason, uint256 reserved)`,
  "function remainingBudget(address account) view returns (uint256)",
  "function bucketOf(address account) view returns (uint32)",
  "function lockedBalance() view returns (uint256)",
  "function registry() view returns (address)",
  "function registryMaxGasPrice() view returns (uint256)",
  "function accounts(address) view returns (uint32 bucketId, uint32 windowCount, uint64 windowStart, uint64 lastSponsoredAt, uint8 strikes, bool pending)",
  "function buckets(uint32) view returns (uint128 budgetPerPeriod, uint128 spent, uint64 period)",
  "function config() view returns (uint64 periodSeconds, uint64 maxGasLimit, uint128 maxFeePerGas, uint32 maxCallsPerWindow, uint64 windowSeconds, uint64 cooldownSeconds, uint8 maxStrikes, uint64 strikeCooldown, uint128 globalCapPerPeriod, uint128 minLockedBalance)",
  "function accessMode() view returns (uint8)",
  "function merkleRoot() view returns (bytes32)",
  "function defaultBucketId() view returns (uint32)",
  "function callRules(address, bytes4) view returns (bool allowed, bool allowValue, uint64 maxGasLimit)",
  "function ackTargets(address) view returns (bool)",
  "function paused() view returns (bool)",
  "function owner() view returns (address)",
  "function voucherSigner() view returns (address)",
  "function currentEpoch() view returns (uint64)",
  "function globalSpentShard(uint256) view returns (uint128)",
  "function bumpEpoch()",
  "function setEpoch(uint64 epoch)",
  "function voucherDigest((address sender,address target,bytes4 selector,bytes32 dataHash,uint64 maxGasLimit,uint128 maxFeePerGas,uint64 expiryEpoch,uint256 nonce) v) view returns (bytes32)",
  "function fund() payable",
  "event Sponsored(address indexed sender, address indexed target, bytes4 selector, uint32 indexed bucketId, uint256 reserved)",
  "event Refused(address indexed sender, uint8 reason)",
  "event Struck(address indexed account, uint8 strikes)",
  "event Acknowledged(address indexed account, address indexed target)",
]);
