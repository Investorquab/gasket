Build Gasless on Pharos: Developer Challenge
Build gasless experiences. Protect sponsor quotas. Create something other developers can use.
Pharos invites developers to build reusable sponsorship modules, tools and applications on Pharos Atlantic Testnet, with 1,500 PROS for the best five submissions.
Explore how native sponsored transactions work, solve a practical engineering problem and demonstrate your solution with reproducible tests and confirmed on-chain evidence.
Whether you’re experimenting with sponsorship for the first time or already building on Pharos, you can join solo or as a team.
### 1. Campaign Overview and Timeline
    | Detail | Information |
    | Network | Pharos Atlantic Testnet |
    | Campaign technical baseline | v18.0 |
    | Chain ID | 688689 |
    | Testnet gas token | PHRS |
    | Campaign dates | 07/12/26 to 17/12/26 |
    | Reward pool | 1,500 PROS across the top five submissions |
    | Registration and submission | Registration Form: https://forms.gle/7hU3vY5B9r3NMEKi7
Submission Form:
https://forms.gle/MZh3wVj4VYKg8qb36 |
Campaign Timeline Breakdown
The challenge will follow a planned 10-day schedule, covering onboarding, building, verification and review.
    | Stage | Window | What participants can expect |
    | Launch and warmup | Days 1–2 | Access the Quickstart, sponsor contracts and challenge rules. Complete the warmup and receive your pre-activated A/B/C accounts after registration. |
    | Build and test | Days 3–7 | Develop your chosen solution, run boundary checks and receive technical support. A rolling FAQ will address setup issues, sponsorship behavior and fee attribution. |
    | Submission cutoff and independent review | Days 8–9 | Submissions close at the published deadline. Reviewers reproduce entries using fresh accounts and verify the required boundary evidence and Account B control transaction. |
    | Results, feedback and contributions | Day 10 | Receive review outcomes and technical feedback. Accepted builders receive recognition, and approved contributions are merged into the Pharos examples repository with their authors’ permission. |
### 2. Activate Once, Run Gasless After
Pharos native sponsorship allows a contract to cover transaction fees according to programmable rules while preserving the original sender’s identity through msg.sender.
For this challenge, your address must be activated once on-chain before sending sponsored transactions. After activation, eligible transactions can have their gas fees covered by a sponsor contract.
You’ll work with native sponsored transactions of type 0x53 and the 8-field PaymentContext interface 
Understand the fee rules before testing:
- An approved sponsored transaction can have its gas covered by the sponsor.
- An application-level revert still consumes sponsor quota and charges gas to the payer.
- A rejected transaction that is included on-chain may charge gas to the sender.
Your tests should demonstrate these distinctions clearly.
### 3. How to Participate
Step 1 - Complete the Warmup
1. Check whether your Atlantic Testnet address is activated.
1. Send one valid sponsored transaction through the permissionless FaucetSponsor.
1. Send one intentionally rejected request and compare the outcome, receipts and sender balances.
Already activated? Skip the activation step and proceed to the transaction tests.
Step 2 - Register and Build
Register through the campaign form to receive your dedicated challenge accounts:
    | Account | Purpose |
    | Account A | An authorized account with a fixed sponsorship quota |
    | Account B | An authorized account with its own fixed quota, used to demonstrate that legitimate activity remains unaffected |
    | Account C | An account with zero sponsorship quota, used for unauthorized-request tests |
Assigned accounts will be pre-activated and supplied with a small diagnostic gas balance.
Base-round participants share the TargetedSponsor, a reference application and a sponsor funding pool. Allocated quotas are fixed for the round, with no dynamic top-ups or resets. Plan your tests accordingly.
The reference application accepts positive integers successfully; passing 0 triggers an application-level revert.
### 4. Choose Your Build Track
Choose one of the following three tracks and build a reusable solution that other developers can use on Pharos.
Track 1 - Custom willPay Policy Contract
Build a Solidity sponsor contract that protects sponsorship budgets against unauthorized use and quota draining.
Your contract must implement the 8-field willPay(PaymentContext) interface. Potential features include:
- Allowlists for permitted target contracts and function selectors.
- Per-call gas caps to prevent inflated gas limits from locking up sponsor budgets.
- Rate limits or cooldowns.
- Verification of off-chain authorization vouchers through payerData.
Deliverable: A reusable sponsorship policy contract with documentation and tests demonstrating how it controls access and protects quotas.
Track 2 - Preflight Guard, Diagnostics, or Pool Monitor (SDK / CLI)
Build a tool that helps developers identify problematic transactions, understand sponsorship failures or monitor sponsor-pool usage.
Your solution could take the form of:
- A client or relayer guard that detects revert-prone or incorrectly gas-sized 0x53 transactions before broadcast.
- A CLI or SDK wrapper that makes sponsorship checks and rejection errors easier to understand.
- A receipt parser that identifies which account paid each transaction fee.
- A Sponsor Registry monitor that tracks pool levels and flags potential depletion.
Deliverable: A reusable developer tool with clear setup instructions and examples demonstrating its checks, diagnostics or monitoring capabilities.
Preflight checks can help reduce avoidable failures. They do not change the protocol rule that an included application revert still consumes sponsor quota and gas.
Track 3 - Minimal Gasless App or Agent Loop
Build a working minimal dApp or automated agent workflow around “Activate once, run gasless after.”
Your application or workflow should include:
- Address activation-status checks.
- A clear path through one-time activation.
- Signing and submitting native 0x53 sponsored transactions.
- Handling quota exhaustion during a session.
- Clear fallback or error states when sponsorship is rejected.
Deliverable: A working application or agent workflow that demonstrates the complete sponsorship experience, with documentation another developer can follow.
Required for every track: Include a boundary-verification script, confirmed on-chain receipts for at least two boundary cases, and a successful Account B control transaction. Your submission must be independently reproducible.
### 5. Required Boundary Verification
Every submission must demonstrate at least two boundary cases from the tests below, using the assigned A/B/C accounts or a self-deployed sponsor with equivalent test roles.
Include a clean, successful sponsored transaction from Account B as a control, showing that its legitimate quota remains usable.
A. Identity and Call Isolation
Test attempts to bypass sponsorship restrictions, such as:
- Account C claiming Account A’s identity through payerData.
- Account A changing the permitted target contract or function selector.
- Requests with an unauthorized nonzero value or a gas limit outside the permitted cap.
Demonstrate that invalid requests are blocked without consuming Account A’s or Account B’s legitimate quotas.
B. Fee Attribution and Quota Accounting
Demonstrate how fees and quotas behave across different transaction outcomes. For example:
- Confirm that an application revert still consumes quota and charges the payer.
- Interleave sponsored calls, self-paid direct calls to willPay, and rejected requests.
- Reconcile which account paid each fee and show that Account B’s reserved quota remains intact.
Support your findings with sender balances, transaction receipts and settlement records. Changes in the shared vault balance alone are not sufficient attribution evidence.
C. Optional Bonus - Concurrent Requests
Use the dedicated micro-pool where two authorized accounts share one remaining sponsorship slot.
Submit two concurrent sponsored requests, reconstruct their in-block execution order from confirmed receipts and verify that at most one request is approved.
This test uses a separate pool and does not consume base-round quotas. It evaluates correct behavior under concurrency, not submission speed.
### 7. What to Submit
Submit a clearly organized Git repository, repository directory or pull request containing:
1. Reusable source code for your module, tool or application.
1. A README explaining what you built, its intended use and how to run it.
1. Verification scripts and exact commands that another developer can reproduce.
1. Initial account and quota snapshots for the test setup.
1. Confirmed transaction hashes on the Atlantic explorer, including Account B’s successful control transaction.
1. A brief fee-attribution write-up explaining the results using balances, receipts and settlement evidence.
Do not include private keys, seed phrases or credentials in your submission.
Submit your work through the Google Form link before deadline.


Registration Form: https://forms.gle/7hU3vY5B9r3NMEKi7 <https://forms.gle/7hU3vY5B9r3NMEKi7>

Submission Form:
https://forms.gle/MZh3wVj4VYKg8qb36 <https://forms.gle/MZh3wVj4VYKg8qb36>
### How Submissions Will Be Reviewed
Reviews will consider:
- Practical engineering value: Does the work solve a useful problem and offer something other developers can reuse?
- Boundary verification: Do the tests demonstrate the required behavior with clear on-chain evidence?
- Reproducibility: Can another developer follow the instructions and reproduce the results?
Transaction farming, creating extra wallets or submitting an unchanged starter example earns no credit.
Using your own legitimate quota or confirming documented revert deductions does not constitute a vulnerability. Clearly distinguish expected protocol behavior from an actual discrepancy.
### Rewards and Recognition
The best five submissions will share 1,500 PROS:
    | Placement | Reward |
    | 🥇 First | 500 PROS |
    | 🥈 Second | 400 PROS |
    | 🥉 Third | 300 PROS |
    | Fourth | 200 PROS |
    | Fifth | 100 PROS |
    | Total | 1,500 PROS |
Accepted contributions will receive author credit and engineering feedback. Accepted work can also be incorporated into the official PharosNetwork/examples repository for continued ecosystem use and maintenance.
Any separate bug bounty would require its own published scope and reward rules.
Network and Developer Resources
    | Resource | Details |
    | Network | Pharos Atlantic Testnet |
    | Chain ID | 688689 |
    | Gas token | PHRS |
    | Public RPC | https://atlantic.dplabs-internal.com |
    | Explorer | https://atlantic.pharosscan.xyz |
    | Warmup sponsor | 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356 |
    | Core challenge sponsor | 0x78e4F60a08118F57b63f063bAC296cC38a4adA66 |
    | Developer discussion and support | https://discord.com/invite/pharos |
The public RPC permits 500 requests per five minutes and up to 64 pending transactions per address. Configure a dedicated ZAN or Alchemy endpoint before running verification scripts. docs.pharos.xyz <https://docs.pharos.xyz/getting-started/network/atlantic-testnet?utm_source=chatgpt.com>
Keep all testing within the designated Atlantic Testnet challenge environment and your assigned or self-deployed test contracts.
- Use only accounts and credentials assigned to you or under your control.
- Do not test against official production payers or other participants’ credentials.
- Do not generate disruptive traffic or attempt to access chain administrator permissions.
- Report suspected security issues through the private reporting channel before sharing exploit details publicly.
Build something useful, prove how it works and help the next developer build on Pharos. ⚓
