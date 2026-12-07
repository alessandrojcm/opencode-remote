# Verify the integrated daily-driver workflow

Type: task
Status: open
Blocked by: 46, 47, 48, 56, 57, 59, 60
Slice: E
Spec: [§10](../spec.md#10-proposed-delivery-slices-and-acceptance)

## Outcome

Evidence that the deployed product meets the initial spec, with remaining limitations stated separately from passed checks.

## Scope

- Run the full phone workflow: Sign-in/onboarding, Project creation, Session work/approvals/files/diffs/revert/terminal, leave/return and reconnect.
- Exercise two Projects/worktrees, work-preserving Reset/removal, broken config rollback, provider/MCP login and version mismatch/upgrade recovery.
- Exercise ticket 55's product update detection and safe PWA refresh across a
  Brain-first release, including an unsent draft, multiple tabs and an old client
  beyond the compatibility window.
- Verify private Preview human Sign-in, browser HMR/CORS, lifecycle holds, stopped/failed/cold startup, background approval and Reset cutover.
- Exercise notification click through sleep/expired Sign-in and Brain move/rebuild with the selected optional copy source and egress policy.
- Collect operational/cost evidence and ensure failure instructions match the deployed product.

## Acceptance

- [ ] Build, typecheck and all relevant tests pass; local mocks do not stand in for deployed transport/auth/lifecycle proof.
- [ ] Record browser/target-phone and live Sprite evidence, including adversarial auth/routing and injected lifecycle/release failures.
- [ ] Separate provider acceptance/browser notification API/visible desktop results; parked iOS delivery is not a hidden pass or a blocker.
- [ ] No orphan probe resources or unintended paid infrastructure remain; intentional production resources are listed.
- [ ] Publish a requirement-to-evidence checklist and explicit residual limitations. Do not declare daily-driver readiness while required flows are still unverified.

## Limits

This ticket verifies integration and owns failures caused by that integration. It does not reopen parked non-Project Sessions, large-clone probes, checkpoint workflows or alternate hosting architectures.

## Comments

- 2026-12-07: Was blocked by 55 (superseded by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)). Daily-driver acceptance now means the stock OpenCode app through the relay ([56](56-production-relay-and-pairing.md)), agent-driven operations ([57](57-brain-operations-as-agent-tools.md)), OpenCode push ([59](59-opencode-push-replaces-web-push.md)) and the plugin-load hang fixed ([60](60-project-plugin-load-hang.md)); revise its acceptance list when those land.
