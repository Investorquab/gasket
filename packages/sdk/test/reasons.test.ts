import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { REASONS, reasonOf } from "../src/reasons.js";

describe("reason codes", () => {
  it("match the Solidity enum in contracts/src/GasketTypes.sol, in order", () => {
    const sol = readFileSync(new URL("../../../contracts/src/GasketTypes.sol", import.meta.url), "utf8");
    const body = sol.slice(sol.indexOf("enum Reason {"), sol.indexOf("}", sol.indexOf("enum Reason {")));
    const names = [...body.matchAll(/^\s*([A-Z_]+),?\s*\/\//gm)].map((m) => m[1]);
    expect(names).toEqual(REASONS.map((r) => r.code));
  });

  it("describes unknown codes instead of throwing", () => {
    expect(reasonOf(99).code).toBe("UNKNOWN");
    expect(reasonOf(10).code).toBe("BUCKET_EMPTY");
  });
});
