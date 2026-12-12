#!/usr/bin/env node
/**
 * gasket: deploy, fund, inspect and prove a Gasket sponsor on Pharos.
 * Every command that sends a transaction is a dry run unless --broadcast is given.
 */
import { Ctx } from "./context.js";
import {
  type Flags,
  attributeCmd,
  bumpEpochCmd,
  checkAccount,
  configure,
  deploy,
  fund,
  init,
  preflightCmd,
  sendCmd,
  setEpochCmd,
  status,
  voucherCmd,
} from "./commands.js";
import { verify } from "./verify.js";
import { evidence } from "./evidence.js";

const HELP = `gasket: leak-proof gas sponsorship for Pharos

Usage: gasket <command> [args] [--flags]

  init                                  write gasket.config.json and .env.example
  deploy [--broadcast]                  deploy GasketSponsor (+ GaslessCounter) from the config
  configure [--broadcast]               make the deployed sponsor match gasket.config.json: caps, call rules,
                                        buckets and members, ack targets, voucher signer, access mode.
                                        Shows the plan first; entries removed from the config are revoked
  fund <PHRS> [--broadcast]             lock PHRS for the sponsor in the SponsorRegistry
  bump-epoch [--broadcast]              advance the epoch by one (rolls budgets, windows, cooldowns). Owner only
  set-epoch <n> [--broadcast]           set the epoch marker directly (owner only)
  status [--json]                       sponsor state: caps, buckets, locked balance, current epoch
  check-account <addr|$A|$B|$C>         an account's bucket, remaining budget and strikes
  preflight [args] [--from $A] [--to counter] [--sig "increment(uint256)"] [--voucher] [--payer <addr>]
                                        free checks before signing: target, gas, approval, budget
  send [args] [same flags] [--broadcast] [--force]
                                        preflight, sign a 0x53 locally, broadcast, attribute the fee
  voucher issue [args] [--for $A] [--to counter] [--sig ...]
                                        sign a voucher bound to one call (needs VOUCHER_SIGNER_PRIVATE_KEY)
  attribute <txHash> [--json]           who paid: type, receipt, sender balances, sponsor events
  verify [--broadcast] [--control] [--direct|--sponsored]
                                        the boundary runner: A (identity, call isolation), B (fee attribution,
                                        quota), then B's clean control. Dry run predicts every step for free;
                                        --broadcast sends them on your own sponsor and writes reports/run-*/;
                                        --control also sends the official control (ChallengeSponsor ->
                                        ReferenceApp.run(1)), last.
                                        Below the water level it uses direct willPay calls (refusals still
                                        leave their reason on-chain); --direct / --sponsored force a mode
  evidence [run-<id>] [--force]         secret-scan a reviewed run and write evidence/run-*/ with
                                        SUBMISSION_PROOF.md (default: the latest run in reports/)

Keys are read from .env only (DEPLOYER_PRIVATE_KEY, PRIVATE_KEY_A/B/C, VOUCHER_SIGNER_PRIVATE_KEY).
Account B is for clean control transactions: --force is refused for B.
`;

export function parseArgs(argv: string[]): { cmd: string; positional: string[]; flags: Flags } {
  const [cmd = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--") && !["broadcast", "force", "json", "voucher", "control", "direct", "sponsored"].includes(key)) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { cmd, positional, flags };
}

async function main() {
  const { cmd, positional, flags } = parseArgs(process.argv.slice(2));
  if (cmd === "help" || flags.help) return console.log(HELP);
  const ctx = new Ctx();
  switch (cmd) {
    case "init":
      return init(ctx);
    case "deploy":
      return deploy(ctx, flags);
    case "configure":
      return configure(ctx, flags);
    case "fund":
      return fund(ctx, positional[0], flags);
    case "bump-epoch":
      return bumpEpochCmd(ctx, flags);
    case "set-epoch":
      return setEpochCmd(ctx, positional[0], flags);
    case "status":
      return status(ctx, flags);
    case "check-account":
      return checkAccount(ctx, positional[0]);
    case "preflight":
      return preflightCmd(ctx, flags, positional);
    case "send":
      return sendCmd(ctx, flags, positional);
    case "voucher":
      return voucherCmd(ctx, flags, positional[0] === "issue" ? positional.slice(1) : positional);
    case "attribute":
      return attributeCmd(ctx, positional[0], flags);
    case "verify":
      return verify(ctx, flags);
    case "evidence":
      return evidence(ctx, positional[0], flags);
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

if (process.argv[1] && /main\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
