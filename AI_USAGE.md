# How AI was used to build Gasket

Gasket was built by one developer working with **Claude Code** (Anthropic), in the developer's own terminal, during the Build Gasless on Pharos challenge (December 2026). The developer directed the work, made every decision that mattered, reviewed what was written, and owns the result; Claude Code was the assistant that wrote and tested it under the developer's rules. This file says plainly who did what, so judges and users can weigh the work.

## The split

**The developer decided:**

- to enter Track 1 and build Gasket, after comparing candidate ideas against the challenge rules and the other entries;
- the working rules: tests before every commit, one idea per commit, no secrets in the repo, no deploy, live transaction or push without an explicit yes;
- when to spend testnet funds: the developer funded the throwaway test wallets and approved each live step on Atlantic;
- what to ask the organisers, and asked them: the water level formula, the Account B control, the challenge:03 race-pool question, the Account B allowlist and Track 1 funding all came back from, or were sent to, the developer's own emails;
- to prove the optional challenge:03 race offline in SponsorSim once the organiser confirmed there is no shared race-pool sponsor, rather than deploy one;
- to use the team's own wallets and request the Account B allowlist by email, and whether to pursue Track 1 vault funding;
- to build and publish a landing page, and every push and the submission.

**Claude Code did, under those rules:**

- **Research.** Read the challenge, the starter kit and the protocol spec; checked protocol behaviour on Atlantic with read-only calls before building (who calls `willPay`, whether anyone can fund a sponsor, how to predict approval for free). Later, it surveyed the other entries and sponsorship products on other chains, and checked their claims itself before acting on them.
- **The contract.** Wrote `GasketSponsor` (rules R1 to R9, reason codes, registry gas cap), `GasketAware` and the example target, with rule tests that assert each exact reason code, fuzzing, and four invariants.
- **SponsorSim.** Wrote the Foundry simulator of sponsored transactions and the reusable boundary suite.
- **SDK and CLI.** Wrote the `0x53` encoder (checked byte for byte against real Atlantic transactions), preflight, funding check, two-sided fee attribution, vouchers, config sync, the boundary runner and the secret-scanned proof pack, each with unit tests and end-to-end runs on a local chain.
- **Live testing.** Deployed and ran rehearsals on Atlantic with throwaway wallets the developer funded and approved. These runs found five protocol behaviours the documentation did not state (recorded with their checks in `docs/research/RESEARCH.md`).
- **The audit.** Attacked the contracts and tooling (one fresh-eyes subagent included), wrote exploit tests in the project's own test tree, fixed the two cleanly fixable findings and documented the rest with their reasoning in `audit.md`, then re-attacked the fixes. Seven findings, none critical or high.
- **The landing page.** Built the static site in `site/` and, on the developer's go-ahead, deployed it to GitHub Pages and set it as the repo's website.
- **Its own mistakes, found and fixed.** Kept here because they matter for trust:
  - The first contract followed the starter kit's names for the `willPay` context fields; the protocol spec orders them differently, with the same selector. A competitor survey flagged it; Claude Code confirmed it by probing the live FaucetSponsor, fixed it, and pinned it with tests against a separate copy of the spec layout. No real sponsored transaction had reached the old contract.
  - The boundary runner twice counted an RPC error as a sponsor refusal (a gas price error, then a rate limit). Each time the developer-visible output was checked, the false pass was found, the classifier was fixed and tested, and the run was repeated.
  - Defaults that did not fit Atlantic (a 2 gwei fee cap, a 200,000 gas cap, small budgets) were found by dry runs on the live chain and corrected before they cost anything.

## How the AI's work was checked

- Nothing counted as done without evidence: a passing test, a transaction, or a recorded read of the live chain. Failed runs are kept in the notes, not only passing ones.
- `pnpm check` (contract build and tests, SDK and CLI tests, typecheck) passed before every commit.
- Claims about Pharos in the docs point to a recorded check or a source; guesses are labelled as guesses.
- The developer reviewed each milestone, approved every live step, and set the direction.

## What AI did not do

- Held no keys of value. At the developer's request it generated throwaway testnet keys straight into the git-ignored `.env`; they were never printed, logged or committed.
- Pushed, and deployed the static landing page, only on the developer's explicit go-ahead; never deployed a contract or sent a live transaction without it.
- Did not write the organisers' answers or speak to them, and did not send the emails; the developer did.
