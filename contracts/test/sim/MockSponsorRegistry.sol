// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISponsorRegistry} from "../../src/interfaces/ISponsor.sol";

/// @notice An offline stand-in for the Pharos SponsorRegistry: holds each sponsor's locked PHRS and lets
///         the simulator settle fees against it, the way the real registry settles at block end.
contract MockSponsorRegistry is ISponsorRegistry {
    mapping(address => uint256) public override lockedBalanceOf;
    mapping(address => uint256) public pendingWithdrawal;
    /// @dev Per-sponsor gas price cap, set by the sponsor itself; 0 until set, as on Atlantic.
    mapping(address => uint256) public override maxGasPriceOf;
    address public immutable settler;

    event Locked(address indexed sponsor, uint256 amount);
    event Settled(address indexed sponsor, uint256 fee);

    error OnlySettler();
    error Insufficient();

    constructor(address settler_) {
        settler = settler_;
    }

    function lockFor(address sponsor) external payable override {
        lockedBalanceOf[sponsor] += msg.value;
        emit Locked(sponsor, msg.value);
    }

    /// @dev The simulator calls this after each approved call: the sponsor pays gasUsed * gasPrice.
    function settle(address sponsor, uint256 fee) external {
        if (msg.sender != settler) revert OnlySettler();
        if (lockedBalanceOf[sponsor] < fee) revert Insufficient();
        lockedBalanceOf[sponsor] -= fee;
        emit Settled(sponsor, fee);
    }

    function setMaxGasPrice(uint256 maxGasPrice) external override {
        maxGasPriceOf[msg.sender] = maxGasPrice;
    }

    function withdraw(uint256 amount) external override {
        if (lockedBalanceOf[msg.sender] < amount) revert Insufficient();
        lockedBalanceOf[msg.sender] -= amount;
        pendingWithdrawal[msg.sender] += amount;
    }

    function claim() external override {
        uint256 amount = pendingWithdrawal[msg.sender];
        pendingWithdrawal[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "claim failed");
    }
}
