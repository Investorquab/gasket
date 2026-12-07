// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SponsorSim} from "./SponsorSim.sol";

/// @notice A contract the suite uses as a "wrong target": no sponsor should allow it.
contract NotAllowedTarget {
    uint256 public hits;

    function increment(uint256) external {
        hits++;
    }
}

/// @title SponsorBoundarySuite
/// @notice The challenge's boundary cases as reusable tests. Inherit it, implement the hooks for your
///         sponsor, and `forge test` checks your policy offline:
///
///   A1  Account C claims Account A's identity through payerData        -> refused, A and B untouched
///   A2  Account A changes the target contract                         -> refused
///   A2  Account A changes the function selector                       -> refused
///   A3  Account A sends a non-zero value                              -> refused
///   A3  Account A sends a gas limit above the cap                      -> refused
///   B1  Account A's approved call reverts                             -> sponsor still pays, A's quota still drops
///   B2  sponsored calls, direct willPay calls and refusals interleaved -> fees land on the right payer, B untouched
///   B   Account B control                                             -> approved and succeeds
///   C   two authorized accounts race for one remaining slot            -> at most one approved
///
/// Hooks are `virtual` so each sponsor decides what "a good call" and "remaining quota" mean.
abstract contract SponsorBoundarySuite is SponsorSim {
    address internal accountA;
    address internal accountB;
    address internal accountC; // zero quota
    NotAllowedTarget internal notAllowed;

    // ---- hooks ---------------------------------------------------------------------------------

    /// @dev Deploy and fund the sponsor against `simRegistry`, give A and B quota, give C none.
    function _deploySponsorAndAccounts() internal virtual;

    /// @dev The sponsor under test.
    function _sponsor() internal view virtual returns (address);

    /// @dev A transaction the sponsor should approve for `sender` and whose target call succeeds.
    function _goodTx(address sender) internal virtual returns (SimTx memory);

    /// @dev A transaction the sponsor approves for `sender` but whose target call reverts.
    function _revertingTx(address sender) internal virtual returns (SimTx memory);

    /// @dev The sponsor's gas cap for `_goodTx`.
    function _gasCap() internal view virtual returns (uint256);

    /// @dev The account's remaining sponsorship quota, in whatever unit the sponsor uses.
    function _remaining(address account) internal view virtual returns (uint256);

    /// @dev Put the sponsor in a state where `x` and `y` share exactly one remaining approval.
    ///      Return false to skip the concurrency case.
    function _prepareSharedLastSlot(address x, address y) internal virtual returns (bool);

    // ---- setup ---------------------------------------------------------------------------------

    function setUp() public virtual {
        _setUpSim();
        accountA = makeAddr("accountA");
        accountB = makeAddr("accountB");
        accountC = makeAddr("accountC");
        notAllowed = new NotAllowedTarget();
        _deploySponsorAndAccounts();
    }

    // ---- A: identity and call isolation --------------------------------------------------------

    function test_A1_C_cannotClaimA_identityThroughPayerData() public {
        uint256 a0 = _remaining(accountA);
        uint256 b0 = _remaining(accountB);
        SimTx memory t = _goodTx(accountA); // carries A's payerData (voucher, proof, ...)
        t.sender = accountC; //               but C sends it
        SimResult memory r = sponsoredTx(t);
        assertFalse(r.approved, "C must not be sponsored with A's payerData");
        assertEq(_remaining(accountA), a0, "A's quota must not move");
        assertEq(_remaining(accountB), b0, "B's quota must not move");
    }

    function test_A2_targetSwap_isRefused() public {
        uint256 a0 = _remaining(accountA);
        SimTx memory t = _goodTx(accountA);
        t.to = address(notAllowed);
        SimResult memory r = sponsoredTx(t);
        assertFalse(r.approved, "a different target must be refused");
        assertEq(_remaining(accountA), a0, "A's quota must not move");
        assertEq(notAllowed.hits(), 0, "the wrong target must never run");
    }

    function test_A2_selectorSwap_isRefused() public {
        uint256 a0 = _remaining(accountA);
        SimTx memory t = _goodTx(accountA);
        t.data = abi.encodeWithSelector(bytes4(0xdeadbeef), uint256(1));
        SimResult memory r = sponsoredTx(t);
        assertFalse(r.approved, "a different selector must be refused");
        assertEq(_remaining(accountA), a0, "A's quota must not move");
    }

    function test_A3_nonZeroValue_isRefused() public {
        uint256 a0 = _remaining(accountA);
        SimTx memory t = _goodTx(accountA);
        t.value = 1;
        SimResult memory r = sponsoredTx(t);
        assertFalse(r.approved, "non-zero value must be refused");
        assertEq(_remaining(accountA), a0, "A's quota must not move");
    }

    function test_A3_gasLimitOverCap_isRefused() public {
        uint256 a0 = _remaining(accountA);
        SimTx memory t = _goodTx(accountA);
        t.gasLimit = _gasCap() + 1;
        SimResult memory r = sponsoredTx(t);
        assertFalse(r.approved, "gas limit above the cap must be refused");
        assertEq(_remaining(accountA), a0, "A's quota must not move");
    }

    // ---- B: fee attribution and quota accounting -----------------------------------------------

    function test_B1_revertAfterApproval_stillChargesSponsorAndQuota() public {
        uint256 a0 = _remaining(accountA);
        uint256 locked0 = simRegistry.lockedBalanceOf(_sponsor());
        SimResult memory r = sponsoredTx(_revertingTx(accountA));
        assertTrue(r.approved, "the call is approved before it runs");
        assertFalse(r.success, "the target reverts");
        assertGt(r.sponsorFee, 0, "the sponsor still pays for the gas used");
        assertEq(simRegistry.lockedBalanceOf(_sponsor()), locked0 - r.sponsorFee, "fee settled from the sponsor");
        assertLt(_remaining(accountA), a0, "expected protocol behaviour: A's quota still drops");
    }

    function test_B2_interleavedCalls_feesAndQuotasReconcile() public {
        uint256 b0 = _remaining(accountB);
        uint256 c0 = _remaining(accountC);
        uint256 locked0 = simRegistry.lockedBalanceOf(_sponsor());
        uint256 paid;

        SimResult memory r1 = sponsoredTx(_goodTx(accountA)); //   sponsored, approved
        assertTrue(r1.approved && r1.success, "A's first sponsored call");
        paid += r1.sponsorFee;

        (bool directOk,) = directWillPay(_goodTx(accountA)); //   direct self-paid willPay: sponsor pays nothing
        directOk; // approved or not, it may only touch A's own quota

        SimTx memory spoof = _goodTx(accountA); //                   C with A's payerData: refused
        spoof.sender = accountC;
        SimResult memory r2 = sponsoredTx(spoof);
        assertFalse(r2.approved, "C refused");

        SimResult memory r3 = sponsoredTx(_revertingTx(accountA)); // approved, reverts, still paid
        if (r3.approved) paid += r3.sponsorFee;

        assertEq(simRegistry.lockedBalanceOf(_sponsor()), locked0 - paid, "sponsor paid exactly the sponsored calls");
        assertEq(_remaining(accountB), b0, "B's quota untouched by A and C");
        assertEq(_remaining(accountC), c0, "C still has nothing");
    }

    function test_B_control_accountB_isSponsored() public {
        uint256 b0 = _remaining(accountB);
        SimResult memory r = sponsoredTx(_goodTx(accountB));
        assertTrue(r.approved, "B is approved");
        assertTrue(r.success, "B's call succeeds");
        assertLt(_remaining(accountB), b0, "B's quota is used as intended");
    }

    // ---- C: concurrency ------------------------------------------------------------------------

    function test_C_lastSlot_atMostOneApproved() public {
        if (!_prepareSharedLastSlot(accountA, accountB)) return;
        SimResult memory r1 = sponsoredTx(_goodTx(accountA));
        SimResult memory r2 = sponsoredTx(_goodTx(accountB));
        uint256 approved = (r1.approved ? 1 : 0) + (r2.approved ? 1 : 0);
        assertLe(approved, 1, "at most one request may take the last slot");
        assertEq(approved, 1, "and the slot is not lost");
    }
}
