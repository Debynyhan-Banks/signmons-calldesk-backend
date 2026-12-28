# Signmons CallDesk

## Start from the approved checkpoint

Fetch both origins. Verify repository identity, ancestry and local changes. Set `SIGNMONS_GOVERNANCE_REPO` and `SIGNMONS_BACKEND_REPO` to the resolved roots. Preserve user edits and exact source pins. Never reset or switch a dirty checkout. Keep Eternity and paused marketing out of scope.

Follow governance `SYSTEM_OF_RECORD.md`. Check `GLOBAL_EXECUTION_POINTER.md`, both agent files, boards and handoffs, the sole Now ticket, current card, relevant `DATA_CONTRACTS.md`, execution contract and latest receipts. Resolve any discrepancy in ticket, section, stage, substage, authority or evidence before work. Historical entries authorize nothing.

## Choose work that changes the result

- One lead resolves both focused worktrees and compares each fetched origin/<branch> to HEAD. Work on one card.
- Before work and at handoff, name the next observable result, first unproven step and evidence that would change the decision. Compare the last two engineering checkpoints across sessions and branches. Separate local fixes from connected evidence and owner acceptance.
- If the blocker and evidence are unchanged, skip repeat work. With no authorized action that can change the result, report once and stop without another packet, commit or approval prompt. After two consecutive checkpoints without connected progress, stop further engineering and escalate to Debynyhan Banks with evidence, alternatives and the smallest decision. Tests, documents, renaming and reviews cannot reset the count. Record the owner’s exact resolution and resume only that scope.
- Complete approved local work through verification without repeated approval prompts. No moving finish lines or standalone rehearsals without evidence of an acceptance blocker. Require demonstrated failure of existing controls and prior owner approval for a new security subsystem.
- Multiagent development is mandatory for every approved local change within the sole Now ticket. Assign two parallel implementers and one independent tester when divisible. Give writers exclusive file ownership and run implementation work concurrently. Otherwise use one writer or sequence assignments. Use disposable synthetic data.
- Reserve a tester who did not implement the change. Test the combined result and repeat affected checks after fixes. If independent testing is unavailable, report the blocker and hold completion. Record assignments, checks and any fallback reason. Only the lead updates handoffs, reviews all diffs, verifies required gates and makes authorized commits and pushes.
- Use stripe-best-practices or stripe-docs for Stripe integration or API questions. No concurrent live workers. End delegation before live work. Keep every required live decision separate.

Count checkpoints for the same objective. Cite the connected result or record none. A new receipt, a specifically approved fix or its verification can change the decision. A new date or task name cannot. During a hold, limit offline alternatives to an approved purpose. Leave an unanswered request in the existing handoff once.

Use the existing card. Before coding, identify the approved criterion, failing evidence, smallest direct change, files, interfaces and tests, state, identity and retention boundaries, exclusions, rollback, owner and finish test. If the cause is unclear, pick the cheapest authorized check that distinguishes the likely causes. A blocked Build, an unverified authenticated request and a missing signed payment event are separate findings. Never infer a Stripe failure from an earlier stop.

## Boundaries

- Preserve the frozen walkthrough, accepted milestones, section counts, queue and acceptance criteria. Require full Now acceptance and approved promotion. Require prior owner approval for changes to scope, dependencies, acceptance, counts or substantial prerequisites. For material expansion record the gap, options, impact on effort, dependencies and counts, proposed change and actual decision before implementation.
- Stop on baseline failure. Never bypass checks, weaken tests or self-approve. Rebaselining requires separate owner review of protected changes. Local checks cannot enforce remote branch protection.
- No external action from local approval. Require specific authority for credentials, IAM, secrets, providers, billing, charges, merge, deployment, production migrations, customer contact, data, appointments or training. No automatic paid retry or cost reset. Before requesting attendance, verify a usable entry and feasible timing through independent cleanup. Recheck fresh evidence, credential coverage, deadlines and exclusive attendance before any start. Never extend a window, reuse authority or retry uncertain work. Preserve claims for reconciliation.

## Verify and hand off once

Run baseline and paired consistency before and after changes. Missing safeguards stop work.

```sh
# Governance root
node scripts/frozen-baseline-check.mjs
SIGNMONS_BACKEND_REPO="${SIGNMONS_BACKEND_REPO:?}" node scripts/docs-consistency-check.mjs
node --test scripts/frozen-baseline-check.test.mjs scripts/execution-placement.test.mjs scripts/intelligence-alignment-check.test.mjs
git diff --check
# Backend root
SIGNMONS_GOVERNANCE_REPO="${SIGNMONS_GOVERNANCE_REPO:?}" node scripts/check-governance-baseline.mjs
node scripts/architecture-check.mjs
git diff --check
```

Run applicable focused and full tests, lint, build, database and browser checks for the change. For documentation alone use documentation, architecture and whitespace checks. Label historical results. Commit only on the authorized focused branch. Separate decisions from completion evidence. Preserve each stage’s required grouping and order.

For changed work record section, completed and remaining items, evidence, files, commits, checks, risks, blocker owner and next observable result. Report accepted milestones against their own denominator only. Include **No scope deviation** or a deviation proposal. Stop on unintended drift.
