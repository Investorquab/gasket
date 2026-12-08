// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
struct Call { address to; uint256 value; bytes data; }
// Field types only; names deliberately neutral (f4, f5, f6) so the probe assumes neither layout.
struct Ctx { uint256 chainId; address sender; uint64 nonce; uint64 f4; uint256 f5; uint256 f6; Call[] calls; bytes payerData; }
interface IFaucet {
    function willPay(Ctx calldata ctx) external returns (bool);
    function allowanceOf(address) external view returns (uint256);
}
contract LayoutProbe {
    function probe(address faucet, uint64 f4, uint256 f5, uint256 f6, address target, bytes calldata data)
        external returns (bool ok, uint256 charged)
    {
        Call[] memory calls = new Call[](1);
        calls[0] = Call(target, 0, data);
        uint256 before = IFaucet(faucet).allowanceOf(address(this));
        ok = IFaucet(faucet).willPay(Ctx(block.chainid, address(this), 0, f4, f5, f6, calls, ""));
        charged = before - IFaucet(faucet).allowanceOf(address(this));
    }
}
