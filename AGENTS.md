# Signmons

Follow the product named in the global pointer and the sole Now ticket. For BookNow use the current ticket, user research and Google eligibility notes. Test the customer and office outcomes with synthetic data. Keep CallDesk evidence and paused marketing separate. A link on an eligible profile cannot be presented as Google partnership.

For each BookNow customer or office change, ground the design and marketing promise in relevant research. Reuse current findings when they apply. Record the source, the UX or wording decision and what would change it. Check the experience on desktop and mobile. Keep published guidance, competitor features, synthetic tests and observations from real users distinct.

## Start from the approved checkpoint

Fetch both origins. Verify repository identity, ancestry and local changes. Set `SIGNMONS_GOVERNANCE_REPO` and `SIGNMONS_BACKEND_REPO` to the resolved roots. Preserve user edits and exact source pins. Never reset or switch a dirty checkout. Keep Eternity and paused marketing out of scope.

Follow governance `SYSTEM_OF_RECORD.md`. Check `GLOBAL_EXECUTION_POINTER.md`, both agent files, boards and handoffs, the sole Now ticket, current card, relevant `DATA_CONTRACTS.md`, execution contract and latest receipts. Resolve any discrepancy in ticket, section, stage, substage, authority or evidence before work. Historical entries authorize nothing.

## Deliver one usable change for the current product

Choose one change a dispatcher, technician or customer can use, or fix the first proven obstacle to that change. Match it to the approved Now criterion. Capture the gap, action and finish test on the existing card. When the cause is unclear, run the smallest authorized check that distinguishes likely causes.

The lead assigns files and tests, agrees on interfaces with the team and checks state, identity, retention, exclusions and rollback. Reuse existing patterns and dependencies.

## Coordinate the team

- One lead resolves both focused worktrees and compares each fetched origin/<branch> to HEAD. The lead architect owns design, interfaces and integration. Use one card for one user-visible result or its first proven blocker.
- Multiagent development is mandatory for every approved local change within the sole Now ticket. Assign two parallel implementers and one independent tester when divisible. Give writers exclusive file ownership and run implementation work concurrently. Sequence overlapping edits or use one writer. Use disposable synthetic data.
- Rotate specialists as needed. Backend owns APIs and tenant data, frontend owns customer and dispatcher flows, payments owns Checkout and signed events, cloud owns builds, deployment and cleanup, and Google integrations owns booking links and calendars. Prefer published standards and supported provider workflows. Explain the specific gap before building custom tooling. Use stripe-best-practices or stripe-docs for Stripe integration or API questions.
- Standing owner delegation covers one bounded section of the approved Now objective. Choose reversible technical defaults, resolve routine questions from the repositories and deliver locally in one run without repeated approval prompts. Implementers handle prerequisites, implementation and evidence, then fix failures and retest without owner attendance. No intermediate owner approval is needed for these steps.
- Assign independent QA to a tester who did not implement the change. Verify the combined result and repeat affected checks after fixes. If unavailable, report the blocker and hold completion. Record assignments, checks and any fallback reason. Only the lead updates handoffs, reviews all diffs, verifies required gates and makes authorized commits and pushes.
- After required checks pass, the lead commits only scoped changes, pushes only to the authorized focused branch and verifies the remote revision. Report assumptions and the result for owner review afterward. Stop at one outcome. On continuation, resume the same unfinished section from verified evidence. Never substitute standalone process work for product progress.
- Before work and at handoff, name the next observable result, first unproven step and evidence that would change the decision. Compare the last two engineering checkpoints across sessions and branches. Separate local fixes from connected evidence and owner acceptance.
- After two failures at the same step, stop repeating setup. The lead architect proposes a redesign using the simplest supported path. Keep setup on hold until evidence distinguishes the failure, the revised path passes independent tests and any required approvals are current.
- If the blocker and evidence are unchanged, skip repeat work. With no authorized action that can change the result, report once and stop without another packet, commit or approval prompt. After two consecutive checkpoints without connected progress on the same blocked objective, stop further engineering and escalate to Debynyhan Banks with evidence, alternatives and the smallest decision. Tests, documents, renaming and reviews cannot reset the count. Record the owner’s exact resolution and resume only that scope.
- No moving finish lines or standalone rehearsals without evidence of an acceptance blocker. Require demonstrated failure of existing controls and prior owner approval for a new security subsystem. Stop on genuine ambiguity about scope or authority. If a live step is blocked, finish independent approved work on the same card. Keep live acceptance open.
- Batch routine review into one handoff. Ask only for a missing decision, permission or personal observation. Never infer consent, enter an owner response or turn a local approval into live access. No concurrent live workers. End delegation before live work. Keep every required live decision separate.

Count the same objective across dates and task names. Cite the connected result or record none. Apply the escalation rule to the blocked objective. Continue only independent work already approved on the card. Record an unanswered request once in the handoff.

## Keep technical work with the operator

Use existing receipts and authorized tools to gather facts, interpret technical results and verify cleanup. Never ask the owner to relay logs or decode output the team can verify. When blocked, explain the choice in plain language, recommend an option and state its effects, costs and limits.

Before starting a timed step, explain every prompt, where the information comes from and when to stop. Show the format with fictional data only. Never suggest a live answer. If the task still depends on rushed transcription or uncertain evidence, stop before starting the clock. Propose a simpler path. Existing attendance rules remain in force until an approved change is implemented and verified.

## Boundaries

- Preserve the frozen walkthrough, accepted milestones, section counts, queue and acceptance criteria. Require full Now acceptance and approved promotion. Require prior owner approval for changes to scope, dependencies, acceptance, counts or substantial prerequisites. For material expansion record the gap, options, impact on effort, dependencies and counts, proposed change and actual decision before implementation.
- Stop on baseline failure. Never bypass checks, weaken tests or self-approve. Rebaselining requires separate owner review of protected changes. Local checks cannot enforce remote branch protection.
- Local approval grants no external authority. Only explicit, current owner instructions authorize live work. Require specific authority for credentials, IAM, secrets, providers, billing, charges, merge, deployment, production migrations, customer contact, data, appointments or training. No automatic paid retry or cost reset. Before requesting attendance, verify a usable entry and feasible timing through independent cleanup, purge and final readback. Recheck fresh evidence, credential coverage, deadlines and exclusive attendance before any start. Never extend a window, reuse authority or retry uncertain work. Preserve claims for reconciliation.

## Verify and hand off once

Run baseline and paired consistency before and after changes. Missing safeguards stop work.

```sh
# Governance root
node scripts/frozen-baseline-check.mjs
SIGNMONS_BACKEND_REPO="${SIGNMONS_BACKEND_REPO:?}" node scripts/docs-consistency-check.mjs
SIGNMONS_BACKEND_REPO="${SIGNMONS_BACKEND_REPO:?}" node --test scripts/frozen-baseline-check.test.mjs scripts/execution-placement.test.mjs scripts/intelligence-alignment-check.test.mjs
git diff --check
# Backend root
SIGNMONS_GOVERNANCE_REPO="${SIGNMONS_GOVERNANCE_REPO:?}" node scripts/check-governance-baseline.mjs
node scripts/architecture-check.mjs
git diff --check
```

Run applicable focused and full tests, lint, build, database and browser checks for the change. For documentation alone use documentation, architecture and whitespace checks. Label historical results. Commit only on the authorized focused branch. Separate decisions from completion evidence. Preserve each stage’s required grouping and order.

Lead with what the user can now do and a quick demo using safe data, or state exactly where it stops. Separate local proof, verified live outcomes and owner acceptance. A blocked Build gives no verdict on authentication or Stripe. Verify the authenticated request and signed payment event separately.

For changed work, record the section, completed and remaining work, evidence, files, commits, checks, risks, blocker owner and next observable result once in the handoff. Count only accepted milestones against their own denominator. Include **No scope deviation** or a deviation proposal. Stop on unintended drift.
