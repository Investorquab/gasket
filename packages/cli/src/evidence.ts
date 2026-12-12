/**
 * gasket evidence: turn a reviewed raw run (reports/run-*) into the committed proof pack (evidence/run-*).
 *
 * Writes snapshot-before.json, steps.json, snapshot-after.json and SUBMISSION_PROOF.md. Before writing it
 * scans the run and every file tracked by git for secrets, and refuses to write if it finds one.
 *
 * The scan looks for the exact key values loaded from .env (a generic 64-hex pattern would flag every
 * transaction hash) and for key assignments such as PRIVATE_KEY=0x... with a value.
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatEther } from "viem";
import { addressUrl } from "@gasket/sdk";
import type { Flags } from "./commands.js";
import { type Ctx, ROLE_KEYS } from "./context.js";

// ---- secret scan (pure, unit-tested) -----------------------------------------------------------------

const ASSIGNMENT = /\b[A-Z0-9_]*(PRIVATE_KEY|SECRET|MNEMONIC|SEED_PHRASE)[A-Z0-9_]*\s*[=:]\s*["']?(0x)?[0-9a-fA-F]{64}\b/;
const MNEMONIC_ASSIGNMENT = /\b(MNEMONIC|SEED_PHRASE)\s*[=:]\s*["']?([a-z]+\s+){11,23}[a-z]+/;

export interface SecretHit {
  file: string;
  line: number;
  kind: "known key" | "key assignment";
}

/** Find secrets in one text. `known` holds the raw key values (with or without 0x). */
export function scanText(file: string, text: string, known: string[]): SecretHit[] {
  const needles = known
    .map((k) => k.trim().toLowerCase().replace(/^0x/, ""))
    .filter((k) => k.length >= 32);
  const hits: SecretHit[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const lower = l.toLowerCase();
    if (needles.some((n) => lower.includes(n))) hits.push({ file, line: i + 1, kind: "known key" });
    else if ((ASSIGNMENT.test(l) || MNEMONIC_ASSIGNMENT.test(l)) && !PUBLIC_DEV_KEYS.some((k) => lower.includes(k))) {
      hits.push({ file, line: i + 1, kind: "key assignment" });
    }
  });
  return hits;
}

/** Anvil's public dev keys: they hold no real value, so tests may contain them; never counted as secrets. */
const PUBLIC_DEV_KEYS = [
  "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733c8be3db3c1d1aa65",
];

function knownKeys(): string[] {
  return Object.values(ROLE_KEYS)
    .map((name) => process.env[name])
    .filter((v): v is string => Boolean(v))
    .filter((v) => !PUBLIC_DEV_KEYS.includes(v.toLowerCase().replace(/^0x/, "")));
}

function trackedFiles(root: string): string[] {
  try {
    return execSync("git ls-files -z", { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

// ---- the proof document (pure, unit-tested) --------------------------------------------------------

interface Snap {
  takenAt: string;
  chainId: number;
  block: { number: string; timestamp: string };
  sponsor: { address: string; lockedInRegistry: string; currentEpoch: string };
  accounts: { role: string; address: string; balance: string; nonce: number; bucket?: number; remaining?: string }[];
  /** The official control payer (ChallengeSponsor since Step 2). `targetOfB` is the pre-Step-2 TargetedSponsor field. */
  official?: { sponsor: string; lockedBalance?: string; allowedTarget?: string; remainingB?: string; paused?: boolean; targetOfB?: string };
}

interface Step {
  id: string;
  boundary: string;
  title: string;
  account: string;
  expected: string;
  expectedReason?: string;
  outcome?: string;
  txHash?: string;
  txUrl?: string;
  error?: string;
  attribution?: {
    paidBy: string;
    fee: string;
    status: string;
    blockNumber?: string;
    senderGasDelta?: string;
    sponsorEvents: { name: string; args: Record<string, unknown> }[];
    payerCheck?: { lockedBefore: string; lockedAfter: string; drop: string; reconciled: boolean };
  };
  remainingBefore?: Record<string, string>;
  remainingAfter?: Record<string, string>;
  checks: { name: string; pass: boolean; detail: string }[];
  pass?: boolean;
  note?: string;
}

const ph = (wei?: string) => (wei === undefined ? "-" : `${formatEther(BigInt(wei))}`);
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const move = (s: Step, r: string) => {
  const b = s.remainingBefore?.[r];
  const a = s.remainingAfter?.[r];
  if (b === undefined) return "-";
  return b === a ? `${ph(b)} (unchanged)` : `${ph(b)} → ${ph(a)}`;
};

export function renderProof(before: Snap, steps: Step[], after: Snap): string {
  const lines: string[] = [];
  const allPass = steps.every((s) => s.pass);
  lines.push("# Submission proof", "");
  lines.push(`Run from ${before.takenAt} to ${after.takenAt}, chain ${before.chainId}, blocks ${before.block.number} to ${after.block.number}.`);
  lines.push(`Result: **${allPass ? "every step passed its checks" : "some steps failed: see below"}**.`, "");
  lines.push("Generated by `gasket verify --broadcast` and `gasket evidence`. Amounts are in PHRS, the native token (the Step 2 kit calls it PROS). Raw data: `snapshot-before.json`, `steps.json`, `snapshot-after.json`.", "");

  lines.push("## Accounts and quotas before the run", "");
  lines.push("| Role | Address | Balance | Nonce | Bucket | Remaining on our sponsor |", "| --- | --- | --- | --- | --- | --- |");
  for (const a of before.accounts) lines.push(`| ${a.role} | [${a.address}](${addressUrl(a.address)}) | ${ph(a.balance)} | ${a.nonce} | ${a.bucket || "none"} | ${ph(a.remaining)} |`);
  lines.push("");
  lines.push(`Our sponsor: [${before.sponsor.address}](${addressUrl(before.sponsor.address)}), locked in the SponsorRegistry ${ph(before.sponsor.lockedInRegistry)}.`);
  if (before.official) {
    const o = before.official;
    if (o.remainingB !== undefined || o.allowedTarget !== undefined) {
      lines.push(
        `Official control payer (ChallengeSponsor): [${o.sponsor}](${addressUrl(o.sponsor)}), locked ${ph(o.lockedBalance)}, ` +
          `allowed target ${o.allowedTarget ?? "unknown"}, B's remaining quota ${ph(o.remainingB)}.`,
      );
    } else {
      lines.push(`Official TargetedSponsor: ${o.sponsor}, locked ${ph(o.lockedBalance)}, B's target ${o.targetOfB ?? "unknown"}.`);
    }
  }
  lines.push("");

  lines.push("## Steps", "");
  lines.push("| Case | Account | Transaction | Expected | Outcome | Paid by | Fee | A remaining | B remaining | Checks |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const s of steps) {
    const tx = s.txHash && s.txUrl ? `[${short(s.txHash)}](${s.txUrl})` : s.error ? "rejected by node" : "-";
    const exp = `${s.expected}${s.expectedReason ? ` (${s.expectedReason})` : ""}`;
    const paid = s.attribution?.paidBy ?? (s.outcome === "rejected-by-node" ? "nobody" : "-");
    lines.push(`| ${s.id} ${s.title} | ${s.account} | ${tx} | ${exp} | ${s.outcome ?? "not sent"} | ${paid} | ${ph(s.attribution?.fee)} | ${move(s, "A")} | ${move(s, "B")} | ${s.pass ? "pass" : "**fail**"} |`);
  }
  lines.push("");

  // How each refusal is proven: a Refused event when willPay ran as a normal call, otherwise the receipt plus
  // the reproducible preflight decision (the node refuses before willPay's writes, so no event exists).
  const refusals = steps.filter((s) => s.expectedReason && s.txHash);
  if (refusals.length) {
    lines.push("## How the refusals are proven", "");
    lines.push(
      "A refused 0x53 is still included on Atlantic: the receipt has status 0, the sender pays its own gas, " +
        "there is no `Sponsored` event, and no bucket moves. The node refuses during validation, so our " +
        "`Refused` event (with the reason code) exists only when `willPay` runs as a normal transaction. " +
        "For the others the reason code is the preflight decision (`previewWillPay` on the same inputs), " +
        "reproducible with `gasket preflight`.",
      "",
    );
    lines.push("| Case | Reason | Where the reason comes from | Receipt shows |", "| --- | --- | --- | --- |");
    for (const s of refusals) {
      const ev = s.attribution?.sponsorEvents.find((e) => e.name === "Refused");
      const src = ev ? "`Refused` event in the receipt" : "preflight decision (`previewWillPay`)";
      const rc = s.attribution ? `${s.attribution.status}, paid by ${s.attribution.paidBy}` : "-";
      lines.push(`| ${s.id} | ${s.expectedReason} | ${src} | ${rc} |`);
    }
    lines.push("");
  }

  // The official B control: receipt, B's quota on the control payer before and after, payer reconciliation.
  const ctl = steps.find((s) => s.boundary === "control" && s.id === "CTL2" && s.txHash);
  if (ctl && before.official?.remainingB !== undefined) {
    const a = ctl.attribution;
    lines.push("## Official B control (ChallengeSponsor)", "");
    lines.push(`- Transaction: [${ctl.txHash}](${ctl.txUrl}), ${a ? `status ${a.status}, block ${a.blockNumber ?? "-"}, paid by ${a.paidBy}, fee ${ph(a.fee)}` : "no attribution"}.`);
    if (a?.senderGasDelta !== undefined) lines.push(`- B's own balance change from gas: ${ph(a.senderGasDelta)}.`);
    lines.push(
      `- B's \`remainingBudgetWei\` on ChallengeSponsor: ${ph(before.official.remainingB)} at block ${before.block.number} → ` +
        `${ph(after.official?.remainingB)} at block ${after.block.number}. B sent nothing else to ChallengeSponsor in between.`,
    );
    if (a?.payerCheck) {
      lines.push(
        `- ChallengeSponsor's locked balance: ${ph(a.payerCheck.lockedBefore)} → ${ph(a.payerCheck.lockedAfter)} ` +
          `(drop ${ph(a.payerCheck.drop)}, ${a.payerCheck.reconciled ? "exactly this transaction's fee" : "not reconciled to this fee"}).`,
      );
    }
    lines.push("");
  }

  const notes = steps.filter((s) => s.note || s.error || s.checks.some((c) => !c.pass) || s.attribution?.sponsorEvents.length || s.attribution?.payerCheck);
  if (notes.length) {
    lines.push("## Step details", "");
    for (const s of notes) {
      lines.push(`**${s.id}.** ${s.title}`, "");
      if (s.note) lines.push(`- ${s.note}`);
      if (s.error) lines.push(`- node said: \`${s.error.split("\n")[0]}\``);
      for (const e of s.attribution?.sponsorEvents ?? []) lines.push(`- event \`${e.name}\` ${JSON.stringify(e.args)}`);
      if (s.attribution?.senderGasDelta !== undefined) lines.push(`- sender balance change from gas: ${ph(s.attribution.senderGasDelta)}`);
      const pc = s.attribution?.payerCheck;
      if (pc) {
        lines.push(
          `- payer's locked balance: ${ph(pc.lockedBefore)} → ${ph(pc.lockedAfter)}, drop ${ph(pc.drop)} ` +
            `(${pc.reconciled ? "reconciled: equals the sponsor-paid fees in that block" : "NOT reconciled"})`,
        );
      }
      for (const c of s.checks) lines.push(`- ${c.pass ? "pass" : "FAIL"}: ${c.name} (${c.detail})`);
      lines.push("");
    }
  }

  lines.push("## Accounts and quotas after the run", "");
  lines.push("| Role | Balance | Nonce | Remaining on our sponsor |", "| --- | --- | --- | --- |");
  for (const a of after.accounts) lines.push(`| ${a.role} | ${ph(a.balance)} | ${a.nonce} | ${ph(a.remaining)} |`);
  lines.push("");
  return `${lines.join("\n")}\n`;
}

// ---- the command ------------------------------------------------------------------------------------

export function evidence(ctx: Ctx, runArg: string | undefined, flags: Flags) {
  const reports = resolve(ctx.root, "reports");
  const runs = existsSync(reports) ? readdirSync(reports).filter((d) => d.startsWith("run-")).sort() : [];
  const run = runArg ?? runs.at(-1);
  if (!run) throw new Error("no run in reports/: run `gasket verify --broadcast` first");
  const src = resolve(reports, run);
  const read = (f: string) => readFileSync(resolve(src, f), "utf8");
  const files = { before: read("snapshot-before.json"), steps: read("steps.json"), after: read("snapshot-after.json") };

  // Scan before parsing anything, so a secret is reported even if a file is malformed.
  const known = knownKeys();
  const hits = [
    ...scanText(`${run}/snapshot-before.json`, files.before, known),
    ...scanText(`${run}/steps.json`, files.steps, known),
    ...scanText(`${run}/snapshot-after.json`, files.after, known),
    ...trackedFiles(ctx.root).flatMap((f) => {
      try {
        return scanText(f, readFileSync(resolve(ctx.root, f), "utf8"), known);
      } catch {
        return [];
      }
    }),
  ];
  if (hits.length) {
    for (const h of hits) console.log(`  secret? ${h.kind} in ${h.file}:${h.line}`);
    throw new Error("possible secrets found (values not shown): nothing written. Remove them first.");
  }
  const proof = renderProof(JSON.parse(files.before) as Snap, JSON.parse(files.steps) as Step[], JSON.parse(files.after) as Snap);
  if (scanText("SUBMISSION_PROOF.md", proof, known).length) throw new Error("possible secret in the rendered proof: nothing written");
  console.log(`Secret scan: clean (${known.length} key value(s) from .env checked, plus key assignments).`);

  const dest = resolve(ctx.root, "evidence", run);
  if (existsSync(dest) && !flags.force) throw new Error(`${dest} exists: add --force to overwrite`);
  mkdirSync(dest, { recursive: true });
  writeFileSync(resolve(dest, "snapshot-before.json"), files.before);
  writeFileSync(resolve(dest, "steps.json"), files.steps);
  writeFileSync(resolve(dest, "snapshot-after.json"), files.after);
  writeFileSync(resolve(dest, "SUBMISSION_PROOF.md"), proof);
  console.log(`Wrote ${dest}. Read SUBMISSION_PROOF.md before committing it.`);
}
