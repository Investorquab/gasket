// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GasketFixture} from "./GasketFixture.sol";
import {GasketSponsor} from "../src/GasketSponsor.sol";
import {GaslessCounter} from "../src/examples/GaslessCounter.sol";
import {MockSponsorRegistry} from "./sim/MockSponsorRegistry.sol";

/// @notice Drives random actions by an attacker (A) and a stranger with no quota (C) against the sponsor:
///         sponsored calls with random gas, fees, reverting arguments and swapped targets; direct self-paid
///         willPay calls; and the passage of time.
contract GasketHandler is GasketFixture {
    address public immutable a;
    address public immutable c;
    uint256 public sponsoredFees;
    uint256 public approvals;

    constructor(GasketSponsor sponsor_, GaslessCounter counter_, MockSponsorRegistry registry_, address a_, address c_) {
        sponsor = sponsor_;
        counter = counter_;
        simRegistry = registry_;
        a = a_;
        c = c_;
    }

    function sponsoredCall(uint256 who, uint256 by, uint256 gasLimit, uint256 fee, bool swapTarget) external {
        SimTx memory t = _incrementTx(who % 2 == 0 ? a : c, by % 3); // by == 0 makes the target revert
        t.gasLimit = bound(gasLimit, 21_000, uint256(GAS_CAP) * 2);
        t.maxFeePerGas = bound(fee, 1, uint256(FEE_CAP) * 2);
        if (swapTarget) t.to = address(0xBEEF);
        SimResult memory r = sponsoredTx(t);
        if (r.approved) {
            sponsoredFees += r.sponsorFee;
            approvals++;
        }
    }

    function directCall(uint256 who, uint256 gasLimit) external {
        SimTx memory t = _incrementTx(who % 2 == 0 ? a : c, 1);
        t.gasLimit = bound(gasLimit, 21_000, uint256(GAS_CAP));
        directWillPay(t);
    }

    function passEpochs(uint256 n) external {
        n = bound(n, 0, 3);
        for (uint256 i; i < n; i++) {
            vm.prank(owner);
            sponsor.bumpEpoch();
        }
    }
}

/// @notice Invariants: nothing A and C do can touch B's budget; C is never sponsored; the sponsor pays for
///         exactly the calls it approved; no bucket is ever overspent.
contract GasketInvariantTest is GasketFixture {
    GasketHandler internal handler;
    address internal accA = makeAddr("A");
    address internal accB = makeAddr("B");
    address internal accC = makeAddr("C");
    uint256 internal lockedStart;

    function setUp() public {
        // The handler must be the registry's settler, so deploy the registry for the handler's address.
        address handlerAddr = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 4);
        simRegistry = new MockSponsorRegistry(handlerAddr); //                          nonce n
        GasketSponsor.Config memory cfg = _defaultConfig();
        cfg.maxStrikes = 3;
        cfg.strikeCooldown = 1; // epochs
        _deployGasket(cfg); //                                 sponsor n+1, counter n+2, (fund: no create)
        _assign(accA, BUCKET_A);
        _assign(accB, BUCKET_B);
        lockedStart = simRegistry.lockedBalanceOf(address(sponsor));
        handler = new GasketHandler(sponsor, counter, simRegistry, accA, accC);
        require(address(handler) == handlerAddr || _fixSettler(), "settler mismatch");
        targetContract(address(handler));
    }

    /// If the predicted address was off, rebuild the registry code with the right settler (storage is kept).
    function _fixSettler() internal returns (bool) {
        MockSponsorRegistry fresh = new MockSponsorRegistry(address(handler));
        vm.etch(address(simRegistry), address(fresh).code);
        return true;
    }

    function invariant_accountB_budgetUntouched() public view {
        assertEq(sponsor.remainingBudget(accB), BUDGET, "A and C can never spend B's bucket");
    }

    function invariant_strangerNeverSponsored() public view {
        assertEq(counter.countOf(accC), 0, "C's calls never ran on the sponsor's money");
    }

    function invariant_sponsorPaysOnlyApprovedCalls() public view {
        assertEq(
            simRegistry.lockedBalanceOf(address(sponsor)),
            lockedStart - handler.sponsoredFees(),
            "locked balance drops by exactly the approved calls' fees"
        );
    }

    function invariant_bucketNeverOverspent() public view {
        (uint128 budget, uint128 spent,) = sponsor.buckets(BUCKET_A);
        assertLe(spent, budget, "no bucket goes over its budget");
    }
}
