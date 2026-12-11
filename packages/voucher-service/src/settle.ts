/**
 * Settlement: moving the USDC payment on-chain by submitting the signed EIP-3009 authorization. The service
 * takes a settle function so you can swap how (or whether) payment is settled, which keeps the handler
 * testable and the deployment flexible.
 */
import { type Account, type Address, type Chain, type Hex, type Transport, type WalletClient, parseSignature } from "viem";
import type { PaymentPayload } from "./x402.js";

const EIP3009_ABI = [
  {
    type: "function",
    name: "transferWithAuthorization",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
  },
] as const;

/**
 * A settle that does nothing on-chain: the facilitator accepts the signed authorization and either settles it
 * out of band or is running a demo. Use `onchainSettle` for real USDC movement.
 */
export const trustSettle = async (): Promise<{ txHash?: Hex }> => ({});

/**
 * Submit the signed EIP-3009 authorization to the USDC token, moving the payment on-chain. Anyone may submit a
 * valid authorization; the submitter wallet pays the gas.
 */
export function onchainSettle(wallet: WalletClient<Transport, Chain, Account>, token: Address) {
  return async (payload: PaymentPayload): Promise<{ txHash?: Hex }> => {
    const a = payload.payload.authorization;
    const sig = parseSignature(payload.payload.signature);
    const v = sig.v ?? BigInt(27 + (sig.yParity ?? 0));
    const txHash = await wallet.writeContract({
      address: token,
      abi: EIP3009_ABI,
      functionName: "transferWithAuthorization",
      args: [a.from, a.to, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, Number(v), sig.r, sig.s],
      account: wallet.account,
      chain: wallet.chain,
    });
    return { txHash };
  };
}
