// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GasketFixture} from "./GasketFixture.sol";
import {GasketSponsor} from "../src/GasketSponsor.sol";
import {Reason, AccessMode, Voucher} from "../src/GasketTypes.sol";
import {PaymentContext, Call} from "../src/interfaces/ISponsor.sol";
import {GaslessCounter} from "../src/examples/GaslessCounter.sol";
/// @notice One test per rule, asserting the exact reason code, so a test cannot pass for the wrong reason.
contract GasketRulesTest is GasketFixture {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");

    function setUp() public virtual {
        _setUpSim();
        _deployGasket(_defaultConfig());
        _assign(alice, BUCKET_A);
        _assign(bob, BUCKET_B);
    }

    // ---- helpers -------------------------------------------------------------------------------

    function _reason(SimTx memory t) internal view returns (Reason r) {
        (, r,) = sponsor.previewWillPay(buildContext(t));
    }

    function _setConfig(GasketSponsor.Config memory c) internal {
        vm.prank(owner);
        sponsor.setConfig(c);
    }

    // ---- basics --------------------------------------------------------------------------------

    function test_preview_approves_andWritesNothing() public {
        uint256 before = sponsor.remainingBudget(alice);
        (bool ok, Reason r, uint256 reserved) = sponsor.previewWillPay(buildContext(_incrementTx(alice, 1)));
        assertTrue(ok);
        assertEq(uint8(r), uint8(Reason.OK));
        assertEq(reserved, COST);
        assertEq(sponsor.remainingBudget(alice), before, "preview must not spend");
    }

    function test_approvedCall_chargesReservation_andRunsTarget() public {
        SimResult memory res = sponsoredTx(_incrementTx(alice, 3));
        assertTrue(res.approved && res.success);
        assertEq(counter.countOf(alice), 3, "msg.sender is preserved");
        assertEq(sponsor.remainingBudget(alice), BUDGET - COST, "reservation charged, not gasUsed");
    }

    function test_wrongCaller_isRefused() public {
        PaymentContext memory ctx = buildContext(_incrementTx(alice, 1));
        vm.prank(carol); // someone else calling willPay with alice as ctx.sender
        vm.expectEmit(true, false, false, true, address(sponsor));
        emit GasketSponsor.Refused(alice, Reason.WRONG_CALLER);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudget(alice), BUDGET);
    }

    function test_wrongChain_isRefused() public {
        PaymentContext memory ctx = buildContext(_incrementTx(alice, 1));
        ctx.chainId = 1;
        (, Reason r,) = sponsor.previewWillPay(ctx);
        assertEq(uint8(r), uint8(Reason.WRONG_CHAIN));
    }

    function test_twoCalls_isRefused() public {
        PaymentContext memory ctx = buildContext(_incrementTx(alice, 1));
        Call[] memory calls = new Call[](2);
        calls[0] = ctx.calls[0];
        calls[1] = ctx.calls[0];
        ctx.calls = calls;
        (, Reason r,) = sponsor.previewWillPay(ctx);
        assertEq(uint8(r), uint8(Reason.BAD_CALL_COUNT));
    }

    // ---- R1 call allowlist ---------------------------------------------------------------------

    function test_R1_unknownTarget_unknownSelector_value() public {
        SimTx memory t = _incrementTx(alice, 1);
        t.to = carol;
        assertEq(uint8(_reason(t)), uint8(Reason.TARGET_NOT_ALLOWED));

        t = _incrementTx(alice, 1);
        t.data = abi.encodeWithSignature("countOf(address)", alice);
        assertEq(uint8(_reason(t)), uint8(Reason.TARGET_NOT_ALLOWED));

        t = _incrementTx(alice, 1);
        t.value = 1 wei;
        assertEq(uint8(_reason(t)), uint8(Reason.VALUE_NOT_ALLOWED));
    }

    function test_R1_valueAllowed_whenRuleSaysSo() public {
        vm.prank(owner);
        sponsor.setCallRule(address(counter), GaslessCounter.increment.selector, true, true, 0);
        SimTx memory t = _incrementTx(alice, 1);
        t.value = 1 wei;
        assertEq(uint8(_reason(t)), uint8(Reason.OK));
    }

    function test_R1_ruleCanBeDisabled() public {
        vm.prank(owner);
        sponsor.setCallRule(address(counter), GaslessCounter.increment.selector, false, false, 0);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.TARGET_NOT_ALLOWED));
    }

    // ---- R2 gas and fee caps -------------------------------------------------------------------

    function test_R2_globalGasCap_andFeeCap() public {
        SimTx memory t = _incrementTx(alice, 1);
        t.gasLimit = GAS_CAP + 1;
        assertEq(uint8(_reason(t)), uint8(Reason.GAS_LIMIT_TOO_HIGH));
        t = _incrementTx(alice, 1);
        t.maxFeePerGas = FEE_CAP + 1;
        assertEq(uint8(_reason(t)), uint8(Reason.FEE_TOO_HIGH));
    }

    function test_R2_perRuleGasCap_isTighter() public {
        vm.prank(owner);
        sponsor.setCallRule(address(counter), GaslessCounter.increment.selector, true, false, 50_000);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.GAS_LIMIT_TOO_HIGH));
    }

    // ---- R3 buckets ----------------------------------------------------------------------------

    function test_R3_noBucket() public view {
        assertEq(uint8(_reason(_incrementTx(carol, 1))), uint8(Reason.NO_BUCKET));
    }

    function test_R3_bucketRunsDry_thenResetsNextPeriod() public {
        for (uint256 i; i < 10; ++i) {
            assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        }
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.BUCKET_EMPTY));
        assertEq(sponsor.remainingBudget(bob), BUDGET, "bob's bucket is separate");
        vm.prank(owner);
        sponsor.bumpEpoch();
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.OK), "new period, fresh budget");
        assertEq(sponsor.remainingBudget(alice), BUDGET);
    }

    function test_R3_defaultBucket_coversUnassignedAccounts() public {
        vm.startPrank(owner);
        sponsor.setBucket(9, BUDGET);
        sponsor.setDefaultBucket(9);
        vm.stopPrank();
        assertEq(uint8(_reason(_incrementTx(carol, 1))), uint8(Reason.OK));
        assertEq(sponsor.bucketOf(carol), 9);
    }

    function test_R3_sharedGroupBucket_isolatedFromOthers() public {
        vm.prank(owner);
        sponsor.setBucket(BUCKET_SHARED, uint128(COST * 2));
        _assign(alice, BUCKET_SHARED);
        _assign(carol, BUCKET_SHARED);
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        assertTrue(sponsoredTx(_incrementTx(carol, 1)).approved);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.BUCKET_EMPTY), "group budget shared");
        assertEq(sponsor.remainingBudget(bob), BUDGET, "other buckets untouched");
    }

    function test_R3_onlyBucketManagerOrOwner() public {
        vm.prank(carol);
        vm.expectRevert(GasketSponsor.NotBucketManager.selector);
        sponsor.setBucket(5, 1);

        vm.prank(owner);
        sponsor.setBucketManager(bob);
        vm.prank(bob);
        sponsor.setBucket(5, 1);
        vm.prank(owner);
        vm.expectRevert(GasketSponsor.BadBucket.selector);
        sponsor.setBucket(0, 1);
    }

    // ---- R4 rate limit and cooldown ------------------------------------------------------------

    function test_R4_cooldown() public {
        GasketSponsor.Config memory c = _defaultConfig();
        c.cooldownSeconds = 1; // epochs
        _setConfig(c);
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.COOLDOWN));
        vm.prank(owner);
        sponsor.bumpEpoch();
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.OK));
    }

    function test_R4_rateLimit_perWindow() public {
        GasketSponsor.Config memory c = _defaultConfig();
        c.maxCallsPerWindow = 2;
        c.windowSeconds = 1; // epochs
        _setConfig(c);
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.RATE_LIMITED));
        assertEq(uint8(_reason(_incrementTx(bob, 1))), uint8(Reason.OK), "limits are per account");
        vm.prank(owner);
        sponsor.bumpEpoch();
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved, "new window");
    }

    function test_R4_rateLimitNeedsWindow() public {
        GasketSponsor.Config memory c = _defaultConfig();
        c.maxCallsPerWindow = 2;
        vm.prank(owner);
        vm.expectRevert(GasketSponsor.BadConfig.selector);
        sponsor.setConfig(c);
    }

    // ---- R5 vouchers ---------------------------------------------------------------------------

    function _voucherMode() internal {
        vm.prank(owner);
        sponsor.setAccessMode(AccessMode.VOUCHER, bytes32(0));
    }

    function test_R5_voucher_happyPath_andReplayRefused() public {
        _voucherMode();
        SimTx memory t = _withVoucher(_incrementTx(alice, 1));
        assertTrue(sponsoredTx(t).approved);
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_USED), "a voucher is single-use");
    }

    function test_R5_missingOrMalformed() public {
        _voucherMode();
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.VOUCHER_MISSING));
        SimTx memory t = _incrementTx(alice, 1);
        t.payerData = new bytes(100); // too short to hold a voucher and a signature
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_MISSING));
        t.payerData = new bytes(400); // decodes, but as a voucher for address(0xff) with no signature
        t.payerData[31] = 0xff;
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_INVALID));
        t.payerData = abi.encodePacked(new bytes(320), hex"ffffffff"); // the bytes offset points nowhere
        t.payerData[319] = 0xff;
        assertTrue(_reason(t) != Reason.OK, "garbage is never approved");
    }

    function test_R5_boundToSender_target_data_andCaps() public {
        _voucherMode();
        SimTx memory t = _withVoucher(_incrementTx(alice, 1));

        SimTx memory other = t;
        other.sender = carol;
        assertEq(uint8(_reason(other)), uint8(Reason.VOUCHER_INVALID), "voucher is bound to alice (checked before budget)");
        _assign(carol, BUCKET_B);
        assertEq(uint8(_reason(other)), uint8(Reason.VOUCHER_INVALID), "still refused once carol has a bucket");

        SimTx memory changedData = t;
        changedData.data = abi.encodeCall(GaslessCounter.increment, (2));
        assertEq(uint8(_reason(changedData)), uint8(Reason.VOUCHER_INVALID), "voucher is bound to the calldata");

        SimTx memory moreGas = t;
        moreGas.gasLimit = TX_GAS + 1;
        assertEq(uint8(_reason(moreGas)), uint8(Reason.VOUCHER_INVALID), "voucher caps the gas limit");
    }

    function test_R5_expired() public {
        _voucherMode();
        SimTx memory t = _withVoucher(_incrementTx(alice, 1));
        vm.startPrank(owner);
        sponsor.bumpEpoch(); // expiryEpoch = signEpoch + 1
        sponsor.bumpEpoch(); // now currentEpoch > expiryEpoch
        vm.stopPrank();
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_EXPIRED));
    }

    function test_R5_wrongSigner() public {
        _voucherMode();
        SimTx memory t = _withVoucher(_incrementTx(alice, 1));
        vm.prank(owner);
        sponsor.setVoucherSigner(makeAddr("anotherSigner"));
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_INVALID));
    }

    function test_R5_revokedBeforeUse() public {
        _voucherMode();
        SimTx memory t = _withVoucher(_incrementTx(alice, 1));
        vm.prank(signer);
        sponsor.revokeVoucher(voucherNonce);
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_USED));
        vm.prank(carol);
        vm.expectRevert(GasketSponsor.NotOwner.selector);
        sponsor.revokeVoucher(123);
    }

    function test_R5_wildcardDataHash_allowsAnyArgs() public {
        _voucherMode();
        SimTx memory t = _incrementTx(alice, 7);
        Voucher memory v = Voucher(alice, address(counter), GaslessCounter.increment.selector, bytes32(0), uint64(TX_GAS), uint128(TX_FEE), uint64(sponsor.currentEpoch() + 1), 42);
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(signerKey, sponsor.voucherDigest(v));
        t.payerData = abi.encode(v, abi.encodePacked(r, s, vv));
        assertEq(uint8(_reason(t)), uint8(Reason.OK));
    }

    function test_R5_contractSigner_notAccepted_eoaOnly() public {
        // Policy: willPay makes no external calls, so ERC-1271 contract signers are not supported. The voucher
        // signature must recover to the signer address as an EOA. Point the signer at a contract address and a
        // valid EOA-key signature can no longer satisfy it.
        _voucherMode();
        vm.prank(owner);
        sponsor.setVoucherSigner(address(counter)); // a contract, not the EOA the signature recovers to
        SimTx memory t = _withVoucher(_incrementTx(alice, 1)); // signed by signerKey, recovers to the EOA `signer`
        assertEq(uint8(_reason(t)), uint8(Reason.VOUCHER_INVALID), "an ERC-1271 / contract signer is not accepted");
    }

    // ---- R6 Merkle allowlist -------------------------------------------------------------------

    function _leaf(address a) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(a))));
    }

    function test_R6_merkle_validAndInvalid() public {
        // Two-leaf tree: root = hash of the sorted pair.
        bytes32 la = _leaf(alice);
        bytes32 lb = _leaf(bob);
        bytes32 root = la < lb ? keccak256(abi.encode(la, lb)) : keccak256(abi.encode(lb, la));
        vm.prank(owner);
        sponsor.setAccessMode(AccessMode.MERKLE, root);

        bytes32[] memory proofA = new bytes32[](1);
        proofA[0] = lb;
        SimTx memory t = _incrementTx(alice, 1);
        t.payerData = abi.encode(proofA);
        assertEq(uint8(_reason(t)), uint8(Reason.OK));

        SimTx memory c = _incrementTx(carol, 1);
        c.payerData = abi.encode(proofA);
        assertEq(uint8(_reason(c)), uint8(Reason.NOT_ON_ALLOWLIST), "carol is not in the tree");

        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.NOT_ON_ALLOWLIST), "no proof");
    }

    // ---- R7 revert strikes ---------------------------------------------------------------------

    function _strikeConfig() internal {
        GasketSponsor.Config memory c = _defaultConfig();
        c.maxStrikes = 2;
        c.strikeCooldown = 1; // epochs
        _setConfig(c);
    }

    function test_R7_successfulCallsNeverStrike() public {
        _strikeConfig();
        for (uint256 i; i < 5; ++i) {
            assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        }
        (,,,, uint8 strikes, bool pending) = sponsor.accounts(alice);
        assertEq(strikes, 0);
        assertFalse(pending, "the target acknowledged the last call");
    }

    function test_R7_repeatedReverts_strikeOut_thenCoolOff() public {
        _strikeConfig();
        assertTrue(sponsoredTx(_incrementTx(alice, 0)).approved); // reverts: pending stays set
        assertTrue(sponsoredTx(_incrementTx(alice, 0)).approved); // strike 1, reverts again
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.STRIKED_OUT), "strike 2 reached");
        assertEq(uint8(_reason(_incrementTx(bob, 1))), uint8(Reason.OK), "only alice is affected");
        vm.prank(owner);
        sponsor.bumpEpoch();
        SimResult memory r = sponsoredTx(_incrementTx(alice, 1));
        assertTrue(r.approved && r.success, "after the cool-off, alice is served again");
        (,,,, uint8 strikes,) = sponsor.accounts(alice);
        assertEq(strikes, 0, "strikes reset after the cool-off");
    }

    function test_R7_targetWithoutAck_neverPends() public {
        _strikeConfig();
        vm.prank(owner);
        sponsor.setAckTarget(address(counter), false);
        sponsoredTx(_incrementTx(alice, 0));
        sponsoredTx(_incrementTx(alice, 0));
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.OK), "R7 needs a GasketAware target");
    }

    function test_R7_directWillPay_onlyHurtsTheCaller() public {
        _strikeConfig();
        directWillPay(_incrementTx(alice, 1)); // approves, sets pending, target never runs
        directWillPay(_incrementTx(alice, 1)); // strike 1
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.STRIKED_OUT), "self-inflicted");
        assertEq(uint8(_reason(_incrementTx(bob, 1))), uint8(Reason.OK), "nobody else is affected");
        assertEq(simRegistry.lockedBalanceOf(address(sponsor)), 1 ether, "the sponsor paid nothing");
    }

    function test_R7_unlistedTarget_stillWorks() public {
        // Regression: a GasketAware target whose sponsor has not listed it must not revert.
        vm.prank(owner);
        sponsor.setAckTarget(address(counter), false);
        SimResult memory r = sponsoredTx(_incrementTx(alice, 2));
        assertTrue(r.approved && r.success, "sponsored call succeeds without the ack listing");
        vm.prank(carol);
        counter.increment(1); // a normal, self-paid call also works
        assertEq(counter.countOf(carol), 1);
    }

    function test_R7_onlyAckTargetsCanAck() public {
        vm.prank(carol);
        vm.expectRevert(GasketSponsor.NotAckTarget.selector);
        sponsor.ack(alice);
    }

    // ---- R8 circuit breaker --------------------------------------------------------------------

    function test_R8_globalCapPerPeriod() public {
        // R8 is sharded across 8 buckets to avoid a hot slot; each sender draws from the shard for its address.
        // Size the global cap so alice's shard holds exactly two approvals.
        GasketSponsor.Config memory c = _defaultConfig();
        c.globalCapPerPeriod = uint128(COST * 2 * 8); // shard cap = COST * 2
        _setConfig(c);
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        assertTrue(sponsoredTx(_incrementTx(alice, 1)).approved);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.GLOBAL_CAP), "alice's shard is full");
        vm.prank(owner);
        sponsor.bumpEpoch();
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.OK), "shard refills next epoch");
    }

    function test_R8_lockedBalanceFloor() public {
        GasketSponsor.Config memory c = _defaultConfig();
        c.minLockedBalance = uint128(1 ether); // the whole balance is the floor
        _setConfig(c);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.LOW_BALANCE));
        sponsor.fund{value: 1 ether}();
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.OK), "topped up");
    }

    // ---- R9 owner controls ---------------------------------------------------------------------

    function test_R9_pause() public {
        vm.prank(owner);
        sponsor.setPaused(true);
        assertEq(uint8(_reason(_incrementTx(alice, 1))), uint8(Reason.PAUSED));
    }

    function test_R9_twoStepOwnership() public {
        vm.prank(owner);
        sponsor.transferOwnership(bob);
        assertEq(sponsor.owner(), owner, "not transferred until accepted");
        vm.prank(carol);
        vm.expectRevert(GasketSponsor.NotPendingOwner.selector);
        sponsor.acceptOwnership();
        vm.prank(bob);
        sponsor.acceptOwnership();
        assertEq(sponsor.owner(), bob);
    }

    function test_R9_adminFunctionsAreOwnerOnly() public {
        vm.startPrank(carol);
        vm.expectRevert(GasketSponsor.NotOwner.selector);
        sponsor.setPaused(true);
        vm.expectRevert(GasketSponsor.NotOwner.selector);
        sponsor.setCallRule(address(counter), bytes4(0), true, true, 0);
        vm.expectRevert(GasketSponsor.NotOwner.selector);
        sponsor.setConfig(_defaultConfig());
        vm.expectRevert(GasketSponsor.NotOwner.selector);
        sponsor.setVoucherSigner(carol);
        vm.expectRevert(GasketSponsor.NotOwner.selector);
        sponsor.requestWithdraw(1);
        vm.stopPrank();
    }

    function test_R9_badConfigRejected() public {
        GasketSponsor.Config memory c = _defaultConfig();
        c.periodSeconds = 0;
        vm.prank(owner);
        vm.expectRevert(GasketSponsor.BadConfig.selector);
        sponsor.setConfig(c);
    }

    // ---- funding -------------------------------------------------------------------------------

    function test_fund_withdraw_claim() public {
        assertEq(sponsor.lockedBalance(), 1 ether);
        vm.prank(owner);
        sponsor.requestWithdraw(0.4 ether);
        assertEq(sponsor.lockedBalance(), 0.6 ether);
        address payable dest = payable(makeAddr("dest"));
        vm.prank(owner);
        sponsor.claimWithdraw(dest);
        assertEq(dest.balance, 0.4 ether);
    }

    // ---- fuzz ----------------------------------------------------------------------------------

    /// Whatever gas limit and fee a sender picks, an approval never reserves more than the caps allow.
    function testFuzz_approvalNeverExceedsCaps(uint256 gasLimit, uint256 fee) public {
        gasLimit = bound(gasLimit, 0, uint256(GAS_CAP) * 4);
        fee = bound(fee, 0, uint256(FEE_CAP) * 4);
        SimTx memory t = _incrementTx(alice, 1);
        t.gasLimit = gasLimit;
        t.maxFeePerGas = fee;
        (bool ok,, uint256 reserved) = sponsor.previewWillPay(buildContext(t));
        if (ok) {
            assertLe(gasLimit, GAS_CAP);
            assertLe(fee, FEE_CAP);
            assertLe(reserved, BUDGET);
        }
    }

    // ---- registry gas price cap (the node's check, before willPay) ----

    function test_registryCap_followsFeeCap_atDeployAndOnSetConfig() public {
        assertEq(simRegistry.maxGasPriceOf(address(sponsor)), FEE_CAP);
        assertEq(sponsor.registryMaxGasPrice(), FEE_CAP);
        GasketSponsor.Config memory c = _defaultConfig();
        c.maxFeePerGas = 5 gwei;
        vm.prank(owner);
        sponsor.setConfig(c);
        assertEq(sponsor.registryMaxGasPrice(), 5 gwei);
    }

    function test_registryCap_nodeRefusesAbovePayerCap_beforeWillPay() public {
        SimTx memory t = _incrementTx(alice, 1);
        t.maxFeePerGas = FEE_CAP + 1;
        uint256 remainingBefore = sponsor.remainingBudget(alice);
        uint256 lockedBefore = sponsor.lockedBalance();
        vm.recordLogs();
        SimResult memory r = sponsoredTx(t);
        assertTrue(r.nodeRejected);
        assertFalse(r.approved);
        assertEq(r.sponsorFee, 0);
        assertEq(sponsor.remainingBudget(alice), remainingBefore);
        assertEq(sponsor.lockedBalance(), lockedBefore);
        assertEq(counter.countOf(alice), 0);
        // willPay never ran, so the sponsor emitted nothing (only the simulator's own SimRejected).
        assertEq(vm.getRecordedLogs().length, 1);
    }

    function test_registryCap_zeroCapRefusesEverything() public {
        // A sponsor that never set its cap (the bug the first Atlantic rehearsal hit) sponsors nothing.
        vm.prank(address(sponsor));
        simRegistry.setMaxGasPrice(0);
        SimResult memory r = sponsoredTx(_incrementTx(alice, 1));
        assertTrue(r.nodeRejected);
        assertEq(counter.countOf(alice), 0);
    }

    // ---- PaymentContext field order (pinned to the spec, independent of our own struct) ----

    /// @dev The spec's field order with positional names, so this test cannot drift with ISponsor.sol.
    struct SpecCall {
        address to;
        uint256 value;
        bytes data;
    }

    struct SpecContext {
        uint256 chainId;
        address sender;
        uint64 nonce;
        uint64 field4GasLimit;
        uint256 field5MaxFeePerGas;
        uint256 field6MaxPriorityFeePerGas;
        SpecCall[] calls;
        bytes payerData;
    }

    function test_paymentContext_readsTheSpecFieldOrder() public {
        SpecCall[] memory calls = new SpecCall[](1);
        calls[0] = SpecCall(address(counter), 0, abi.encodeCall(GaslessCounter.increment, (1)));
        // A priority fee far above the fee cap: under the old order it would sit in the maxFeePerGas slot
        // and be refused with FEE_TOO_HIGH, and gasLimit would read the fee.
        SpecContext memory c = SpecContext(block.chainid, alice, 0, uint64(TX_GAS), TX_FEE, 1000 gwei, calls, "");
        bytes memory callData = abi.encodeWithSelector(bytes4(0x1e0cf379), c);
        assertEq(bytes4(callData), sponsor.willPay.selector, "selector");

        (bool ok, bytes memory ret) = address(sponsor).staticcall(
            abi.encodePacked(sponsor.previewWillPay.selector, _slice(callData, 4))
        );
        assertTrue(ok);
        (bool approved, Reason reason, uint256 reserved) = abi.decode(ret, (bool, Reason, uint256));
        assertEq(uint8(reason), uint8(Reason.OK));
        assertTrue(approved);
        assertEq(reserved, TX_GAS * TX_FEE, "reserves field4 x field5");

        c.field4GasLimit = GAS_CAP + 1;
        (, ret) = address(sponsor).staticcall(
            abi.encodePacked(sponsor.previewWillPay.selector, _slice(abi.encodeWithSelector(bytes4(0x1e0cf379), c), 4))
        );
        (, reason,) = abi.decode(ret, (bool, Reason, uint256));
        assertEq(uint8(reason), uint8(Reason.GAS_LIMIT_TOO_HIGH), "field4 is the gas limit");
    }

    function _slice(bytes memory b, uint256 from) internal pure returns (bytes memory out) {
        out = new bytes(b.length - from);
        for (uint256 i; i < out.length; ++i) out[i] = b[from + i];
    }
}
