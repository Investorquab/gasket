/**
 * Integration test against a local anvil chain and the real compiled contracts.
 * Skipped when anvil or the forge build output is missing (run `forge build` in contracts/ first).
 *
 * Checks that the SDK and the contract agree: the voucher digest, voucher payerData, and preflight's
 * reason codes (anvil cannot run 0x53 transactions, so only the read paths are exercised here).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEther,
} from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { gasketAbi } from "../src/abi.js";
import { preflight } from "../src/preflight.js";
import { signVoucher, voucherDigest, voucherFor } from "../src/voucher.js";

const OUT = new URL("../../../contracts/out/", import.meta.url);
const artifact = (file: string, name: string) =>
  JSON.parse(readFileSync(new URL(`${file}/${name}.json`, OUT), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };

function hasAnvil(): boolean {
  try {
    execSync("anvil --version", { stdio: "ignore" });
    return existsSync(new URL("GasketSponsor.sol/GasketSponsor.json", OUT));
  } catch {
    return false;
  }
}

const PORT = 8545 + Math.floor(Math.random() * 1000);
const RPC = `http://127.0.0.1:${PORT}`;
// anvil's first default account (public test key, never used on a real network)
const DEPLOYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");

describe.skipIf(!hasAnvil())("SDK against GasketSponsor on anvil", () => {
  let anvil: ChildProcess;
  const pub = createPublicClient({ chain: foundry, transport: http(RPC) });
  const wallet = createWalletClient({ chain: foundry, transport: http(RPC), account: DEPLOYER });
  const signer = privateKeyToAccount(generatePrivateKey());
  const alice = privateKeyToAccount(generatePrivateKey());
  const carol = privateKeyToAccount(generatePrivateKey());
  let sponsor: Address;
  let counter: Address;

  async function deploy(file: string, name: string, args: unknown[] = []): Promise<Address> {
    const a = artifact(file, name);
    const hash = await wallet.deployContract({ abi: a.abi as never, bytecode: a.bytecode.object, args: args as never });
    const r = await pub.waitForTransactionReceipt({ hash });
    return r.contractAddress!;
  }

  async function write(address: Address, abi: string[], fn: string, args: unknown[], value?: bigint) {
    const hash = await wallet.writeContract({ address, abi: parseAbi(abi), functionName: fn as never, args: args as never, value } as never);
    await pub.waitForTransactionReceipt({ hash });
  }

  beforeAll(async () => {
    anvil = spawn("anvil", ["--port", String(PORT), "--silent"], { stdio: "ignore" });
    for (let i = 0; i < 50; i++) {
      try {
        await pub.getBlockNumber();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // The registry's settler is irrelevant here (no settlement on anvil).
    const registry = await deploy("MockSponsorRegistry.sol", "MockSponsorRegistry", [DEPLOYER.address]);
    const cfg = {
      periodSeconds: 86400n, maxGasLimit: 200000n, maxFeePerGas: parseEther("0.00001"), maxCallsPerWindow: 0,
      windowSeconds: 0n, cooldownSeconds: 0n, maxStrikes: 0, strikeCooldown: 0n, globalCapPerPeriod: 0n, minLockedBalance: 0n,
    };
    sponsor = await deploy("GasketSponsor.sol", "GasketSponsor", [registry, DEPLOYER.address, cfg]);
    counter = await deploy("GaslessCounter.sol", "GaslessCounter", [sponsor]);
    const owner = [
      "function setCallRule(address,bytes4,bool,bool,uint64)",
      "function setBucket(uint32,uint128)",
      "function assignBucket(address[],uint32)",
      "function setVoucherSigner(address)",
      "function setAccessMode(uint8,bytes32)",
      "function fund() payable",
    ];
    await write(sponsor, owner, "setCallRule", [counter, "0x7cf5dab0", true, false, 0n]); // increment(uint256)
    await write(sponsor, owner, "setBucket", [1, parseEther("1")]);
    await write(sponsor, owner, "assignBucket", [[alice.address], 1]);
    await write(sponsor, owner, "setVoucherSigner", [signer.address]);
    await write(sponsor, owner, "fund", [], parseEther("10"));
    // On Atlantic a sender must exist on-chain before it can be sponsored (errcode 80004 otherwise), so the test
    // users get a small balance, as a real user gets a faucet drip.
    for (const who of [alice, carol]) {
      const hash = await wallet.sendTransaction({ to: who.address, value: parseEther("0.001") });
      await pub.waitForTransactionReceipt({ hash });
    }
  }, 60_000);

  afterAll(() => {
    anvil?.kill();
  });

  const incrementData = (n: bigint): Hex =>
    encodeFunctionData({ abi: parseAbi(["function increment(uint256)"]), functionName: "increment", args: [n] });

  it("computes the same voucher digest as the contract", async () => {
    const v = voucherFor({ sender: alice.address, to: counter, data: incrementData(1n), maxGasLimit: 150000n, maxFeePerGas: 10n ** 10n, expiryEpoch: 1_000_000n, nonce: 1n });
    const onChain = await pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "voucherDigest", args: [v] });
    expect(voucherDigest(foundry.id, sponsor, v)).toBe(onChain);
  });

  it("preflight approves alice in open mode and reports the reservation", async () => {
    const pf = await preflight(pub, { sender: alice.address, to: counter, data: incrementData(1n), payer: sponsor, gasLimit: 100000n, maxFeePerGas: 10n ** 9n });
    expect(pf.isGasket).toBe(true);
    expect(pf.reason?.code).toBe("OK");
    expect(pf.reservation).toBe(100000n * 10n ** 9n);

    expect(pf.ok).toBe(true);
  });

  it("preflight checks the payer's registry gas price cap, which the sponsor set at deploy", async () => {
    const cap = parseEther("0.00001"); // the sponsor's maxFeePerGas, pushed to the registry by its constructor
    const ok = await preflight(pub, { sender: alice.address, to: counter, data: incrementData(1n), payer: sponsor, gasLimit: 100000n, maxFeePerGas: cap });
    expect(ok.payerMaxGasPrice).toBe(cap);
    expect(ok.steps.find((s) => s.name === "fee")?.status).toBe("pass");
    const over = await preflight(pub, { sender: alice.address, to: counter, data: incrementData(1n), payer: sponsor, gasLimit: 100000n, maxFeePerGas: cap + 1n });
    expect(over.ok).toBe(false);
    expect(over.steps.find((s) => s.name === "fee")?.detail).toContain("TX_SPONSOR_GASPRICE_TOO_HIGH");
  });

  it("preflight names the refusal: no bucket for carol, target revert for increment(0)", async () => {
    const c = await preflight(pub, { sender: carol.address, to: counter, data: incrementData(1n), payer: sponsor, gasLimit: 100000n, maxFeePerGas: 10n ** 9n });
    expect(c.ok).toBe(false);
    expect(c.reason?.code).toBe("NO_BUCKET");
    const z = await preflight(pub, { sender: alice.address, to: counter, data: incrementData(0n), payer: sponsor, gasLimit: 100000n, maxFeePerGas: 10n ** 9n });
    expect(z.ok).toBe(false);
    expect(z.steps.find((s) => s.name === "target")?.status).toBe("fail");
  });

  it("an SDK-signed voucher is accepted in voucher mode, and bound to its sender", async () => {
    await write(sponsor, ["function setAccessMode(uint8,bytes32)"], "setAccessMode", [1, "0x0000000000000000000000000000000000000000000000000000000000000000"]);
    const data = incrementData(1n);
    const v = voucherFor({ sender: alice.address, to: counter, data, maxGasLimit: 100000n, maxFeePerGas: 10n ** 9n, expiryEpoch: 1_000_000n, nonce: 7n });
    const { payerData } = await signVoucher(signer, foundry.id, sponsor, v);
    const ok = await preflight(pub, { sender: alice.address, to: counter, data, payer: sponsor, payerData, gasLimit: 100000n, maxFeePerGas: 10n ** 9n });
    expect(ok.reason?.code).toBe("OK");
    const missing = await preflight(pub, { sender: alice.address, to: counter, data, payer: sponsor, gasLimit: 100000n, maxFeePerGas: 10n ** 9n });
    expect(missing.reason?.code).toBe("VOUCHER_MISSING");
    const stolen = await preflight(pub, { sender: carol.address, to: counter, data, payer: sponsor, payerData, gasLimit: 100000n, maxFeePerGas: 10n ** 9n });
    expect(stolen.reason?.code).toBe("VOUCHER_INVALID");
  });
});
