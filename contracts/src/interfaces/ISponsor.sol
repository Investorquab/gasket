// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice One call inside a Pharos sponsored (type 0x53) transaction.
struct Call {
    address to;
    uint256 value;
    bytes data;
}

/// @notice The 8-field context Pharos Atlantic passes to a sponsor's `willPay`.
/// @dev Field order and names match the official starter kit's ISponsor.sol for Atlantic v0.19.0
///      (code-tsao/pharos-sponsored-tx-challenge-starter-kit, confirmed 2026-12-10, docs/research/RESEARCH.md).
///      The selector of
///      `willPay((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))` is 0x1e0cf379.
///      Field 6 is the effective priority fee, not a `contextFlags` word: the live FaucetSponsor, probed
///      2026-12-08, charges field4 x min(field5, baseFee + field6), which is this order. Gasket reads the
///      struct by position, so the field name is informational.
struct PaymentContext {
    uint256 chainId;
    address sender;
    uint64 nonce;
    uint64 gasLimit;
    uint256 maxFeePerGas;
    uint256 effectivePriorityFeePerGas;
    Call[] calls;
    bytes payerData;
}

/// @notice A Pharos sponsor (payer) contract.
/// @dev Protocol facts this interface relies on (see docs/research/RESEARCH.md, "Day-1 spike results"):
///      - the protocol calls `willPay` during 0x53 validation, before the target call, with
///        `msg.sender == ctx.sender` (the official FaucetSponsor only approves from the sender);
///      - storage written here persists even if the target call later reverts;
///      - the upfront reservation is `gasLimit * maxFeePerGas`; the registry settles
///        `gasUsed * effectiveGasPrice` at block end.
interface ISponsor {
    function willPay(PaymentContext calldata ctx) external returns (bool);
}

/// @notice The shared Pharos SponsorRegistry (Atlantic: 0x6971878d08a820dcd2ac83a879752788ade4f6c5).
/// @dev `lockFor` is permissionless (checked by eth_call on 2026-12-07). The withdrawal functions
///      are taken from the deployed bytecode's selectors; their exact semantics are not documented.
interface ISponsorRegistry {
    function lockFor(address sponsor) external payable;
    function lockedBalanceOf(address sponsor) external view returns (uint256);
    function withdraw(uint256 amount) external;
    function claim() external;
    /// @notice Set the caller's (the sponsor's) gas price cap. The node refuses a 0x53 whose maxFeePerGas is
    ///         above the payer's cap with TX_SPONSOR_GASPRICE_TOO_HIGH; a new sponsor's cap is 0.
    ///         Verified on Atlantic 2026-12-08: see docs/research/RESEARCH.md.
    function setMaxGasPrice(uint256 maxGasPrice) external;
    function maxGasPriceOf(address sponsor) external view returns (uint256);
}
