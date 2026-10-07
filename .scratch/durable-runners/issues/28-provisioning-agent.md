# Provisioning agent

Type: grilling
Status: open
Blocked by: 13, 15
Map: [../map.md](../map.md)

## Question

How does the provisioning agent from [Blueprint definition and authorship](12-blueprint-definition.md) work?

- Is it an OpenCode agent definition in a hidden Session, and does that Session count against the User's Sessions?
- Which tools does it get for reading the repo from GitHub inside the Brain (tree, file contents), and with which credential?
- How does it describe Blueprints well enough to match against them (a Namespace `description` plus labels, or a structured toolchain list)?
- What does its match / adapt / create proposal look like in the PWA, and how does the User accept, edit or reject it?
- How does it run the smoke check on a test Devbox (which tools to probe, timeout, cleanup, cost), and what happens when the check fails?
- How does the free-text describe flow feed into the same path?

## Comments
