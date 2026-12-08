// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SponsorSim} from "./sim/SponsorSim.sol";
import {GasketSponsor} from "../src/GasketSponsor.sol";
import {AccessMode, Voucher} from "../src/GasketTypes.sol";
import {GaslessCounter} from "../src/examples/GaslessCounter.sol";

/// @notice Shared deployment for Gasket tests: a funded sponsor, a GasketAware counter, and helpers.
abstract contract GasketFixture is SponsorSim {
    GasketSponsor internal sponsor;
    GaslessCounter internal counter;

    address internal owner = makeAddr("owner");
    address internal signer;
    uint256 internal signerKey;
    uint256 internal voucherNonce;

    uint64 internal constant GAS_CAP = 200_000;
    uint128 internal constant FEE_CAP = 2 gwei;
    uint256 internal constant TX_GAS = 100_000;
    uint256 internal constant TX_FEE = 1 gwei;
    uint256 internal constant COST = TX_GAS * TX_FEE; // reservation per call: 0.0001 PHRS
    uint128 internal constant BUDGET = uint128(COST * 10); // 10 calls per period

    uint32 internal constant BUCKET_A = 1;
    uint32 internal constant BUCKET_B = 2;
    uint32 internal constant BUCKET_SHARED = 3;

    function _defaultConfig() internal pure returns (GasketSponsor.Config memory c) {
        c.periodSeconds = 1 days;
        c.maxGasLimit = GAS_CAP;
        c.maxFeePerGas = FEE_CAP;
    }

    function _deployGasket(GasketSponsor.Config memory cfg) internal {
        (signer, signerKey) = makeAddrAndKey("voucherSigner");
        sponsor = new GasketSponsor(address(simRegistry), owner, cfg);
        counter = new GaslessCounter(address(sponsor));
        vm.startPrank(owner);
        sponsor.setCallRule(address(counter), GaslessCounter.increment.selector, true, false, 0);
        sponsor.setAckTarget(address(counter), true);
        sponsor.setVoucherSigner(signer);
        sponsor.setBucket(BUCKET_A, BUDGET);
        sponsor.setBucket(BUCKET_B, BUDGET);
        vm.stopPrank();
        vm.deal(address(this), 10 ether);
        sponsor.fund{value: 1 ether}();
    }

    function _assign(address account, uint32 bucketId) internal {
        address[] memory list = new address[](1);
        list[0] = account;
        vm.prank(owner);
        sponsor.assignBucket(list, bucketId);
    }

    function _incrementTx(address sender, uint256 by) internal view returns (SimTx memory t) {
        t = SimTx({
            sender: sender,
            payer: address(sponsor),
            to: address(counter),
            value: 0,
            data: abi.encodeCall(GaslessCounter.increment, (by)),
            gasLimit: TX_GAS,
            maxFeePerGas: TX_FEE,
            payerData: "",
            maxPriorityFeePerGas: 0
        });
    }

    /// @notice Sign a voucher for exactly this transaction and put it in payerData.
    function _withVoucher(SimTx memory t) internal returns (SimTx memory) {
        Voucher memory v = Voucher({
            sender: t.sender,
            target: t.to,
            selector: bytes4(t.data),
            dataHash: keccak256(t.data),
            maxGasLimit: uint64(t.gasLimit),
            maxFeePerGas: uint128(t.maxFeePerGas),
            expiry: uint64(block.timestamp + 1 hours),
            nonce: ++voucherNonce
        });
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(signerKey, sponsor.voucherDigest(v));
        t.payerData = abi.encode(v, abi.encodePacked(r, s, vv));
        return t;
    }
}
