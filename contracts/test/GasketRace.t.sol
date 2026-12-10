// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GasketFixture} from "./GasketFixture.sol";
import {GasketSponsor} from "../src/GasketSponsor.sol";
import {Reason} from "../src/GasketTypes.sol";

/// @notice Bonus challenge:03, the "Concurrent Last-1-Slot Race".
/// @dev A shared pool (the sponsor's global per-period cap, R8) holds a fixed number of approvals.
///      Several senders race for it in one block. willPay reserves the pool on approval
///      (`globalSpent += cost` before the next willPay runs), so the pool is never overspent:
///      exactly the number of slots win, every other racer is refused GLOBAL_CAP, and `globalSpent`
///      never passes the cap. SponsorSim runs same-block calls in call order, which is the race.
///
///      This proves the race on Gasket's own global cap, offline and reproducibly, and is the evidence
///      for the optional challenge:03. The organiser confirmed (2026-12-10, see docs/research/RESEARCH.md)
///      there is no shared public race-pool sponsor, so there is no live step to wire in; a live run would
///      need our own shared-quota sponsor and Track 1 funding. The developer chose this offline proof.
contract GasketRaceTest is GasketFixture {
    function setUp() public {
        _setUpSim();
    }

    /// @dev Deploy a sponsor whose global pool holds exactly `slots` approvals.
    function _deployPool(uint128 slots) internal {
        GasketSponsor.Config memory cfg = _defaultConfig();
        cfg.globalCapPerPeriod = uint128(COST) * slots;
        _deployGasket(cfg);
    }

    /// @dev A fresh, funded racer. All racers share one generous bucket, so the pool is the only limit.
    function _racer(uint256 i) internal returns (address a) {
        a = makeAddr(string.concat("racer-", vm.toString(i)));
        _assign(a, BUCKET_A);
    }

    function _reason(SimTx memory t) internal view returns (Reason r) {
        (, r,) = sponsor.previewWillPay(buildContext(t));
    }

    /// @dev Run `racers` senders at the pool in call order; return how many won.
    function _race(uint256 racers, uint128 slots) internal returns (uint256 won) {
        _deployPool(slots);
        for (uint256 i = 0; i < racers; i++) {
            address r = _racer(i);
            if (sponsoredTx(_incrementTx(r, 1)).approved) {
                won++;
            } else {
                assertEq(uint8(_reason(_incrementTx(r, 1))), uint8(Reason.GLOBAL_CAP), "a loser is refused for the pool, not the bucket");
            }
        }
    }

    /// @notice Last-1-slot: five racers, one pool slot. Exactly one wins; the pool is not overspent.
    function test_lastOneSlot_exactlyOneWinner() public {
        uint256 won = _race(5, 1);
        assertEq(won, 1, "exactly one winner for one slot");
        assertEq(sponsor.globalSpent(), uint128(COST), "pool spent is exactly one slot, never more");
    }

    /// @notice A three-slot pool: eight racers, exactly three win, the pool is filled, not overspent.
    function test_threeSlots_exactlyThreeWinners() public {
        uint256 won = _race(8, 3);
        assertEq(won, 3, "exactly three winners for three slots");
        assertEq(sponsor.globalSpent(), uint128(COST) * 3, "pool spent is exactly three slots, never more");
    }

    /// @notice The slot goes to the first to arrive; a later racer with the same budget loses it.
    function test_firstComeWins_laterLoses() public {
        _deployPool(1);
        address early = _racer(0);
        address late = _racer(1);
        assertTrue(sponsoredTx(_incrementTx(early, 1)).approved, "first racer wins the slot");
        assertFalse(sponsoredTx(_incrementTx(late, 1)).approved, "second racer is refused");
        assertEq(uint8(_reason(_incrementTx(late, 1))), uint8(Reason.GLOBAL_CAP), "refused for the pool, not the bucket");
    }

    /// @notice The pool refills next period: the loser wins once the global period rolls over.
    function test_poolRefillsNextPeriod() public {
        _deployPool(1);
        address a = _racer(0);
        address b = _racer(1);
        assertTrue(sponsoredTx(_incrementTx(a, 1)).approved);
        assertEq(uint8(_reason(_incrementTx(b, 1))), uint8(Reason.GLOBAL_CAP), "pool is full this period");
        vm.warp(block.timestamp + 1 days + 1);
        assertEq(uint8(_reason(_incrementTx(b, 1))), uint8(Reason.OK), "pool refills next period");
    }
}
