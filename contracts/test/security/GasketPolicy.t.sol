// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {GasketSponsor} from "../../src/GasketSponsor.sol";
import {ISponsorRegistry, PaymentContext, Call} from "../../src/interfaces/ISponsor.sol";
import {GaslessCounter} from "../../src/examples/GaslessCounter.sol";

/// @notice A registry whose balance read always reverts. It still lets the constructor set the gas-price cap,
///         so any code path that touches `lockedBalanceOf` blows up loudly. Used to prove `willPay` never
///         calls it.
contract RevertingRegistry is ISponsorRegistry {
    mapping(address => uint256) public override maxGasPriceOf;

    function lockFor(address) external payable override {}
    function withdraw(uint256) external override {}
    function claim() external override {}

    function setMaxGasPrice(uint256 maxGasPrice) external override {
        maxGasPriceOf[msg.sender] = maxGasPrice;
    }

    function lockedBalanceOf(address) external pure override returns (uint256) {
        revert("registry read reached from the willPay path");
    }
}

/// @title GasketPolicy
/// @notice Executable proof that `willPay` satisfies the three Atlantic sponsor-policy rules (starter kit
///         docs/SPONSOR_POLICY_NOTES.md and skills/pharos-sponsored-tx/SKILL.md). See docs/POLICY_COMPLIANCE.md
///         for the full mapping; `forge lint src/` covers the "no block clock" rule statically (no
///         block-timestamp finding), the sharding rule is proven by GasketRace, and EOA-only vouchers by
///         GasketRules.test_R5_contractSigner_notAccepted_eoaOnly.
contract GasketPolicyTest is Test {
    GasketSponsor internal sponsor;
    GaslessCounter internal counter;
    RevertingRegistry internal registry;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");

    uint64 internal constant GAS_CAP = 200_000;
    uint256 internal constant TX_GAS = 100_000;
    uint256 internal constant TX_FEE = 1 gwei;
    uint256 internal constant COST = TX_GAS * TX_FEE;
    uint128 internal constant BUDGET = uint128(COST * 10);
    uint32 internal constant BUCKET = 1;

    function setUp() public {
        registry = new RevertingRegistry();
        GasketSponsor.Config memory cfg;
        cfg.periodSeconds = 1 days;
        cfg.maxGasLimit = GAS_CAP;
        cfg.maxFeePerGas = 2 gwei;
        sponsor = new GasketSponsor(address(registry), owner, cfg);
        counter = new GaslessCounter(address(sponsor));

        vm.startPrank(owner);
        sponsor.setCallRule(address(counter), GaslessCounter.increment.selector, true, false, 0);
        sponsor.setBucket(BUCKET, BUDGET);
        address[] memory list = new address[](1);
        list[0] = alice;
        sponsor.assignBucket(list, BUCKET);
        vm.stopPrank();
    }

    function _ctx(address sender) internal view returns (PaymentContext memory) {
        Call[] memory calls = new Call[](1);
        calls[0] = Call(address(counter), 0, abi.encodeCall(GaslessCounter.increment, (1)));
        return PaymentContext({
            chainId: block.chainid,
            sender: sender,
            nonce: 0,
            gasLimit: uint64(TX_GAS),
            maxFeePerGas: TX_FEE,
            effectivePriorityFeePerGas: 0,
            calls: calls,
            payerData: ""
        });
    }

    /// @notice Rule 1 (no external calls in willPay). The registry reverts on every balance read, yet `willPay`
    ///         still approves and commits: the node's validation path makes no external call. `previewWillPay`,
    ///         which checks the balance floor off that path, does read the registry and so reverts here.
    function test_willPay_makesNoRegistryCall_duringValidation() public {
        PaymentContext memory ctx = _ctx(alice);

        vm.expectRevert(); // previewWillPay reads lockedBalanceOf (off the node path), which reverts
        sponsor.previewWillPay(ctx);

        vm.prank(alice);
        bool ok = sponsor.willPay(ctx);
        assertTrue(ok, "willPay approves with no registry call, even when every registry read reverts");
        assertEq(sponsor.remainingBudget(alice), BUDGET - COST, "the reservation was committed");
    }

    /// @notice Rule 2 (no block-clock reads in willPay). Wall-clock time never rolls a budget period; only an
    ///         owner epoch bump does. Complements the static `forge lint src/` check (no block-timestamp finding).
    function test_periods_advanceByEpoch_notBlockClock() public {
        PaymentContext memory ctx = _ctx(alice);

        vm.prank(alice);
        assertTrue(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudget(alice), BUDGET - COST);

        vm.warp(block.timestamp + 365 days);
        assertEq(sponsor.remainingBudget(alice), BUDGET - COST, "a year of wall-clock time does not roll the period");

        vm.prank(owner);
        sponsor.bumpEpoch();
        assertEq(sponsor.remainingBudget(alice), BUDGET, "only an owner epoch bump rolls the budget");
    }
}
