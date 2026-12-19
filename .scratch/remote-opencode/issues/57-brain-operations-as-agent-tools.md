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

## Project creation (grilled 2026-12-15 on the Brain, resumed 2026-12-18)

The 2026-12-15 grilling ran in a Brain Session ("Project creation via GitHub plugin hook") and was
not recorded at the time; this section restores it from that Session's export.

**Decided by the User:**

- Opening the client's project picker lists all of the User's GitHub repositories. Picking one that
  has no Project creates it under the hood: fork a Sandbox, clone, set up.
- The Brain server intercepts the picker, not an OpenCode plugin: OpenCode has no plugin hook for
  it, but the picker fills itself from the server's `fs.list`/`fs.find`, which the Brain already
  routes (ADR 0004).
- Creation time is measured, not guessed. Measured on `brain-main` (2026-12-15/16, small public
  repository, Blueprint `base`, empty setup script): **9.0 s** with the Sandbox template ready
  (admission 1.0, fork 1.0, transport 3.3, base 0.5, checkout 3.1); **49.4 s** when the template is
  rebuilt first, which happens after an fs-agent pin change. A Project's own setup script adds its
  run time on top (13.9 s for `opencode-remote`'s `mise install`/`pnpm install`).
- Agent tools for Project creation in Code Mode were wanted only as a stopgap to unblock the
  measurement, not as the creation design. The measurement was done without them.

**Facts found then:** the stock picker has no clone option and opening a project just sends a path;
the TUI has no picker (it opens its working directory); `brain.lifecycle.repositories` needs the
Sprites GitHub Connector (`BRAIN_GITHUB_GATEWAY`), which the deployment does not set, so it answers
"No GitHub Connector is configured".

**Facts found 2026-12-18:**

- The personal org has a GitHub Connector (`alessandrojcm`, scopes `repo`, `read:org`) whose policy
  admits Sprites named `brain*`, so `brain-main` can use it and `sbx-*` cannot. Through it,
  `/user/repos` lists 80 repositories (62 owned, 34 private). Its Sprites 2 gateway is
  `http://sprite.internal/v1/gateway/github/<id>`, which `BRAIN_GITHUB_GATEWAY`'s `https://` check
  rejects.
- Smart-HTTP Git through the gateway still answers 404 on Sprites 2 (`info/refs`), as ticket 36
  found on Sprites 1; the REST tarball endpoint works. So no Sandbox can clone a private repository
  or push, and the spec allows no GitHub token on a Sprite (spec §5).
- Stock web/desktop picker (OpenCode V2 source, `packages/app`): it lists folders with
  `file.list` against the server's default Location (the server's working directory; V2's home path
  is empty), preloads a few child folders in the background, and renders plain names with no badges.
  Picking a folder fires `file.list(".")` and `location.get` for it without waiting and swallows
  their errors, adds the folder to a client-side recent list, then bootstraps it with `location.get`
  (3 retries on network errors only; failure toasts "Failed to reload <project>"). Every request
  times out after 60 s without response headers. A Location's directory must exist when it is first
  built, or the server answers 404 "Location not found". The source has no mobile app.
- The Sandbox template is prepared at deploy (`SandboxTemplate` in `infra/brain.ts`), so the 49 s
  rebuild case only follows a deploy that changed the fs-agent pin and did not prepare it.

**Decided by the User, 2026-12-18 (round 1):**

1. The picker lists public repositories only. Private-repository clone and push from Sandboxes is a
   separate ticket (Git transport for Sandboxes), which also asks Fly about Git through the
   Connector.
2. Creation starts when a client opens `/projects/<owner>/<repo>` as a Location, never when the
   picker lists it; a repository without a Project lists as an empty folder.
3. The Brain's default Location is `/projects`, so the picker opens on the GitHub owners, and each
   owner folder lists that owner's repositories.
4. Opening waits for the route, which moves to right after checkout (Sandbox → transport → base →
   checkout → route → Blueprint install → setup), for up to about 45 s, under the clients' 60 s
   limit. Blueprint and setup scripts run after the route, so a Session can start while they run
   (a change to `docs/blueprints.md`). The User wants the template rebuilt whenever new packages
   ship, so the 49 s template-rebuild case is not the normal path; every deploy with a new release
   already prepares it (`SandboxTemplate`, `templateDue` in `infra/brain.ts`).
5. A picked repository gets a default Blueprint (`base`) and a default setup script from the Brain's
   config (`mise trust --yes && mise install` when the repository has a `mise.toml`), editable
   afterwards.
6. The picker lists every repository the User's GitHub account can access (owned, collaborator,
   organization member), all pages, briefly cached, with no allowlist; Q1 still hides private ones.
7. The User's mobile app has a folder picker, so the interception covers phone and web alike.

**Decided by the User, 2026-12-18 (round 2):**

1. Reopening a repository whose create failed destroys the failed Sandbox, drops the record and
   creates afresh. Reopening one still building waits on the same create, and past the wait answers
   "still building". A private repository opened by path fails at once, creating nothing.
2. Setup that fails after the route reaches the User as a notification, and a read-only
   `project_status` agent tool reports setup state in any Session. Nothing notifies on success. The
   User means OpenCode's automations and MCP-pushed events. A first check read the `opencode`
   project reference (branch `v2`, stale since 2026-10-10), which has neither; the pinned
   `@opencode/core` 2.5.0 ships `automation` (event triggers from MCP servers) and `push`
   (sender, watcher). Facts from the 2.5.0 source:
   - Push reaches phones only: the mobile app registers a device with a relay `callbackURL`
     (`PUT /api/experimental/push/device/:id`), and the server pushes on forms, permissions and a
     top-level Session's execution ending. A server plugin can push its own title and body
     (≤ 200 characters) with `ctx.experimental.push.send({ id, sessionID, title, body, attention })`
     and must clear it with `push.clear`; it needs an existing Session, which a tap opens.
   - Web and desktop do not receive push. They raise OS notifications only from live Session
     events (execution succeeded/failed, permission, form), or from an in-app GUI plugin's
     `Attention.notify`.
   - Automations (`at`/`every`/`cron`, or `event` from an MCP server advertising the MCP Events
     extension with push delivery) run a `prompt`, `code` or `shell` action. Only a `prompt` (or a
     code action's `send`) reaches the User, through a model turn; `code` and `shell` outcomes
     appear only in the app's Automations view. A plugin can create automations
     (`experimental.automation`), but it cannot emit an event one watches. So automations add
     nothing over `push.send` here.
   Round 3: web and desktop get no OS notification for setup failures for now. The User's phone
   already receives OpenCode push from the Brain. Rejected: a separate "Setup failed" Session
   created by the Brain for each failure. Chosen instead: the Brain posts the failure (script,
   exit code, output tail) as a note, without a model turn, into the Project's most recent
   Session, and pushes to the phone pointing at it; the agent sees the note with the User's next
   message. With no Session yet, the note goes into the first Session opened in the Project, with
   no push. Unverified: whether the stock apps display such a note; that is the first check when
   implementing.
3. Opening a folder creates its Sandbox without confirmation; removal stays in ticket 38, and
   mistaken Projects are removed by hand until then.
4. The picker's search (`file.find`) also finds repositories without a Project.
5. Config repos are hidden from the picker; create already refuses them.
6. No agent tools for Project creation: the picker covers web, desktop and mobile, and the TUI opens
   the path. The 15 Dec Code Mode tools are dropped; `project_status` remains.
7. Round 4 (2026-12-19), replacing round 1's decision 5: a picked repository gets no
   repository-specific setup. The Brain clones it and attempts `mise trust --yes` and
   `mise install`; either may fail, since not every repository uses mise, and a failure is
   accepted, not an error. The agent works out and runs any further setup itself in a Session.
   The Brain-side setup is the same for every picked repository, so no setup editing is needed.
8. Round 5 (2026-12-19): with setup reduced to a best-effort mise attempt, nothing reports its
   outcome. The note, the phone push and `project_status` (decision 2 and round 3 above) are
   dropped; the agent finds anything missing when it runs commands.
9. The work is split into four tickets: the repository list through the Sprites 2 Connector
   ([77](77-github-repositories-through-sprites-2-connector.md)); route after checkout with the
   best-effort mise setup ([78](78-route-after-checkout.md)); the picker interception
   ([79](79-project-picker-creates-projects.md), after 77 and 78); Git access for Sandboxes,
   private clone and push ([80](80-sandbox-git-access.md)).

Project creation is settled; the rest of this ticket (Reset, Config repos, Previews, holds,
logins, Brain move) is still open.

## Notes

- Brain plugins go through `BrainHost`/`TaskHolds` (AGENTS.md); product features that don't touch Sessions, tools or permissions belong to the server, not a Brain plugin ([CONTEXT.md](../../../CONTEXT.md)).
- Sessions currently must be in a Project; managing Projects from a Session raises the deferred non-Project Session question (which directory hosts the "control" Session).
