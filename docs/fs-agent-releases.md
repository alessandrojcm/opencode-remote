# fs agent releases

The public package is `@alessandrojcm/remote-opencode-fs-agent`. Only this workspace
is publishable; the Brain and other product workspaces stay private. A package
version identifies an immutable install. The RPC protocol constant identifies
compatibility, not whether a fix is installed.

## Versioning and CI

1. Add an explicit patch/minor/major Changeset with `mise exec -- pnpm exec changeset`
   when changing shipped agent code, its contract or packaging.
   When changing bundled dependencies, refresh `fs-agent/THIRD_PARTY_NOTICES.md`
   from the installed runtime dependency closure, including Glob's vendored
   dependencies; preserving only the three direct dependency licenses is insufficient.
2. On `main`, `.github/workflows/fs-agent-release.yml` uses Changesets 3 to open a
   release PR. `release:version` generates the changelog, re-pins the private Brain
   to `workspace:<exact-version>`, refreshes the lockfile and runs product verification.
   This does **not** choose a release policy for the Brain itself.
3. Merge the reviewed release PR once its `verify` check passes. On the merge, a
   separate `build` job builds the fs agent for the publish job, which alone gets OIDC
   permissions. It does not re-verify a commit merged from a pull request whose head
   has a successful `verify` check run (branch protection requires one on an
   up-to-date branch). Any other commit on `main` (a direct push, a bypassed or
   failed check) runs the full `pnpm run verify` first. Only the publish job
   has `id-token: write`; the version job has GitHub write permissions but no npm identity.
4. The publish job runs the independent `RemoteOpenCodeFsAgent` Alchemy stack.
   Its Action publishes the packed tarball with npm and confirms registry integrity.
   Identical existing versions are a no-op; different bytes at the same version
   fail and require a version bump. Registry/auth/network errors never count as
   "not published". Nothing here deploys or destroys the Cloudflare gateway.

If Changesets finds nothing to publish on `main`, the workflow still verifies
the published artifact: omitting a changeset cannot silently approve changed
bytes at an existing version.

Normal feature and release-PR verification checks local pin alignment, not registry
availability: an unpublished release candidate must be testable before publication.
The release job checks registry publication **after** publishing. Every future
Brain release job (ticket 73) must run `pnpm run fs-agent:check-published` after
build and before deployment. That command rejects both an unpublished pin and an
artifact that differs from the immutable published version. Do not bypass it to
deploy a release candidate: Sandboxes install the pinned version from the registry
(`SandboxFsAgent`, see the [Brain README](../brain/README.md#fs-agent-install-and-launch)), so a
Brain that pins an unpublished version cannot start its file backend.

The release-PR job uses `GITHUB_TOKEN`, whose events do not trigger other workflows,
so the release PR gets no `pull_request` check. The version script verifies the
resulting tree before creating/updating the PR, and the job then dispatches
`check.yml` on the PR's branch (`workflow_dispatch` is exempt from that rule, and the
job holds `actions: write` for it), so the required `verify` check reports on the
PR's head without manual action. If that check is missing or stale, dispatch it by
hand: `gh workflow run check.yml --ref changeset-release/main`. A GitHub App token
is not provisioned here. Enable **Actions → General → Allow GitHub Actions to create
and approve pull requests** before using the version job.

## One-time npm bootstrap (owner)

This repository is public. npm generates a provenance attestation automatically
when a public package is published through trusted publishing (OIDC) from a public
repository, so CI publications carry provenance without a `--provenance` flag; the
owner's interactive bootstrap publish does not. No `NPM_TOKEN` or registry
credential belongs on a Sandbox.

The package must exist before its trusted publisher can be configured. An initial
interactive publish and npm trust configuration require the owner's npm account:

```sh
mise exec -- npm login
mise exec -- pnpm run fs-agent:publish
mise exec -- npm trust github @alessandrojcm/remote-opencode-fs-agent \
  --repo alessandrojcm/opencode-durable-objects \
  --file fs-agent-release.yml --allow-publish
```

Run the interactive publish from a real terminal. npm's web 2FA approval opens an
`npmjs.com/auth/cli/...` link and needs that terminal's standard input, output and
error streams. CI uses OIDC and remains non-interactive.

Alchemy's renderer wraps and redraws over npm's output, so the printed link is
usually unreadable. On a local macOS session the publish step opens each approval
link in the browser; everywhere it writes the link whole to
`.alchemy/npm-approval-link` (mode 0600, cleared at the start of each publish) for
`cat` from another pane. Approve within about five minutes: npm's approval session
then expires and polling ends in `E404` at `/-/v1/done`. npm may ask more than once;
the publish step waits up to ten minutes in total.

Over SSH, copy the freshly printed approval link into a browser on your own device;
opening it on the remote host is not sufficient. npm trust configuration requires
a separate approval after publication. Links expire, so generate them only when
the owner is ready to approve.

npm can accept a publication before public registry metadata appears. The publish
Action waits up to five minutes for an exact integrity match, retrying only 404
responses with cache bypass. Auth/network/registry errors and mismatched bytes
still fail immediately. The standalone deployment gate remains fail-fast.

Alternatively configure the same identity in the package's npm settings. Select
direct `npm publish` permission (not stage-only); do not configure an environment
name unless the workflow also uses it. npm requires a new trusted publisher's
first successful publication within two days, so configure it when the next
version is ready and verify that first CI publish. After OIDC works, npm recommends
requiring 2FA and disallowing token-based publication. Do not store an npm token in
GitHub merely to avoid this bootstrap.

For inspection without publication:

```sh
mise exec -- pnpm run fs-agent:plan
```

This builds/packs locally and plans one Action; it does not call `npm publish`.
Alchemy state and tarballs stay under ignored `.alchemy/`. A fresh CI state is
safe because the Action checks the registry before publishing. Neither a plan nor
local tests prove npm trust or a successful GitHub run.

If the CLI browser approval repeatedly ends with `E404` at its completion URL,
configure the publisher directly in npm's package settings instead of generating
more approval links. Use GitHub owner `alessandrojcm`, repository
`opencode-durable-objects`, workflow filename `fs-agent-release.yml`, no
environment, and allow direct `npm publish`.

An `ENEEDAUTH` from CI is not enough to identify a bad publisher configuration:
npm also uses it when OIDC acquisition or token exchange fails. The publish job's
failure-only diagnostics report environment-variable presence, npm version,
exchange HTTP statuses and fixed outcome flags. They deliberately exclude token
values, URLs, registry error text and raw npm debug logs. Verify trust with an
actual publish, not `npm whoami`, which does not check OIDC permissions.

## Sources

- [Changesets configuration](https://changesets.dev/guide/config)
- [Changesets CI and permission separation](https://changesets.dev/guide/automating)
- [Alchemy Actions](https://alchemy.run/infrastructure-as-code/action)
- [npm trusted publishers, bootstrap and private-repository limits](https://docs.npmjs.com/trusted-publishers/)
