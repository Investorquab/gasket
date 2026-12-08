# How AI was used to build Gasket

Gasket was built by one developer working with **Claude Code** (Anthropic), in the developer's own terminal, during the Build Gasless on Pharos challenge (December 2026). This file says plainly who did what, so judges and users can weigh the work.

## The split

**The developer decided:**

- to enter Track 1 and build Gasket, after comparing candidate ideas against the challenge rules and the other entries;
- the working rules: tests before every commit, one idea per commit, no secrets in the repo, no deploy, live transaction or push without an explicit yes;
- when to spend testnet funds: the developer funded the throwaway test wallets and approved each live step on Atlantic;
- what to ask the organisers, and asked them (the water level formula and the Account B control came back from them);
- every push and the submission.

**Claude Code did, under those rules:**

- **Research.** Read the challenge, the starter kit and the protocol spec; checked protocol behaviour on Atlantic with read-only calls before building (who calls `willPay`, whether anyone can fund a sponsor, how to predict approval for free). Later, it surveyed the other entries and sponsorship products on other chains, and checked their claims itself before acting on them.
- **The contract.** Wrote `GasketSponsor` (rules R1 to R9, reason codes, registry gas cap), `GasketAware` and the example target, with rule tests that assert each exact reason code, fuzzing, and four invariants.
- **SponsorSim.** Wrote the Foundry simulator of sponsored transactions and the reusable boundary suite.
- **SDK and CLI.** Wrote the `0x53` encoder (checked byte for byte against real Atlantic transactions), preflight, funding check, two-sided fee attribution, vouchers, config sync, the boundary runner and the secret-scanned proof pack, each with unit tests and end-to-end runs on a local chain.
- **Live testing.** Deployed and ran rehearsals on Atlantic with throwaway wallets the developer funded and approved. These runs found five protocol behaviours the documentation did not state (recorded with their checks in `docs/research/RESEARCH.md`).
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
- Never pushed, and never deployed or sent a live transaction without the developer's go-ahead.
- Did not write the organisers' answers or speak to them; the developer did.
