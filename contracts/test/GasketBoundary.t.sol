// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SponsorBoundarySuite} from "./sim/SponsorBoundarySuite.sol";
import {GasketFixture} from "./GasketFixture.sol";
import {AccessMode} from "../src/GasketTypes.sol";

/// @notice The full boundary suite against GasketSponsor with per-account buckets (OPEN access).
contract GasketBoundaryOpenTest is SponsorBoundarySuite, GasketFixture {
    function _deploySponsorAndAccounts() internal virtual override {
        _deployGasket(_defaultConfig());
        _assign(accountA, BUCKET_A);
        _assign(accountB, BUCKET_B);
        // accountC: no bucket, and no default bucket -> zero quota
    }

    function _sponsor() internal view override returns (address) {
        return address(sponsor);
    }

    function _goodTx(address sender) internal virtual override returns (SimTx memory) {
        return _incrementTx(sender, 1);
    }

    function _revertingTx(address sender) internal virtual override returns (SimTx memory) {
        return _incrementTx(sender, 0); // GaslessCounter reverts on 0, like the reference app
    }

    function _gasCap() internal pure override returns (uint256) {
        return GAS_CAP;
    }

    function _remaining(address account) internal view override returns (uint256) {
        return sponsor.remainingBudget(account);
    }

    function _prepareSharedLastSlot(address x, address y) internal override returns (bool) {
        vm.prank(owner);
        sponsor.setBucket(BUCKET_SHARED, uint128(COST)); // exactly one more approval
        _assign(x, BUCKET_SHARED);
        _assign(y, BUCKET_SHARED);
        return true;
    }
}

/// @notice The same suite with vouchers required (R5): every good call carries a voucher bound to it.
contract GasketBoundaryVoucherTest is GasketBoundaryOpenTest {
    function _deploySponsorAndAccounts() internal override {
        super._deploySponsorAndAccounts();
        vm.prank(owner);
        sponsor.setAccessMode(AccessMode.VOUCHER, bytes32(0));
    }

    function _goodTx(address sender) internal override returns (SimTx memory) {
        return _withVoucher(_incrementTx(sender, 1));
    }

    function _revertingTx(address sender) internal override returns (SimTx memory) {
        return _withVoucher(_incrementTx(sender, 0));
    }
}
