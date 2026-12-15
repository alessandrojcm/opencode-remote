# Base image

The container image of the Brain and Sandbox Sprites on Sprites 2 (ticket
[71](../../.scratch/remote-opencode/issues/71-base-image.md)). Sprites 2 creates a Sprite from an
image with `config.image_url`; the image is fixed at creation, so a new image means a new Sprite.

## What it holds

Only slow-moving tools. Everything else is installed at deploy or provision time.

| In the image                                                                                                                                                                                                                                                                                                  | Not in the image (and where it comes from)                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Ubuntu 26.04 LTS, pinned by digest                                                                                                                                                                                                                                                                            | OpenCode, the Brain runtime (Brain deploy)                                                       |
| User `sprite` (uid 1000, home `/home/sprite`, passwordless sudo), `USER sprite`, `HOME` set                                                                                                                                                                                                                   | The fs agent (template build, at the Brain's pin)                                                |
| apt: `sudo ca-certificates curl gnupg git git-lfs openssh-server openssh-client rsync ripgrep fd-find jq xz-utils unzip build-essential python3 procps util-linux iproute2 less locales tzdata sqlite3 dbus gnome-keyring` (D-Bus + secret service for GitButler's persisted forge token); `en_US.UTF-8`, UTC | sshd config, keys and host keys (`infraSetup`, per Sprite; the image deletes Ubuntu's host keys) |
| mise 2026.10.13 at `/usr/local/bin/mise`, with `/etc/mise/config.toml` ([`mise.toml`](mise.toml)) pre-installed and shimmed at `/usr/local/share/mise/shims`                                                                                                                                                  | Rex Server (template build; its terms don't grant redistribution)                                |
| GitButler CLI 0.22.3 in `~/.local/bin`                                                                                                                                                                                                                                                                        | The User's agents-config and personal tools                                                      |

Why 26.04 and not 24.04: the Sandbox sshd config sets `PerSourcePenalties no`, which OpenSSH 9.8
introduced. Ubuntu 24.04 ships 9.6 and refuses the config (found live). 26.04 ships 10.2.

`/usr/local/share/mise/shims` is the path the Sandbox transport already puts on `PATH` for the
stock Sprites image, so nothing in the Brain changed. mise's data lives in sprite's default mise
directory (`~/.local/share/mise`, linked from `/usr/local/share/mise`), so `sprite` can install
more tools.

Sprites exec runs commands as the image's user but doesn't set `HOME` or `LANG`, so the image sets
`HOME`, `USER` and `LOGNAME`. `/.sprite/bin` is injected by the platform as usual.

[`check.sh`](check.sh) checks the user, sudo, sshd's version, that no host keys are baked in, and
every pinned tool's version. The build runs it as its last step; run it on a new Sprite with
`/usr/local/lib/remote-opencode/check-base-image.sh`. `tooling/test/base-image-workflow.test.ts`
keeps `check.sh` aligned with `mise.toml` and the repository's own pins.

Size: about 480 MB compressed, 1.3 GB unpacked (node 230 MB, bun 100 MB, fnox 80 MB).

## CI and the pin

[`.github/workflows/base-image.yml`](../../.github/workflows/base-image.yml) builds
`linux/amd64` for pull requests that touch `images/base/` (build only, nothing pushed). On `main`
(and on a dispatch from `main`) it also pushes `ghcr.io/alessandrojcm/remote-opencode-base:sha-<12
hex>` and writes the pinned reference, `…:sha-<…>@sha256:<digest>`, to the run summary and a
notice.

The only pin is `BaseImage.ref` in
[`contracts/src/base-image.ts`](../../contracts/src/base-image.ts). While it is `null`, Sprites
are created from the stock Sprites image, as before. To bump it:

1. Merge the image change; wait for `Base image` on `main`.
2. Copy the reference from the run summary into `ref`, in a small pull request.
3. `pnpm run verify` checks the reference's shape (explicit tag, digest, this repository).

Nothing commits the pin automatically. A new pin applies only to Sprites created afterwards: see
[the template and Brain moves](../../infra/README.md#base-image).

### Making the package public (one time)

GHCR creates the package private on its first push, and Sprites pulls without credentials. After
the first `main` build: GitHub → your profile → **Packages** → `remote-opencode-base` → **Package
settings** → **Change visibility** → **Public**. (A package linked to a private repository can
still be public.)

## Local builds

```sh
docker buildx build --platform linux/amd64 -t remote-opencode-base:local images/base
```

CI is the source of truth. On an Apple-silicon Mac, colima's qemu-user can't run 26.04's GNU tar
(`Cannot mkdir: Function not implemented`), so the mise step fails there. Build natively on amd64
instead, for example on a disposable Sprite with `buildah bud --storage-driver vfs --isolation
chroot` (how ticket 71's live check built it).
