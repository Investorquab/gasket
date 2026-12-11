// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GasketFixture} from "../GasketFixture.sol";
import {GasketSponsor} from "../../src/GasketSponsor.sol";
import {PaymentContext} from "../../src/interfaces/ISponsor.sol";
import {Reason} from "../../src/GasketTypes.sol";

/// @title GasketAudit
/// @notice Tests from the internal security audit (see audit.md). Each test names the finding it covers.
contract GasketAuditTest is GasketFixture {
    address internal attacker = makeAddr("attacker");
    address internal victim = makeAddr("victim");

    function setUp() public {
        _setUpSim();
    }

    // -------------------------------------------------------------------------------------------------
    // F-1 (Medium): a direct willPay call advances SHARED accounting (the global cap, a shared bucket)
    // without any real sponsorship. The protocol calls willPay AS THE SENDER, so the contract cannot tell
    // a real 0x53 validation from a sender's own direct call; both commit. Harmless for a private bucket
    // (self-only), but a member of a shared pool can grief the others for the period at only their own gas
    // cost. Deployment guidance: use per-account buckets, or VOUCHER mode (each direct call burns a nonce),
    // for parties that do not trust each other. These tests DOCUMENT the behaviour so a later change is noticed.
    // -------------------------------------------------------------------------------------------------

    function test_F1_directWillPay_advancesShardCap_withoutSponsoring() public {
        GasketSponsor.Config memory c = _defaultConfig();
        // R8 is now sharded (Atlantic policy forbids a shared hot slot). Shard cap = globalCapPerPeriod / 8;
        // size it so the attacker's shard holds exactly two reservations.
        c.globalCapPerPeriod = uint128(COST * 2 * 8);
        _deployGasket(c);
        _assign(attacker, BUCKET_A);

        // A victim that lands in the SAME shard as the attacker, drawing on a separate bucket.
        address coShard = _addrInShardOf(attacker, "coShardVictim");
        _assign(coShard, BUCKET_B);

        uint256 shard = uint256(uint160(attacker)) % 8;
        uint256 lockedBefore = simRegistry.lockedBalanceOf(address(sponsor));

        // The attacker calls willPay directly (not a 0x53). Each approved call commits the shard counter.
        for (uint256 i; i < 2; i++) {
            (bool approved, bool reverted) = directWillPay(_incrementTx(attacker, 1));
            assertTrue(approved && !reverted, "direct willPay is approved and commits");
        }

        // The attacker's shard reads as fully spent, though the sponsor's locked balance never moved:
        // no gas was actually sponsored by those direct calls.
        assertEq(uint256(sponsor.globalSpentShard(shard)), COST * 2, "the shard counter advanced by the direct calls");
        assertEq(simRegistry.lockedBalanceOf(address(sponsor)), lockedBefore, "no real spend: locked balance unchanged");

        // A genuine request from a co-shard account is refused for the period. Sharding (required by policy) shrank
        // the F-1 blast radius from the whole sponsor to one of eight shards; accounts in other shards are untouched.
        (bool ok, Reason reason,) = sponsor.previewWillPay(buildContext(_incrementTx(coShard, 1)));
        assertFalse(ok, "co-shard account refused");
        assertEq(uint8(reason), uint8(Reason.GLOBAL_CAP), "refused specifically for the shard cap");
    }

    /// @dev Find a funded-capable address in the same R8 shard as `ref` (deterministic brute-force over a label).
    function _addrInShardOf(address ref, string memory label) internal returns (address a) {
        uint256 target = uint256(uint160(ref)) % 8;
        uint256 n;
        while (true) {
            a = vm.addr(uint256(keccak256(abi.encode(label, n))) % (2 ** 128) + 1);
            if (uint256(uint160(a)) % 8 == target) return a;
            n++;
        }
    }

    function test_F1_directWillPay_exhaustsSharedBucket_forCoMember() public {
        _deployGasket(_defaultConfig());
        // One shared bucket holding exactly two reservations, two members drawing on it.
        vm.prank(owner);
        sponsor.setBucket(BUCKET_SHARED, uint128(COST * 2));
        _assign(attacker, BUCKET_SHARED);
        _assign(victim, BUCKET_SHARED);

        for (uint256 i; i < 2; i++) {
            (bool approved,) = directWillPay(_incrementTx(attacker, 1));
            assertTrue(approved, "shared bucket approves the direct call");
        }

        PaymentContext memory ctx = buildContext(_incrementTx(victim, 1));
        (bool ok, Reason reason,) = sponsor.previewWillPay(ctx);
        assertFalse(ok, "co-member refused");
        assertEq(uint8(reason), uint8(Reason.BUCKET_EMPTY), "the shared bucket is exhausted");
    }

    /// @notice A private, per-account bucket is self-only: the attacker can exhaust their OWN bucket this way,
    ///         which harms nobody else. This is the safe configuration for untrusting parties.
    function test_F1_privateBucket_isSelfHarmOnly() public {
        _deployGasket(_defaultConfig());
        _assign(attacker, BUCKET_A);
        _assign(victim, BUCKET_B);

        for (uint256 i; i < 10; i++) directWillPay(_incrementTx(attacker, 1)); // drain BUCKET_A

        // The victim's own bucket is untouched: they are still sponsored.
        PaymentContext memory ctx = buildContext(_incrementTx(victim, 1));
        (bool ok,,) = sponsor.previewWillPay(ctx);
        assertTrue(ok, "a separate per-account bucket is unaffected");
    }

    // -------------------------------------------------------------------------------------------------
    // F-2 (Low, FIXED): maxStrikes > 0 with strikeCooldown == 0 silently disabled R7. _setConfig now rejects it.
    // -------------------------------------------------------------------------------------------------

    function test_F2_setConfig_rejectsStrikesWithoutCooldown() public {
        _deployGasket(_defaultConfig());
        GasketSponsor.Config memory c = _defaultConfig();
        c.maxStrikes = 2;
        c.strikeCooldown = 0;
        vm.prank(owner);
        vm.expectRevert(GasketSponsor.BadConfig.selector);
        sponsor.setConfig(c);
    }

    function test_F2_setConfig_acceptsStrikesWithCooldown() public {
        _deployGasket(_defaultConfig());
        GasketSponsor.Config memory c = _defaultConfig();
        c.maxStrikes = 2;
        c.strikeCooldown = 1 hours;
        vm.prank(owner);
        sponsor.setConfig(c); // no revert
        (,,,,,,, uint64 strikeCooldown,,) = sponsor.config();
        assertEq(strikeCooldown, 1 hours);
    }
}
