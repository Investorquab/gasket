// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ISponsor, PaymentContext, Call} from "../../src/interfaces/ISponsor.sol";
import {MockSponsorRegistry} from "./MockSponsorRegistry.sol";

/// @title SponsorSim
/// @notice Runs a Pharos sponsored (0x53) transaction offline, following the protocol rules that matter for
///         budget safety. Inherit it in a Foundry test, deploy your sponsor against `simRegistry`, and call
///         `sponsoredTx`. Nothing here touches a live network or costs quota.
///
///   0. The node refuses the transaction outright if maxFeePerGas is above the payer's gas price cap in the
///      registry (TX_SPONSOR_GASPRICE_TOO_HIGH on Atlantic). Assumption: this check runs before willPay, so
///      willPay never sees the request (the live error came back even for requests willPay would refuse).
///   1. willPay is called AS THE SENDER (msg.sender == ctx.sender), as on Atlantic.
///   2. If willPay returns false (or reverts), the target never runs and the sponsor pays nothing.
///      On Atlantic an included rejection may charge the SENDER; `rejectedSenderFee` is reserved for that and not charged yet.
///   3. If willPay returns true, the target runs. Writes made inside willPay persist even if the target
///      reverts, because they happen in a separate call frame (exactly the documented Pharos behaviour).
///   4. The sponsor pays gasUsed * gasPrice from its locked registry balance, success or revert.
///
/// @dev Known simplifications (see docs/SPONSORSIM.md): gasUsed is measured inside the EVM call (no intrinsic
///      21k or calldata cost), the effective gas price is `maxFeePerGas`, and transactions in one test run
///      sequentially, so "same block" ordering is the order of calls.
abstract contract SponsorSim is Test {
    struct SimTx {
        address sender;
        address payer; //      the sponsor contract
        address to;
        uint256 value;
        bytes data;
        uint256 gasLimit;
        uint256 maxFeePerGas;
        bytes payerData;
        uint256 maxPriorityFeePerGas;
    }

    struct SimResult {
        bool nodeRejected; //  refused by the node before willPay (gas price above the payer's cap)
        bool approved; //      willPay said yes
        bool willPayReverted;
        bool success; //       the target call succeeded (only meaningful if approved)
        uint256 gasUsed; //    target execution gas
        uint256 sponsorFee; // what the sponsor paid (gasUsed * maxFeePerGas), 0 if refused
        bytes returnData;
    }

    MockSponsorRegistry public simRegistry;
    uint64 internal simNonce;

    /// @notice Gas a rejected-but-included transaction may charge the sender (illustrative, off by default).
    uint256 public rejectedSenderFee;

    event SimSponsored(address indexed sender, address indexed payer, bool success, uint256 gasUsed, uint256 fee);
    event SimRejected(address indexed sender, address indexed payer, bool willPayReverted);

    function _setUpSim() internal {
        simRegistry = new MockSponsorRegistry(address(this));
    }

    /// @notice Build the 8-field context exactly as the protocol would for this transaction.
    function buildContext(SimTx memory t) public view returns (PaymentContext memory ctx) {
        Call[] memory calls = new Call[](1);
        calls[0] = Call({to: t.to, value: t.value, data: t.data});
        ctx = PaymentContext({
            chainId: block.chainid,
            sender: t.sender,
            nonce: simNonce,
            gasLimit: uint64(t.gasLimit),
            maxFeePerGas: t.maxFeePerGas,
            effectivePriorityFeePerGas: t.maxPriorityFeePerGas,
            calls: calls,
            payerData: t.payerData
        });
    }

    /// @notice Run one sponsored transaction through the simulated protocol.
    function sponsoredTx(SimTx memory t) public returns (SimResult memory r) {
        // 0. Node check: the payer's gas price cap.
        if (t.maxFeePerGas > simRegistry.maxGasPriceOf(t.payer)) {
            r.nodeRejected = true;
            emit SimRejected(t.sender, t.payer, false);
            return r;
        }

        PaymentContext memory ctx = buildContext(t);
        simNonce++;

        // 1. Validation: willPay called as the sender.
        vm.prank(t.sender, t.sender);
        try ISponsor(t.payer).willPay(ctx) returns (bool ok) {
            r.approved = ok;
        } catch {
            r.willPayReverted = true;
        }

        if (!r.approved) {
            emit SimRejected(t.sender, t.payer, r.willPayReverted);
            return r;
        }

        // 3. Execution: the target runs as the sender, with the sender's gas limit.
        if (t.value != 0) vm.deal(t.sender, t.sender.balance + t.value);
        uint256 before = gasleft();
        vm.prank(t.sender, t.sender);
        (r.success, r.returnData) = t.to.call{value: t.value, gas: t.gasLimit}(t.data);
        r.gasUsed = before - gasleft();

        // 4. Settlement: the sponsor pays for what was used, success or revert.
        r.sponsorFee = r.gasUsed * t.maxFeePerGas;
        simRegistry.settle(t.payer, r.sponsorFee);
        emit SimSponsored(t.sender, t.payer, r.success, r.gasUsed, r.sponsorFee);
    }

    /// @notice A direct, self-paid call to willPay (a normal transaction, not 0x53). The sender pays its own
    ///         gas; the sponsor pays nothing; any state willPay writes stays.
    function directWillPay(SimTx memory t) public returns (bool approved, bool reverted) {
        PaymentContext memory ctx = buildContext(t);
        vm.prank(t.sender, t.sender);
        try ISponsor(t.payer).willPay(ctx) returns (bool ok) {
            approved = ok;
        } catch {
            reverted = true;
        }
    }

    /// @notice What willPay would say right now, without keeping any state (snapshot and revert).
    function predictWillPay(SimTx memory t) public returns (bool approved) {
        uint256 snap = vm.snapshotState();
        PaymentContext memory ctx = buildContext(t);
        vm.prank(t.sender, t.sender);
        try ISponsor(t.payer).willPay(ctx) returns (bool ok) {
            approved = ok;
        } catch {}
        vm.revertToState(snap);
    }
}
