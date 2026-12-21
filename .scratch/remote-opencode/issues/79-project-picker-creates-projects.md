# Create Projects from the app's project picker

Type: task
Status: open
Blocked by: 77, 78
Spec: [57, Project creation](57-brain-operations-as-agent-tools.md#project-creation-grilled-2026-12-15-on-the-brain-resumed-2026-12-18), [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md)

## Goal

In the stock OpenCode apps (web, desktop and mobile), the "Open project" picker shows the User's
GitHub repositories as folders under `/projects/<owner>/<repo>`. Opening a repository that has no
Project creates the Project and opens it.

## Why

- **No client can create a Project today.** The lifecycle RPC is only registered for `/srv/brain`,
  and no client calls it.
- **The server can intercept the picker.** OpenCode has no plugin hook for the picker, but the
  picker fills itself from the server's `file.list` and `file.find`. The Brain already reroutes
  those by path (ADR 0004, `brain/src/routing/routed-fs.ts`).
- **What the OpenCode 2.5.0 app source shows:**
  - the picker starts in the server's default directory, which on the Brain is the release folder;
  - it lists a few child folders in the background on its own;
  - picking a folder fires `file.list(".")` and `location.get` without waiting for them, and
    ignores their errors;
  - the app then retries `location.get` 3 times on network errors, and if that fails shows "Failed
    to reload <project>";
  - every request times out after 60 s;
  - a Project's directory must exist when it is first used, or the server answers 404.
- **The mobile app has the same kind of picker**, according to the User. Its source isn't public.

## Approach

- **Where the picker opens:** the Brain's default directory becomes `/projects`.
- **Listing:**
  - `/projects` lists owners;
  - `/projects/<owner>` lists that owner's repositories from [77](77-github-repositories-through-sprites-2-connector.md),
    together with existing Projects;
  - a repository without a Project lists as an empty folder;
  - listing never creates anything.
- **Search:** `file.find` under `/projects` matches repository names.
- **Creating on open:**
  - The first request that uses `/projects/<owner>/<repo>` as its project directory, when that
    repository has no Project, starts a create and waits up to 45 s for the route
    ([78](78-route-after-checkout.md)).
  - Several requests opening the same repository wait on the one create.
  - If the create is still running after 45 s, the request answers "still building", and reopening
    waits on the same create.
- **A failed create:** reopening destroys the failed Sandbox, drops the Project record and creates
  the Project again.
- **Private or unknown repositories:** opening the path fails at once, and no Sprite is created.
- **No confirmation:** opening a folder creates its Sandbox without asking. Removing a Project
  stays in [38](38-safe-reset-and-removal.md).

## Acceptance criteria

On `brain-main`, from the web app and the phone:

- The picker opens at `/projects` and shows owners and their public repositories.
- Browsing and searching create no Sprite: `fly sprites list` is unchanged afterwards.
- Opening a public repository without a Project gives a working Session in about 15 s.
- After a deliberately failed create, reopening the repository creates the Project.
- Opening a private repository's path shows an error and creates nothing.

## Out of scope

- Private repositories ([80](80-sandbox-git-access.md)).
- Removal ([38](38-safe-reset-and-removal.md)).
- Agent tools for creating Projects.
- Anything TUI-specific: `--dir /projects/<owner>/<repo>` takes the same path.
