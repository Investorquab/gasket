// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Why Gasket approved or refused a request. Shared by the contract, the SDK and the CLI,
///         so a refusal always has one stable, readable code.
enum Reason {
    OK, //                0  approved
    PAUSED, //            1  the sponsor is paused
    WRONG_CALLER, //      2  msg.sender is not ctx.sender (not the protocol path, and not the sender itself)
    WRONG_CHAIN, //       3  ctx.chainId is not this chain
    BAD_CALL_COUNT, //    4  not exactly one call
    TARGET_NOT_ALLOWED, // 5  (target, selector) is not on the allowlist (R1)
    VALUE_NOT_ALLOWED, // 6  non-zero value on a call that does not allow it (R1)
    GAS_LIMIT_TOO_HIGH, // 7 gasLimit over the cap (R2)
    FEE_TOO_HIGH, //      8  maxFeePerGas over the cap (R2)
    NO_BUCKET, //         9  the sender has no budget bucket (R3)
    BUCKET_EMPTY, //      10 the bucket cannot cover gasLimit * maxFeePerGas (R3)
    RATE_LIMITED, //      11 too many calls in the window (R4)
    COOLDOWN, //          12 called again too soon (R4)
    VOUCHER_MISSING, //   13 a voucher is required but payerData is empty or malformed (R5)
    VOUCHER_INVALID, //   14 bad signature, wrong signer, or bound to a different call (R5)
    VOUCHER_EXPIRED, //   15 (R5)
    VOUCHER_USED, //      16 nonce already used or revoked (R5)
    NOT_ON_ALLOWLIST, //  17 Merkle proof missing or invalid (R6)
    STRIKED_OUT, //       18 too many sponsored calls reverted; cooling off (R7)
    GLOBAL_CAP, //        19 the period's total sponsored spend is used up (R8)
    LOW_BALANCE //        20 the sponsor's locked balance is below the safety floor (R8)
}

/// @notice How a sender proves they may be sponsored, beyond the budget rules.
enum AccessMode {
    OPEN, //    anyone with a bucket (or the default bucket)
    VOUCHER, // an EIP-712 voucher signed by the voucher signer, in payerData (R5)
    MERKLE //   a Merkle proof of the sender's address against the published root, in payerData (R6)
}

/// @notice A signed permission for exactly one sponsored call (R5).
/// @dev Every field narrows what the voucher can be used for, so a stolen or replayed voucher is useless:
///      - sender: only this address may use it (stops C claiming A's identity);
///      - target + selector + dataHash: only this exact call (dataHash 0 = any calldata for the selector);
///      - maxGasLimit + maxFeePerGas: caps the upfront reservation;
///      - expiryEpoch: the sponsor's owner-bumped epoch after which the voucher is dead (willPay reads no clock);
///      - nonce: single use, per signer.
struct Voucher {
    address sender;
    address target;
    bytes4 selector;
    bytes32 dataHash;
    uint64 maxGasLimit;
    uint128 maxFeePerGas;
    uint64 expiryEpoch;
    uint256 nonce;
}
