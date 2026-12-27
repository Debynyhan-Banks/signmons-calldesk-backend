# Backend AI Workflow Rules

## Session Start

Resolve the paired worktrees through `DOCS_INDEX.md`, both `AGENTS.md` files and the focused governance `GLOBAL_EXECUTION_POINTER.md`. Verify branches, HEADs, starting revisions and local changes. Follow `SYSTEM_OF_RECORD.md` for precedence. Check both boards and handoffs against the active header, including section, stage, substage and authority.

Read the focused governance documents before coding.

1. `SAAS_SCOPE_DOD.md`
2. `EXECUTION_BOARD.md`
3. `GLOBAL_EXECUTION_POINTER.md`
4. `AI_WORKFLOW_RULES.md`
5. `SESSION_HANDOFF.md`
6. `SCREEN_INVENTORY.md`
7. `SCREEN_ROUTE_API_MATRIX.md`
8. `LINK_CTA_MAP.md`
9. `MARKETING_SITEMAP.md`

Read the active ticket and section card from that same governance checkout. Keep exact reviewed paths and revision pins in operational packages unchanged.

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

## Execution Rules

- Execute only the current backend `Now` ticket.
- No scope expansion.
- When authorized, make focused commits per logical change and separate evidence commits as required.
- Apply the marketing hold only while the approved queue is marketing-first. The aligned board and pointer select the active APP ticket. Do not resume paused marketing work.
- Complete routine steps within the approved card. Keep external actions under their separate approvals. Review acceptance alone starts no session.
- Keep backend API behavior aligned to governance route/CTA contracts.

## Required Reporting

- Ticket ID
- Files changed
- Why
- Gates run with outcomes
- Risks/follow-up
- Exact commit hash/message
