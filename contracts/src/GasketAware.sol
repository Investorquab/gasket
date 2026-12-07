// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IGasketAck {
    function ack(address account) external;
}

/// @title GasketAware
/// @notice Add to a target contract to enable revert strikes (rule R7). A function marked
///         `sponsorAck` tells the sponsor, at the very end, that the call succeeded. If the function
///         reverts, the acknowledgement is rolled back with it, and the sponsor counts a strike on
///         that account's next request.
/// @dev The sponsor must list this contract with `setAckTarget(target, true)`.
abstract contract GasketAware {
    IGasketAck public immutable gasketSponsor;

    constructor(address sponsor) {
        gasketSponsor = IGasketAck(sponsor);
    }

    modifier sponsorAck() {
        _;
        if (address(gasketSponsor) != address(0)) gasketSponsor.ack(msg.sender);
    }
}
