import { describe, expect, it } from "vitest";
import { decodeFunctionData, parseAbi } from "viem";
import { parseArgs } from "../src/main.js";
import { encodeCall } from "../src/commands.js";

describe("argument parsing", () => {
  it("separates positionals, valued flags and boolean flags", () => {
    const r = parseArgs(["send", "5", "--from", "$A", "--broadcast", "--sig", "increment(uint256)"]);
    expect(r.cmd).toBe("send");
    expect(r.positional).toEqual(["5"]);
    expect(r.flags).toEqual({ from: "$A", broadcast: true, sig: "increment(uint256)" });
  });

  it("never treats the next token as the value of a boolean flag", () => {
    const r = parseArgs(["preflight", "--voucher", "2"]);
    expect(r.flags.voucher).toBe(true);
    expect(r.positional).toEqual(["2"]);
  });
});

describe("encodeCall", () => {
  it("encodes a call from a signature and string arguments", () => {
    const data = encodeCall("increment(uint256)", ["7"]);
    const d = decodeFunctionData({ abi: parseAbi(["function increment(uint256)"]), data });
    expect(d.args).toEqual([7n]);
    expect(data.slice(0, 10)).toBe("0x7cf5dab0");
  });
});
