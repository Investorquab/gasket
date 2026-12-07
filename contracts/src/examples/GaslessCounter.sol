// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GasketAware} from "../GasketAware.sol";

/// @title GaslessCounter
/// @notice The challenge's reference behaviour (positive integers succeed, 0 reverts), made GasketAware
///         so a reverted sponsored call becomes a strike.
contract GaslessCounter is GasketAware {
    mapping(address => uint256) public countOf;
    uint256 public total;

    event Incremented(address indexed account, uint256 by, uint256 newCount);

    error ZeroIncrement();

    constructor(address sponsor) GasketAware(sponsor) {}

    function increment(uint256 by) external sponsorAck {
        if (by == 0) revert ZeroIncrement();
        countOf[msg.sender] += by;
        total += by;
        emit Incremented(msg.sender, by, countOf[msg.sender]);
    }
}
