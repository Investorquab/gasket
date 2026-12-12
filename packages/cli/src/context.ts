/**
 * Shared CLI context: the config file, keys from the environment, and viem clients.
 *
 * Keys come only from environment variables (a local, git-ignored .env file is loaded). They are never
 * printed and never accepted on the command line. Accounts in the config are referenced by role
 * ("$A", "$B", "$C", "$DEPLOYER", "$SIGNER"), resolved to addresses from the matching keys.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import {
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  isAddress,
} from "viem";
import { type LocalAccount, privateKeyToAccount } from "viem/accounts";
import { ATLANTIC } from "@gasket/sdk";

export const ROLE_KEYS = {
  DEPLOYER: "DEPLOYER_PRIVATE_KEY",
  A: "PRIVATE_KEY_A",
  B: "PRIVATE_KEY_B",
  C: "PRIVATE_KEY_C",
  SIGNER: "VOUCHER_SIGNER_PRIVATE_KEY",
} as const;
export type Role = keyof typeof ROLE_KEYS;

export interface CallRuleConfig {
  /** An address, or "counter" for the GaslessCounter deployed alongside. */
  target: string;
  /** Function signature, e.g. "increment(uint256)". */
  signature: string;
  /** false switches the rule off (default true). Removing the entry also switches it off on the next configure. */
  allowed?: boolean;
  allowValue?: boolean;
  maxGasLimit?: number;
}

export interface BucketConfig {
  id: number;
  /** Budget per period, in PHRS (decimal string). */
  budgetPhrs: string;
  /** Addresses or roles ("$A"). */
  accounts: string[];
}

export interface GasketConfig {
  rpc: string;
  chainId: number;
  registry: Address;
  sponsor?: Address;
  counter?: Address;
  deployCounter: boolean;
  policy: {
    periodSeconds: number;
    maxGasLimit: number;
    maxFeePerGasGwei: string;
    maxCallsPerWindow: number;
    windowSeconds: number;
    cooldownSeconds: number;
    maxStrikes: number;
    strikeCooldown: number;
    globalCapPerPeriodPhrs: string;
    minLockedBalancePhrs: string;
  };
  callRules: CallRuleConfig[];
  buckets: BucketConfig[];
  defaultBucket: number;
  accessMode: "OPEN" | "VOUCHER" | "MERKLE";
  merkleRoot?: Hex;
  ackTargets: string[];
  /**
   * The required Account B control. Since Step 2 (2026-12-10) this is ReferenceApp.run(1) paid by
   * ChallengeSponsor (ATLANTIC.referenceApp / .challengeSponsor); `gasket verify` checks the selector
   * exists in the target's bytecode before B may send. Override only if the organiser changes the target.
   */
  control: { signature: string; args: string[] };
}

export const DEFAULT_CONFIG: GasketConfig = {
  rpc: ATLANTIC.rpc,
  chainId: ATLANTIC.chainId,
  registry: ATLANTIC.sponsorRegistry,
  deployCounter: true,
  policy: {
    periodSeconds: 86_400,
    // On Atlantic, increment(1) with the payer estimates at about 178k gas (2026-12-08), 214k with the +20%
    // buffer, so a 200k cap refused every honest call. 300k leaves room; R2 still blocks inflated limits.
    maxGasLimit: 300_000,
    // Sponsored txs on Atlantic pay the base fee (1 gwei). The cap is also the sponsor's registry gas price cap,
    // and the node's "water level" (minimum locked balance) scales with it (about 11 to 50 PHRS per gwei, measured
    // 2026-12-08; the organiser's figure is 40 PROS at 2 gwei, see RESEARCH.md). 2 gwei is the organiser's
    // recommended cap: twice the base fee leaves headroom without raising the water level much.
    maxFeePerGasGwei: "2",
    maxCallsPerWindow: 0,
    windowSeconds: 0,
    cooldownSeconds: 0,
    maxStrikes: 3,
    strikeCooldown: 3_600,
    globalCapPerPeriodPhrs: "0",
    minLockedBalancePhrs: "0",
  },
  callRules: [{ target: "counter", signature: "increment(uint256)" }],
  buckets: [
    // Enough for the verify run: about six approvals of up to 0.002 PHRS reserved each at 10 gwei.
    { id: 1, budgetPhrs: "0.02", accounts: ["$A"] },
    { id: 2, budgetPhrs: "0.02", accounts: ["$B"] },
  ],
  defaultBucket: 0,
  accessMode: "OPEN",
  ackTargets: ["counter"],
  control: { signature: "run(uint256)", args: ["1"] },
};

export const CONFIG_FILE = "gasket.config.json";

/**
 * The public Atlantic RPC allows about 500 requests per 5 minutes and limits bursts (HTTP 429, "request too fast
 * per second"); a deploy's setup calls hit it on 2026-12-08. Retry with exponential backoff (1s, 2s, 4s, ...).
 * Resending a signed transaction is safe: the node sees the same hash.
 */
const RETRY = { retryCount: 6, retryDelay: 1_000 } as const;

export class Ctx {
  readonly root: string;
  readonly configPath: string;
  cfg: GasketConfig;
  readonly chain: Chain;
  readonly pub: PublicClient;

  constructor(cwd = process.env.INIT_CWD || process.cwd()) {
    this.root = cwd;
    loadDotenv({ path: resolve(cwd, ".env"), quiet: true } as never);
    this.configPath = resolve(cwd, CONFIG_FILE);
    this.cfg = existsSync(this.configPath)
      ? { ...DEFAULT_CONFIG, ...(JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<GasketConfig>) }
      : DEFAULT_CONFIG;
    const rpc = process.env.PHAROS_RPC_URL || this.cfg.rpc;
    this.chain = defineChain({
      id: this.cfg.chainId,
      name: `chain-${this.cfg.chainId}`,
      nativeCurrency: { name: "PHRS", symbol: "PHRS", decimals: 18 },
      rpcUrls: { default: { http: [rpc] } },
    });
    this.pub = createPublicClient({ chain: this.chain, transport: http(rpc, RETRY) }) as PublicClient;
  }

  saveConfig() {
    writeFileSync(this.configPath, `${JSON.stringify(this.cfg, null, 2)}\n`);
  }

  /** The account for a role, from its environment key. Throws a clear message if the key is missing. */
  account(role: Role): LocalAccount {
    const name = ROLE_KEYS[role];
    const key = process.env[name];
    if (!key) throw new Error(`${name} is not set. Add it to .env (never on the command line).`);
    return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
  }

  hasRole(role: Role): boolean {
    return Boolean(process.env[ROLE_KEYS[role]]);
  }

  wallet(role: Role): WalletClient {
    return createWalletClient({ chain: this.chain, transport: http(this.pub.transport.url as string, RETRY), account: this.account(role) });
  }

  /** Resolve "$A", "counter", "sponsor" or a literal address. */
  resolve(ref: string): Address {
    if (ref.startsWith("$")) return this.account(ref.slice(1).toUpperCase() as Role).address;
    if (ref === "counter") {
      if (!this.cfg.counter) throw new Error("no counter address in gasket.config.json (deploy first)");
      return this.cfg.counter;
    }
    if (ref === "sponsor") return this.sponsor();
    if (!isAddress(ref)) throw new Error(`not an address or role: ${ref}`);
    return getAddress(ref);
  }

  sponsor(): Address {
    if (!this.cfg.sponsor) throw new Error("no sponsor address in gasket.config.json (run `gasket deploy --broadcast` first)");
    return this.cfg.sponsor;
  }
}
