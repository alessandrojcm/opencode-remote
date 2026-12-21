# Route a new Project right after checkout; best-effort mise setup

Type: task
Status: open
Blocked by: None
Spec: [57, Project creation](57-brain-operations-as-agent-tools.md#project-creation-grilled-2026-12-15-on-the-brain-resumed-2026-12-18), [Blueprint contract](../../../docs/blueprints.md)

## Goal

A new Project can be opened as soon as its repository is cloned. Its default setup is a
best-effort mise attempt that runs afterwards.

## Why

- **The order today:** creation runs admission → Sandbox → transport → base → Blueprint → checkout
  → setup → **route** (`brain/src/lifecycle/lifecycle.ts:369-456`). The route is the step after
  which the Brain sends the Project's file and process operations to its Sandbox (the Project's own
  Sprite). Until the route exists, the Project can't be opened.
- **Most of the time is the scripts.** On 2026-12-16, with the Sandbox template ready, a create
  reached the route in 9.0 s with an empty setup script: admission 1.0 s, fork 1.0 s, transport
  3.3 s, base 0.5 s, checkout 3.1 s. Real setup scripts add anything from seconds to minutes;
  `mise install` plus `pnpm install` took 13.9 s.
- **Clients give up after 60 s.** OpenCode's apps abort a request that has no response within
  60 s. The picker ([79](79-project-picker-creates-projects.md)) waits on creation, so scripts must
  not run before the route.

## Approach

- **New order:** admission → Sandbox → transport → base → checkout → **route** → Blueprint → setup.
- **Scripts run after the route.** The Blueprint and setup scripts run in the background once the
  route exists. As today, a script failure leaves the Project available, with a warning.
- **Wait for the route:** a caller can wait until a given Project is routed, with a time limit, or
  until its create fails. The picker needs this.
- **Default setup for a Project created from the picker:**
  - Blueprint `base`;
  - a script that tries `mise trust --yes` and then `mise install`, and accepts either one failing,
    since not every repository uses mise;
  - nothing specific to the repository. The agent installs anything else from a Session.
- **Nothing reports the outcome:** no note and no notification.
- **Docs:** update `docs/blueprints.md`, both the stage order and the fact that a Session may start
  while scripts are still running.

## Acceptance criteria

- Tests show:
  - the route is added before the Blueprint and setup scripts start;
  - a failing default script leaves the Project routed and available;
  - waiting for the route returns as soon as the Project is routed, or with the error if the create
    fails.
- On `brain-main`, with the template ready, a public repository whose setup script is `sleep 60` is
  routed within 15 s.

## Out of scope

- The picker ([79](79-project-picker-creates-projects.md)).
- Reporting setup results.
- Reset ([38](38-safe-reset-and-removal.md)).
