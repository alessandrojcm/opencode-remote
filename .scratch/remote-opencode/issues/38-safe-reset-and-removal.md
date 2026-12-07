# Implement work-preserving Reset and Project removal

Type: task
Status: open
Blocked by: 37
Slice: C
Spec: [§4](../spec.md#4-projects-and-sandbox-lifecycle)

## Outcome

Explicit lifecycle operations preserve Git-backed work and Session history before any destructive step.

## Scope

- Push a WIP branch per Working copy, build the replacement from one captured definition/setup snapshot, restore identical paths, switch routing and only then destroy the old Sandbox. Follow [ticket 27](../../../docs/blueprints.md): infrastructure/restore failures block cutover; Blueprint/Project script failures alone permit a reachable replacement with visible setup warnings.
- Add prompt/shell admission during Reset, busy-Session reporting, User interrupt-and-Reset and the separate approval-required agent Reset tool.
- Implement User-only removal/discard and separate Session-deletion choice; retained history rejects new prompts.
- Provide integration points for active hold warnings and Preview definition/origin switching; ticket 43 completes those paths before daily-driver readiness.

## Acceptance

- [ ] Multi-worktree Reset preserves unpushed Git-backed work, Project identity and Sessions; old snapshot/revert loss is reported.
- [ ] Push/infrastructure/restore failures never destroy the old Sandbox; partial replacement resources are accounted for. Script-only failures yield an available replacement with warnings after all Working copies are restored, never a falsely successful Blueprint/setup result.
- [ ] New prompts/shell fail promptly during Reset; agent Reset refuses another busy Session and asks approval.
- [ ] Only explicit User actions discard work/delete history; the agent receives no destroy tool.
- [ ] Restart/retry around each destructive phase cannot silently bypass the WIP push or route to a half-built replacement.

## References and limits

[Lifecycle decisions](11-sandbox-scope-and-lifecycle.md), [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md). WIP is not backup of ignored files/databases, and re-adding the same repository does not promise automatic history reattachment.

## Comments

- 2026-12-07: Under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md) there is no product UI: User-facing Reset/removal controls become agent tools with the authority rules preserved ([57](57-brain-operations-as-agent-tools.md)).
