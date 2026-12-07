# Brain operations as agent tools

Type: grilling
Status: open
Blocked by: None
Slice: C
Spec: [§3](../spec.md#3-user-experience), [§4](../spec.md#4-projects-and-sandbox-lifecycle), [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)

## Question

With no product UI, how does the User manage the system through the agent? The User wants the model to do everything "under the hood, transparently, through tools or plugins".

Operations that had PWA screens or Worker-exposed RPCs and need a new home:

- Project creation from a repository and Blueprint, Project setup edits, status and out-of-date indicators (37's `brain.lifecycle`).
- Config repo attach, sync, rollback and checkpoint confirmation (36, 29).
- Reset and removal, with their authority rules: the agent may request Reset only through an approval-required tool, has no destroy tool, and only the User removes a Project (38).
- Provider and MCP logins (40); the stock app already has provider auth screens; MCP OAuth callbacks need a route.
- Preview start/stop/remove and hold visibility (42, 43).
- Background hold approval and visibility (41).
- Brain move/rebuild orchestration and orphan listing (46).

Decide, per operation: a Brain plugin tool, a slash command, or a stock OpenCode feature; which need `ask` permission; how "only the User" authority is preserved when the User acts through the agent; and which existing Brain RPCs become the tools' implementation. Secrets are ticket 58.

## Notes

- Brain plugins go through `BrainHost`/`TaskHolds` (AGENTS.md); product features that don't touch Sessions, tools or permissions belong to the server, not a Brain plugin ([CONTEXT.md](../../../CONTEXT.md)).
- Sessions currently must be in a Project; managing Projects from a Session raises the deferred non-Project Session question (which directory hosts the "control" Session).
