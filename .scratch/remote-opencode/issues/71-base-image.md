# A base container image for the Brain and Sandbox Sprites

Type: task
Status: open (merged code; the first pin, the GHCR visibility switch and the Brain move are the
User's)
Blocked by: None
Spec: [§8](../spec.md#8-security-stack-and-releases)

## Outcome

Brain and Sandbox Sprites on Sprites 2 can start from our own image instead of the stock Sprites
image, with the slow-moving tools already in it. The Sandbox template is created from the image,
and Sandboxes are still forks of the template. Template builds on the image install only Rex and
the fs agent (~8 s instead of minutes of apt and mise downloads).

## Design

Decisions the User made: the image holds only slow-moving things; it is public on GHCR, built in
CI and pinned by digest; no personal TUI tools; the template is created from it.

- **Image** (`images/base/`, [README](../../../images/base/README.md)): Ubuntu 26.04 LTS by
  digest; user `sprite` (uid 1000, passwordless sudo, `HOME=/home/sprite`); the listed apt tools;
  system mise 2026.10.13 with `/etc/mise/config.toml` pinning node 26.12.0, pnpm 12.14.0, fnox
  1.40.0, ast-grep 0.51.0, uv 0.13.13, bun 1.4.5, gh 2.106.1 and `npm:@sentry/dotagents` 3.5.0,
  installed and shimmed at `/usr/local/share/mise/shims` (the path the transport already uses);
  GitButler 0.22.3. No sshd host keys, no Rex, no Tailscale. ~480 MB compressed, 1.3 GB unpacked.
- **Deviation: 26.04, not 24.04.** The Sandbox sshd config needs `PerSourcePenalties no` (OpenSSH
  9.8+; ticket 53). 24.04's OpenSSH 9.6 refused the config on the first live run; 26.04 ships 10.2.
- **Sprites exec sets no `HOME`** on a custom image (found live: `HOME: unbound variable`), and its
  own `LANG`. The image sets `HOME`, `USER` and `LOGNAME`.
- **CI** (`.github/workflows/base-image.yml`): PRs touching `images/base/` build `linux/amd64`
  only. Pushes to `main` (and dispatches from `main`) push `ghcr.io/alessandrojcm/remote-opencode-base:sha-<12>`
  and record `…@sha256:<digest>` in the run summary. `packages: write` is job-scoped; login and push
  are gated on a non-PR `main` run. `tooling/test/base-image-workflow.test.ts` gates it.
- **Pin**: `BaseImage.ref` in `contracts/src/base-image.ts`, `null` until the first `main` build.
  Bumped by hand in a small PR from the run summary; nothing auto-commits. `null` keeps today's
  stock-image behaviour.
- **Sprites API**: the refreshed `beta-2026-12-01` spec has `image_url`, `image_auth`,
  `image_visibility` and `init` in `SpriteConfig`, so no patch was needed. `SpritesSdk.create`
  takes `{ image }`; `SpriteInfo.image` reads it back.
- **Who creates what**: only the root token can label Sprites, so `tooling/sprites-tokens.ts
  setup` creates the template from the pin (and reports, never replaces, a template on another
  image), and the new `sprites-tokens.ts create <name> <label>` creates dogfood hosts (the `sprite`
  CLI can't choose an image). The Brain still only forks.
- **Provisioner**: `templateSetup` and `infraSetup` keep their idempotent `command -v` checks, so an
  old stock-image template still works; `BASE_SETUP` reuses the image's mise instead of
  downloading one. Ticket 66's fork flow and host-key regeneration are unchanged. Any change to
  `templateSetup` names a new checkpoint, so the next creation rebuilds the template.
- **`setup-host.sh`**: no longer installs the `sprite` CLI on the Brain; the rest stays for
  stock-image hosts.

## Rex

**Decision: not baked in; installed by the template build.** Superlogical says Rex "is free and
always will be" and self-hostable, but publishes no license or terms granting redistribution: the
.deb has no copyright file, and no terms page exists (`/terms`, `/legal` 404). With that unclear,
the public image doesn't carry it. `templateSetup` installs Superlogical's own `rex_1.0.1_amd64.deb`
from its apt pool, checked against a pinned SHA-256 (`REX` in `provisioner.ts`), so it also gets
the `xterm-rex` terminfo and the ssh `TERM` fallback. The package's postinst enables nothing and
the install starts nothing; `/var/lib/rex` stays empty and no `~/.local/state/rex` exists in the
template, so forks share no Rex identity. No Tailscale anywhere. The Brain Sprite doesn't get Rex.

**Probe (disposable Sprite from the image, 2026-12-10):**

- **SSH works, primary path.** Rex for Mac's bundled CLI (1.0.1) connected with
  `rex -S ssh://<sprite>--default--<org>@sprites.dev`. Native SSH lands as `sprite` with
  `/usr/bin/rex` on PATH, and the first connection autostarted a personal server (socket at
  `~/.local/state/rex/run/server.sock`; no `/run/user` and no systemd). In Rex for Mac: **Add Remote
  Host…** → `ssh://<sprite>--default--alessandro-cuppari-sprites-2@sprites.dev`. The Mac's ssh key
  must first be approved for the org once (`ssh alessandro-cuppari-sprites-2@sprites.dev`, browser
  code); the probe used a self-signed certificate over a scoped child token instead, then revoked it.
  A cold first connect took ~8 s and once exceeded Rex's 10 s default (`--timeout`).
- **An open Rex connection holds the Sprite awake** (status `running` after 100 s of `rex events`).
  With no connection it warm-stops ~30 s later, as background processes don't hold it.
- **A new connection wakes it**: `rex ls` against a warm Sprite answered in 2.4 s.
- **Sessions don't survive sleep.** A Rex session's command stopped when the Sprite warm-stopped
  and didn't resume on wake; Rex listed the session again (session restore) but its process was gone.
  Also `/etc/machine-id` is rewritten at boot, so Rex's machine claim (`machine-owner`) no longer
  matches after a wake. Long-running work in Rex on a Sprite needs the Sprite held (keep-awake or
  `auto_idle: suspend`); not done here.
- **Fallback, not set up:** `rex server start --tailscale` (built-in Tailscale) needs a Tailscale
  login by the User, and its state must never be in the template.

## Live verification (Sprites 2 org, disposable Sprites, all destroyed)

GHCR push needs the User's credentials (the local `gh` token has no `write:packages`), so the image
was built natively on a disposable Sprite (buildah) and pushed to an anonymous, self-expiring
`ttl.sh` tag. From that image:

- create (first pull) 28–31 s; `check-base-image.sh`: user `sprite`, `HOME`, sudo, every version
  above, `/.sprite/bin` injected;
- `templateSetup` at the Brain's fs agent pin 0.3.1: exit 0 in 7.8 s; fs agent 0.3.1; Rex 1.0.1;
  no host keys, no Rex state or process;
- checkpoint 0.7 s, fork 1.4–2.3 s, fork's first exec 1.7 s;
- on the fork, `infraSetup` exit 0; sshd under the provisioner's config listening on 2222
  (OpenSSH 10.2), its host key the one reported, owned by the fork's hostname.

## Manual steps for the User

1. After merge, let `Base image` run on `main`, then make the GHCR package public (Packages →
   `remote-opencode-base` → Package settings → Change visibility → Public).
2. Copy the run summary's reference into `BaseImage.ref` in a small PR.
3. Recreate `sbx-template` from the pin ([infra](../../../infra/README.md#base-image)).
4. Decide on the Brain move for `brain-dogfood`/`sbx-dogfood` (same section). Not done here.

### 2026-12-12: template moved to the pin

Manual step 3 done. `sbx-template` (stock `ghcr.io/superfly/s2-default`, created 2026-12-09, no
Sandboxes forked from it) was destroyed and recreated by `sprites-tokens.ts setup` from
`sha-700f6a37f9f1@sha256:2ed8e586…`; the API reads that image back with the Sandbox label, and a
second `setup` reported nothing to do. The image pulls anonymously from GHCR (step 1). `brain-main`
was already created from the pin by the stack (step 4). The template is built and checkpointed on
the first Project creation.
