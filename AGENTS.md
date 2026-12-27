# Signmons execution safeguards

These repository instructions apply to all Signmons work. The owner requested them to stop invented work and rolling scope. They supplement, not replace, the current ticket and approval boundaries.

## Read before work
Resolve the paired governance and backend worktrees from the current assignment and governance `GLOBAL_EXECUTION_POINTER.md`. Inspect each repository’s identity, branch, HEAD, ancestry and local changes. Use the resolved roots for `SIGNMONS_GOVERNANCE_REPO` and `SIGNMONS_BACKEND_REPO`. Preserve user changes and existing reviewed paths, source pins and approvals. Never switch or reset a dirty worktree to make it match.

Read `SYSTEM_OF_RECORD.md`, both repositories’ agent rules, boards and handoffs, the active ticket, its current section card, the relevant `DATA_CONTRACTS.md` sections and `APP013_REMAINING_EXECUTION_CONTRACT.md`. Match the active headers to the governance pointer on ticket, section, stage, substage, work scope, external hold and release state. Resolve drift from the approved records before feature work. Do not infer the active ticket from historical conversations. Keep dated entries as evidence. Never use them to restart an operation. Keep Eternity website/marketing out of scope.

## Requirement traceability before coding
For every change state the approved section ID, exact acceptance criterion, inspected source/evidence of the missing behavior, and how this advances the connected customer workflow. If any is missing, do not implement it. Do not treat a newly written plan as prior authority.

Complete the current section card before coding: source SHA; existing components/tests to reuse; exact behavior and expected files/interfaces; end-to-end data/state/identity/retention boundaries; finite task checklist; positive/negative/concurrency/recovery/browser tests and commands; dependencies/approval owners; exclusions; rollback/disabled state; observable finish and evidence. Material uncertainty means resolve the smallest decision or report the blocker, not build another demo.

## Parallel local work

- One lead resolves both worktrees from the current assignment and governance pointer. Fetch and compare each focused branch with its explicit `origin/<branch>` even when no upstream is configured. Resolve drift before assigning work.
- Multiagent development is mandatory for every approved local change within the sole Now ticket. Use one integration lead, two parallel implementers and one independent tester when work is divisible. Keep everyone on one card.
- Give each implementer a concrete deliverable, exclusive file ownership, agreed interfaces and focused checks. Assign independent implementation work concurrently whenever possible. Analysis alone does not fulfill an implementation assignment. Each implementer reports changed files, checks and unresolved risks to the lead.
- Reserve a tester who did not implement the change. The tester prepares cases during implementation, then runs relevant positive, negative and regression checks on the combined result. Report commands, results and blockers to the lead. After fixes, repeat affected checks against the final integration.
- For indivisible changes, use one writer and a separate independent tester. If constrained, sequence assignments while preserving independent review. If independent testing is unavailable, report the blocker and hold completion. Record assignments, verification, limitations and any fallback reason in the handoff. Never present self-review as independent.
- Use synthetic data and isolated, disposable test outputs. Workers must leave shared state, credentials, locks, provider systems and customer data untouched. For Stripe integration or API questions, use the relevant `stripe-best-practices` or `stripe-docs` skill within the approved access limits. A skill grants no authority.
- The lead reviews each diff and verifies evidence against the exact sources, dependencies, environment and command. Cite matching prior evidence as historical. Rerun affected checks and all required gates on the integrated result. Only the lead updates handoffs, commits or pushes when authorized.
- Escalate conflicts, scope changes and missing authority to the lead. Continue independent authorized work and ask the owner only for unresolved decisions. No concurrent live workers. End all delegated tasks before any separately authorized live session. Preserve each approval, timing, cleanup, cost and release constraint.
- Complete routine implementation and verification within one owner-approved local package without repeated approval prompts. Fix its observable connected objective, acceptance criteria and exit tests before coding. Reuse verified work. No moving finish lines or standalone rehearsal cycles without evidence of an acceptance blocker. A new security subsystem requires a demonstrated failure of existing controls and an approved change request before implementation.
- Before starting and at each handoff, compare the last two completed engineering checkpoints on this objective, across branches and sessions. Cite the connected evidence gained or record none. After two consecutive checkpoints without progress on the connected journey, stop further engineering and escalate to Debynyhan Banks with the blocker, alternatives and smallest decision. Tests, documentation, source preparation and renamed tasks cannot reset the count. Record the owner’s resolution and its exact scope before resuming. Stop again at the approved finish or any unresolved material blocker.
- Prepare static reviews together. Use on-demand starts only within the reviewed timing rules and after fresh evidence confirms enough time through independent cleanup. Keep every required live decision separate. Never convert a local approval, time estimate or completed rehearsal into connected authority.

## Frozen baseline and change control
Preserve the approved walkthrough and all accepted milestones, including 1A, 1B, 2A and 2B. Use the current checkpoint for the open section. Correction screens and helpers stay within their existing section. Follow the owner-approved queue and complete each ticket’s acceptance before promotion.

Carry routine work within the approved card through local verification. For authorized commits, keep each change focused and retain separately required evidence commits. A new approval is required for a material change or gated external action. Before proposing a timed run, check credential, cleanup and decision deadlines through the last proposed operation. Report infeasible timing before starting a clock. Never extend a window, reuse a consumed approval or start a session from review acceptance.

Do not change scope, dependencies, section IDs/counts, acceptance criteria or substantial prerequisites without explicit owner approval BEFORE implementation. A new subsystem or material task-list expansion requires a change request recording the demonstrated gap, alternatives, proposed change, impact on dependencies/count/effort, and the actual owner decision. Never invent approval, silently rebaseline a check, weaken tests, or rewrite documents afterward to justify work already done. Routine work within a complete approved card does not require asking the owner to select every commit/function.

Run the governance frozen-baseline check and complete consistency check before and after governed changes. A failing baseline check is a STOP, not permission to update the anchor. Rebaselining requires a dedicated owner-approved change record and review of the old/new protected text. No bypass flag or self-approval. GitHub branch protection/required human review is a separate repository-admin control; do not claim local checks enforce it.

## Evidence, reporting and stop rules
A helper, fixture, temporary screen or passing test is not a completed customer capability. Reuse existing seams; finish the same connected journey. No substitute offline work when externally blocked unless the owner approves a specific bounded purpose.

Every handoff reports section ID, checklist items completed/remaining, blocker and responsible role, next observable result, evidence/commit, and accepted milestones. Distinguish implemented, locally tested, live-demonstrated, and owner-accepted. Percentages change only against the recorded acceptance denominator; never convert walkthrough milestones into overall MVP progress or count tests/commits as acceptance.

Every handoff includes either **No scope deviation** or an explicit deviation proposal. Propose deviations before implementation. If unintended drift is found, stop, disclose it and seek direction; do not retrospectively claim no deviation.

No merge, deployment, production migration, IAM/secrets/provider configuration, billing/charges, customer contact/data/appointments, or training without the required explicit approval. Planning/implementation approval does not imply external action approval. Do not automatically rerun paid tests or reset cost holds.

## Required checks
From this backend checkout, run `SIGNMONS_GOVERNANCE_REPO=<resolved governance> node scripts/check-governance-baseline.mjs`. Missing governance or missing safeguards must fail, not skip. This invokes the frozen-baseline and cross-repository queue checks.

Governance: `node scripts/frozen-baseline-check.mjs`; `SIGNMONS_BACKEND_REPO=<resolved backend> node scripts/docs-consistency-check.mjs`; `node --test scripts/frozen-baseline-check.test.mjs scripts/execution-placement.test.mjs scripts/intelligence-alignment-check.test.mjs`.
Backend: relevant full/focused tests, lint, build, architecture, database and browser gates according to the card; `git diff --check` in both repositories. For documentation-only edits, run documentation/architecture/whitespace checks; do not present old runtime tests as new.
