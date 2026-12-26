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
- Use subagents automatically for independent local tasks on one approved card within the sole Now ticket. The lead assigns each a specific result and read-only access or disjoint file ownership. Run serially if isolation or delegation is unavailable.
- Use synthetic data and isolated, disposable test outputs. Workers must leave shared state, credentials, locks, provider systems and customer data untouched. For Stripe integration or API questions, use the relevant `stripe-best-practices` or `stripe-docs` skill within the approved access limits. A skill grants no authority.
- The lead reviews each diff and verifies evidence against the exact sources, dependencies, environment and command. Cite matching prior evidence as historical. Rerun affected checks and all required gates on the integrated result. Only the lead updates handoffs, commits or pushes when authorized.
- Escalate conflicts, scope changes and missing authority to the lead. Continue independent authorized work and ask the owner only for unresolved decisions. No concurrent live workers. End all delegated tasks before any separately authorized live session. Preserve each approval, timing, cleanup, cost and release constraint.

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
