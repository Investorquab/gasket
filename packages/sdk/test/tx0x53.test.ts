import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { type Address, type Hex, hexToBigInt } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  decode0x53,
  recoverSender,
  rlpInt,
  serialize0x53,
  sign0x53,
  type Sponsored0x53Fields,
} from "../src/tx0x53.js";

type RpcTx = Record<string, string> & { accessList: { address: Address; storageKeys: Hex[] }[] };
const fixture = JSON.parse(readFileSync(new URL("./fixtures/atlantic-0x53.json", import.meta.url), "utf8")) as {
  txs: { hash: Hex; tx: RpcTx }[];
};

function fieldsOf(tx: RpcTx): Sponsored0x53Fields {
  return {
    chainId: hexToBigInt(tx.chainId as Hex),
    nonce: hexToBigInt(tx.nonce as Hex),
    maxPriorityFeePerGas: hexToBigInt(tx.maxPriorityFeePerGas as Hex),
    maxFeePerGas: hexToBigInt(tx.maxFeePerGas as Hex),
    gasLimit: hexToBigInt(tx.gas as Hex),
    to: tx.to as Address,
    value: hexToBigInt(tx.value as Hex),
    data: tx.input as Hex,
    accessList: tx.accessList,
    payer: tx.payer as Address,
    payerData: tx.payerData as Hex,
  };
}

describe("0x53 envelope against real Atlantic transactions", () => {
  for (const { hash, tx } of fixture.txs) {
    it(`rebuilds ${hash.slice(0, 10)}… byte-for-byte and recovers its sender`, async () => {
      expect(tx.type).toBe("0x53");
      const f = fieldsOf(tx);
      const sig = { yParity: Number(hexToBigInt(tx.v as Hex)) as 0 | 1, r: tx.r as Hex, s: tx.s as Hex };
      const raw = serialize0x53(f, sig);
      const decoded = await decode0x53(raw);
      expect(decoded.hash).toBe(hash); //                         same bytes as on-chain
      expect(decoded.from.toLowerCase()).toBe(tx.from); //        same signer
      expect((await recoverSender(f, sig)).toLowerCase()).toBe(tx.from);
      expect(decoded.payer.toLowerCase()).toBe(tx.payer);
    });
  }
});

describe("sign, then decode", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const base: Sponsored0x53Fields = {
    chainId: 688689n,
    nonce: 7n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 1_000_000_000n,
    gasLimit: 120_000n,
    to: "0xd06db5794b87cb44e68ac9a17bcfba096badf32d",
    data: "0xa0712d680000000000000000000000000000000000000000000000000000000000000001",
    payer: "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356",
    payerData: "0x1234",
  };

  it("round-trips every field and the sender", async () => {
    const signed = await sign0x53(account, base);
    const back = await decode0x53(signed.raw);
    expect(back.from).toBe(account.address);
    expect(back.hash).toBe(signed.hash);
    expect(back.nonce).toBe(7n);
    expect(back.gasLimit).toBe(120_000n);
    expect(back.payerData).toBe("0x1234");
    expect(back.value).toBe(0n);
  });

  it("keeps signatures valid across many keys (minimal r/s encoding)", async () => {
    for (let i = 0; i < 64; i++) {
      const acct = privateKeyToAccount(generatePrivateKey());
      const signed = await sign0x53(acct, { ...base, nonce: BigInt(i) });
      const back = await decode0x53(signed.raw);
      expect(back.from).toBe(acct.address);
    }
  });

  it("refuses a missing or zero payer", async () => {
    await expect(sign0x53(account, { ...base, payer: "0x0000000000000000000000000000000000000000" })).rejects.toThrow(
      /payer/,
    );
  });

  it("refuses something that is not a 0x53 envelope", async () => {
    await expect(decode0x53("0x02c0")).rejects.toThrow(/not a 0x53/);
  });
});

describe("rlpInt", () => {
  it("encodes 0 as the empty string and strips leading zeros", () => {
    expect(rlpInt(0n)).toBe("0x");
    expect(rlpInt(1n)).toBe("0x01");
    expect(rlpInt(256n)).toBe("0x0100");
  });
});
