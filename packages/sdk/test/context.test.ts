import { describe, expect, it } from "vitest";
import { decodeAbiParameters, encodeFunctionData, parseAbiParameters, slice, toFunctionSelector } from "viem";
import { sponsorAbi } from "../src/abi.js";
import { buildContext } from "../src/preflight.js";

// The protocol spec's PaymentContext with positional names (PharosNetwork/pharos-proposal,
// proposals/sponsored_transaction.md). Kept separate from src/abi.ts so this test cannot drift with it.
const SPEC = parseAbiParameters(
  "(uint256 chainId, address sender, uint64 nonce, uint64 field4, uint256 field5, uint256 field6, (address,uint256,bytes)[] calls, bytes payerData)",
);

describe("PaymentContext", () => {
  it("encodes gasLimit, maxFeePerGas and maxPriorityFeePerGas in the spec's positions 4, 5 and 6", () => {
    const ctx = buildContext({
      chainId: 688689n,
      sender: "0x00000000000000000000000000000000000000a1",
      nonce: 7n,
      gasLimit: 111_111n,
      maxFeePerGas: 2_222_222n,
      maxPriorityFeePerGas: 3_333n,
      to: "0x00000000000000000000000000000000000000c1",
      value: 0n,
      data: "0x7cf5dab0",
      payerData: "0x",
    });
    const data = encodeFunctionData({ abi: sponsorAbi, functionName: "willPay", args: [ctx] });
    expect(slice(data, 0, 4)).toBe("0x1e0cf379");
    expect(toFunctionSelector("willPay((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))")).toBe("0x1e0cf379");
    const [spec] = decodeAbiParameters(SPEC, slice(data, 4));
    expect(spec.nonce).toBe(7n);
    expect(spec.field4).toBe(111_111n);
    expect(spec.field5).toBe(2_222_222n);
    expect(spec.field6).toBe(3_333n);
  });
});
