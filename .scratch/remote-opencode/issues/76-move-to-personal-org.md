# Move the deployment into the personal Fly org

Type: task
Status: claimed
Blocked by: None
Branch: `sprites-2-personal-org` (the `fly sprites` move and the org switch, one PR)

## Why

Sprites 2 is GA (2026-12) and an admin can turn it on for an existing org. The User wants one org,
`personal`, rather than the separate beta org `alessandro-cuppari-sprites-2`, which holds
`brain-main`, `sbx-template`, the Project Sandbox `sbx-opencode-remote-fa5436` and the relay app
`remote-opencode-relay`.

## What does not move by itself

- Sprites can't move between orgs. `brain-main` is recreated, with a new private URL and password.
- Org tokens are per org: a new root token (`SPRITES2_TOKEN`/`SPRITES2_ROOT_TOKEN`) and a new
  `FLY_API_TOKEN`. The new root token can't revoke the old org's child tokens; deleting the old org
  does.
- Changing the relay App's `orgSlug` makes Alchemy replace it, deleting first. Its Tailscale state
  is on the old App's volume, so the new Machine joins as a new node.
- The `sprite` CLI can't reach a Sprites 2 org. `fly-sprites-cli` moves the host actions, `pair` and
  CI to `fly sprites` (flyctl ≥ 0.5.34); merge it first, since it works against the beta org too.

## What is copied (inventory of 2026-12-17)

| State                                                                 | Plan                                                                                     |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Sessions: `~/.local/share/remote-opencode/opencode/opencode.db` (6.4 MB) | `sqlite3 .backup` with the Service stopped; `credential` rows deleted from the copy       |
| `session-retro.db` (0.3 MB)                                           | `sqlite3 .backup`, copied                                                                 |
| Provider logins (`credential` table)                                  | `opencode auth export` → `auth import`, never in the DB copy (deployment README)          |
| Project record (`projects.json`, `project-routes.json`, `sandbox-ssh`) | Not copied: tied to the old Sandbox. Create the Project again at the same directory        |
| Sandbox working copy                                                  | Nothing to copy: every commit is merged upstream; only a regenerated GitButler skill is dirty |
| `repos/` (251 MB), `shell/`, logs, cache                              | Not copied: regenerated                                                                   |
| Config, password, Brain token, `/srv/brain`                           | Not copied: the stack and the agents-config sync recreate them                            |

Both Brains run the same pinned OpenCode, so the DB needs no migration.

## Runbook

**1. The User prepares `personal`.** Merge `fly-sprites-cli` (with #62) as usual; CI then deploys to
the beta org through `fly sprites`, which proves that path. Turn on Sprites 2 for `personal`
(Settings → Sprites; permanent `fm2_` token format). Create a Sprites root token for `personal` and
an org token (`fly tokens create org -o personal`). Don't store either yet.

**2. Freeze CI.** `gh workflow disable deploy-brain.yml`, so no push deploys mid-move.

**3. Capture from the old Brain** (old root token, still `SPRITES2_TOKEN`).

- `opencode auth export --server http://127.0.0.1:4096` on the Brain (password from
  `~/.config/remote-opencode/brain-password`), into a 0600 file in the operator's scratch directory;
  pick the provider entries to keep, never MCP credentials.
- `sprite-env services stop http`, then `sqlite3 … ".backup /tmp/move/opencode.db"`, the same for
  `session-retro.db`, and `DELETE FROM credential; VACUUM;` on the opencode.db copy.
- `fly sprites file pull` both copies. Leave the old Brain stopped.

**4. Switch credentials.** Keychain `SPRITES2_TOKEN` := the `personal` root token;
`sprites-admin` secrets `SPRITES2_ROOT_TOKEN` and `FLY_API_TOKEN` := the `personal` ones. Check
`fly sprites list` sees `personal`'s (empty) list.

**5. Retire the old deployment's state.**

- The User removes the relay's node (`opencode`) in the Tailscale admin console, so the new node
  gets the same hostname (the pairing redirect targets it).
- `fly apps destroy remote-opencode-relay` with the User's Fly login (it reaches both orgs).
- `alchemy state ls RemoteOpenCode/production`, then `alchemy state delete` the Brain resources
  (Sprite, tokens, setup, host setup, sync, release, template preparation) and the relay's App,
  Secrets and Machine. The Cloudflare resources (pairing redirect, state store) stay.

**6. Deploy from `sprites-2-personal-org`.** `infra:plan`, review that it creates the Brain and relay
in `personal` and leaves Cloudflare alone, then `infra:deploy`.

**7. Restore onto the new Brain.** Stop `http`; push the two DB copies into
`~/.local/share/remote-opencode/opencode/` (owned by `sprite`, no `-wal`/`-shm`); start `http`; pipe
the auth export into `opencode auth import --server http://127.0.0.1:4096` through
`fly sprites exec --stdin`; delete the local export. Create the Project again at
`/projects/alessandrojcm/opencode-remote` (new Sandbox from the template). Check that old
Sessions list and open, and that providers answer a turn.

**8. Re-pair clients** (`pnpm run pair` or `opencode.alessandrojcm.dev`): the password is new.

**9. Land it.** Update `infra/README.md`'s current deployment state, merge
`sprites-2-personal-org`, `gh workflow enable deploy-brain.yml`; the first CI run should plan no
changes.

**10. After a few days of use**, the User deletes the org `alessandro-cuppari-sprites-2` from the
dashboard, which destroys its Sprites, checkpoints and tokens.

## Progress (2026-12-17)

- `fly-sprites-cli` was not merged separately: merging it alone would let CI deploy the old org
  constant with the new tokens. It ships in this PR, and CI applies step 6 on merge.
- Step 2: Deploy workflow disabled, then re-enabled when the PR was opened, so the merge deploys.
- Step 3: the old Brain's `http` Service is stopped. `services stop` leaves `desired_state: running`,
  so the old relay Machine was stopped too, cutting off clients. The copies (opencode.db without
  credentials, session-retro.db, `~/.claude` without cache) are on the operator's Mac and in the old
  Brain's `/tmp/move`; the auth export has the OpenCode (OAuth), OpenCode Go and Claude Agent
  entries. Claude Agent's secret is the Claude CLI's `~/.claude/.credentials.json`, not OpenCode's.
- Step 4: new `personal` root token in fnox `SPRITES2_TOKEN` and `SPRITES2_ROOT_TOKEN`; Fly org
  token `remote-opencode-deploy` in `FLY_API_TOKEN` and keychain `fnox/FLY_API_TOKEN_PERSONAL`; the
  old root token kept as keychain `fnox/SPRITES2_TOKEN_BETA_ORG` until the old org is deleted.
- Step 5: Tailscale node `opencode` removed, old relay app destroyed, the 12 old Brain and relay
  records deleted from state. `BrainPassword` was kept, so the new Brain reuses the password.
- Step 6 plan (local, with the last relay image): 10 creates in `personal`, `PairRedirect` and
  `BrainPassword` noop.
- Still to do after the merge's deploy: steps 7 to 10.

## Progress (2026-12-18)

- #63's CI deploy created `brain-main` (`https://brain-main-xmsi.sprites.app`) and the relay in the
  personal org; the relay rejoined the tailnet as `opencode`.
- Step 7: the DBs, `~/.claude` and the three logins were restored; `blueprints/base.kdl`, Brain-owned
  and not synced, was copied too. Project creation then failed at `transport`: the released API
  answers `circuit_open: null`, which the generated client rejected. #64 patches the spec.
- The restored sessions pointed at the old Sandbox's folders, so the User chose a clean Brain: the
  DBs and Project records were moved to `~/move-restored-20261218132442`, the logins re-imported, and
  the failed fork `sbx-opencode-remote-f884f2` destroyed. Projects are created afresh from the app.
- #64's deploy failed on the relay: the org's apps report the slug `alessandro-cuppari`, not the
  `personal` alias the stack declared, so Alchemy planned a delete-first replacement of the App,
  which the attached volume refused, leaving the record `replacing`. The stack now declares
  `alessandro-cuppari`; the record was deleted and a local `alchemy deploy --adopt` took the App
  back (Machine updated in place, same node); a plan afterwards showed no changes.
- `sprite-env services stop` inside an exec is deferred until the exec ends (deploy README).
- Left: step 8 (clients), and step 10, deleting `alessandro-cuppari-sprites-2` (the User), after which
  keychain `fnox/SPRITES2_TOKEN_BETA_ORG` can go.
