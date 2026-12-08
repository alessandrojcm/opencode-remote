# Setting Secrets without passing values through the model

Type: grilling
Status: open
Blocked by: None
Slice: C
Spec: [§5](../spec.md#5-customizations-secrets-and-recovery), [Blueprint contract](../../../docs/blueprints.md)

## Question

The agent should drive Secret management, but a Secret's value must never enter the model's context, a Session transcript or retained diagnostics. With no PWA Settings screen, how does the User give the Brain a value?

Candidates to evaluate:

- OpenCode's form/question flow (the app calls `/api/form`): does a tool-initiated form answer reach the tool without being added to the model's context or stored in the Session? Verify against the pinned OpenCode source.
- A local command (like the pairing command) that writes through a Brain endpoint behind the relay.
- Project-owned fnox workflows run in a terminal, with the agent only reporting names/status.

Keep the existing boundaries: Secrets are Project-scoped, lists are names-only, ticket 36's age-specific RPCs and files stay without automatic migration, and the Brain's own tokens stay separate.
