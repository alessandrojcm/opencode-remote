# Devbox lifecycle policy

Type: grilling
Status: resolved
Blocked by: 01, 07
Map: [../map.md](../map.md)

## Question

When is a Devbox created and destroyed? Working hypothesis: Sessions never end on their own (they live cheaply in the Brain); a Devbox is created lazily on the first tool call, destroyed after N idle minutes and always by a hard deadline, and rebuilt from the Blueprint plus the Session branch on the next tool call. Pick N, the deadline, what counts as activity, and how the agent and User see Devbox state.

## Comments

- Research surfaced a real choice: Namespace idle **stop** keeps the filesystem and restarts quickly, while **destroy** is fully throwaway but depends on a successful checkpoint push. See [Persisting uncommitted Devbox work](07-devbox-workspace-persistence.md).
- Use DO alarms for idle checks ([Cloudflare agent primitives catalogue](05-cloudflare-agent-primitives.md)); map onto the OpenCode Workspace driver `suspendForIdle`/`destroy` ([OpenCode V2 remote execution seam](02-opencode-remote-execution-seam.md)).

## Answer

Decided in a grilling session (2026-10-07). A Devbox is **stopped** when idle and **destroyed** after a longer, User-set idle time, after a WIP checkpoint. A Session may go through several Devboxes, one at a time (see `CONTEXT.md`).

1. **Creation:** creating a Session starts provisioning its Devbox in the background. The Session is usable straight away, and the first tool call waits only if the Devbox isn't ready yet. (OpenCode itself doesn't need the Devbox at Session creation: `Project.resolve` runs on the Brain's filesystem, and the Workspace `driver.create` runs only when the Workspace is first opened. Provisioning early is a choice to hide boot latency.)
2. **Activity:** the idle timers start when the Session is waiting on the User (turn ended, or a permission or question is pending). Running detached executions and open terminals pause the timers, up to the hard deadline. Just viewing the Session doesn't count.
3. **Timers (per-User settings, both User-configurable):** *stop after* idle, default 10 min (files kept); *destroy after* idle, default 2 h. Destroy-after must be at least as long as stop-after. No per-Project override yet.
4. **Destroy:** WIP-commit everything and push it to the Session branch, then delete the Devbox. Ref naming, authorship, ignored files and conflicts belong to [Session checkpoint protocol](21-session-checkpoint-protocol.md).
5. **Checkpoint failure:** never delete with unpushed work. Retry with backoff (about 1m, 5m, 15m, then hourly). The Devbox stays stopped between attempts, and each attempt starts it, pushes and stops it again. A gap under about a minute may stay running. The UI shows *checkpoint failed* with *Retry* and *Destroy anyway (discard changes)*. If the User comes back meanwhile, the stopped Devbox just resumes, with no rebuild.
6. **Hard deadline:** Namespace caps each run's length by plan (Developer 4h, Team 5h, Business 24h). Separately, stopped Devboxes count toward the plan's Devbox limit. The Brain sets an alarm at the cap minus 15 min: it waits for the current tool call to finish, checkpoints, and stops the Devbox. The next tool call starts it again. **Unverified:** that stop/start resets the runtime cap (check it in [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md)).
7. **Telling the agent:** on destroy and on forced stop, the Brain sends the agent a message that doesn't start a turn (OpenCode `resume: false`): what happened, the WIP commit and branch, and what was lost (running processes, ignored files). It sends another message when a rebuild completes.
8. **User view and controls:** each Session shows its Devbox state (none / starting / running / stopped / destroyed / checkpoint failed) and its last checkpoint commit, with manual *Stop* and *Destroy now* actions. After a destroy, the composer stays live with a banner saying "Sending will rebuild the Devbox from `<sha>`". Sending rebuilds it while the model call runs. There's also a *Rebuild now* button.
9. **Archiving or deleting a Session** checkpoints and destroys its current Devbox straight away.
10. **Namespace settings:** non-ephemeral Devboxes (ephemeral ones delete their storage on stop). Namespace's own idle and busy timeouts are set to about 30 min past stop-after, as a backstop only. The Brain owns the lifecycle through DO alarms and explicit stop and delete, using the Workspace driver's `suspendForIdle` and `destroy`. A Devbox that's still running, or stopped and unaccounted for, past these windows is logged as a bug.

Deferred to fog: a *Keep alive* override and smarter lifecycle (pre-warming etc.).
- From [Provisioning agent](28-provisioning-agent.md): provisioning Sessions are exempt from Devbox-at-creation. Their only Devbox is the Brain-run Smoke check, which is deleted in `finally` and doesn't follow the idle stop/destroy timers.
- From [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md): Namespace refused a second Devbox for the User (`per-user devbox limit reached (1)`), so the limit can cap concurrent Sessions with a Devbox. See [Namespace Devbox limits per User](44-namespace-devbox-limits.md).
