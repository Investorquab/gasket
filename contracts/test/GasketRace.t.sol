// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GasketFixture} from "./GasketFixture.sol";
import {GasketSponsor} from "../src/GasketSponsor.sol";
import {Reason} from "../src/GasketTypes.sol";

/// @notice Bonus challenge:03, the "Concurrent Last-1-Slot Race", on Gasket's sharded circuit breaker (R8).
/// @dev willPay must not write a shared hot slot (Atlantic serializes transactions that touch the same slot,
///      see docs/research + the starter kit sponsor policy), so the global cap is split across GLOBAL_SHARDS and
///      each sender draws from the shard for its address. Within one shard the race is still exact: willPay
///      reserves the shard on approval before the next willPay runs, so the shard is never overspent. Every racer
///      here is chosen to land in the SAME shard, which reproduces the last-1-slot contention: exactly the shard's
///      slots win, every other racer is refused GLOBAL_CAP, and the shard counter never passes its cap. SponsorSim
///      runs same-block calls in call order, which is the race.
///
///      This is the offline evidence for the optional challenge:03. The organiser confirmed (2026-12-10, see
///      docs/research/RESEARCH.md) there is no shared public race-pool sponsor and no live step; a live run would
///      need our own shared-quota sponsor and Track 1 funding. The developer chose this offline proof. Sharding is
///      why Gasket is fundable (no hot slot) and also why cross-shard senders never contend: the race is per shard.
contract GasketRaceTest is GasketFixture {
    uint256 internal constant SHARDS = 8; // must match GasketSponsor.GLOBAL_SHARDS
    uint256 internal constant SHARD = 0; // the shard every racer in this test lands in

    function setUp() public {
        _setUpSim();
    }

    /// @dev Deploy a sponsor whose chosen shard holds exactly `slots` approvals.
    function _deployPool(uint128 slots) internal {
        GasketSponsor.Config memory cfg = _defaultConfig();
        // shard cap = globalCapPerPeriod / SHARDS, so size the global cap to give this shard `slots` slots.
        cfg.globalCapPerPeriod = uint128(COST) * slots * uint128(SHARDS);
        _deployGasket(cfg);
    }

    /// @dev A fresh, funded racer whose address lands in SHARD. All racers share one generous bucket, so the
    ///      shard is the only limit.
    function _racer(uint256 i) internal returns (address a) {
        uint256 n;
        while (true) {
            a = vm.addr(uint256(keccak256(abi.encode("racer", i, n))) % (2 ** 128) + 1);
            if (uint256(uint160(a)) % SHARDS == SHARD) break;
            n++;
        }
        _assign(a, BUCKET_A);
    }

    function _reason(SimTx memory t) internal view returns (Reason r) {
        (, r,) = sponsor.previewWillPay(buildContext(t));
    }

    /// @dev Run `racers` senders at the shard in call order; return how many won.
    function _race(uint256 racers, uint128 slots) internal returns (uint256 won) {
        _deployPool(slots);
        for (uint256 i = 0; i < racers; i++) {
            address r = _racer(i);
            if (sponsoredTx(_incrementTx(r, 1)).approved) {
                won++;
            } else {
                assertEq(
                    uint8(_reason(_incrementTx(r, 1))),
                    uint8(Reason.GLOBAL_CAP),
                    "a loser is refused for the shard, not the bucket"
                );
            }
        }
    }

    /// @notice Last-1-slot: five racers in one shard, one slot. Exactly one wins; the shard is not overspent.
    function test_lastOneSlot_exactlyOneWinner() public {
        uint256 won = _race(5, 1);
        assertEq(won, 1, "exactly one winner for one slot");
        assertEq(sponsor.globalSpentShard(SHARD), uint128(COST), "shard spent is exactly one slot, never more");
    }

    /// @notice A three-slot shard: eight racers, exactly three win, the shard is filled, not overspent.
    function test_threeSlots_exactlyThreeWinners() public {
        uint256 won = _race(8, 3);
        assertEq(won, 3, "exactly three winners for three slots");
        assertEq(sponsor.globalSpentShard(SHARD), uint128(COST) * 3, "shard spent is exactly three slots, never more");
    }

    /// @notice The slot goes to the first to arrive; a later racer in the same shard loses it.
    function test_firstComeWins_laterLoses() public {
        _deployPool(1);
        address early = _racer(0);
        address late = _racer(1);
        assertTrue(sponsoredTx(_incrementTx(early, 1)).approved, "first racer wins the slot");
        assertFalse(sponsoredTx(_incrementTx(late, 1)).approved, "second racer is refused");
        assertEq(uint8(_reason(_incrementTx(late, 1))), uint8(Reason.GLOBAL_CAP), "refused for the shard, not the bucket");
    }

    /// @notice The shard refills next period: the loser wins once the owner bumps the epoch.
    function test_poolRefillsNextPeriod() public {
        _deployPool(1);
        address a = _racer(0);
        address b = _racer(1);
        assertTrue(sponsoredTx(_incrementTx(a, 1)).approved);
        assertEq(uint8(_reason(_incrementTx(b, 1))), uint8(Reason.GLOBAL_CAP), "shard is full this period");
        vm.prank(owner);
        sponsor.bumpEpoch();
        assertEq(uint8(_reason(_incrementTx(b, 1))), uint8(Reason.OK), "shard refills next epoch");
    }
}
