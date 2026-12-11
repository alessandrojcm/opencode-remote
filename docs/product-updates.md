# Coordinated product updates

Status: recorded proposal; release contract and implementation remain open.
Date: 2026-10-29

> **2026-12-07:** [ADR 0005](adr/0005-stock-opencode-clients-through-cloudflare-one.md) dropped the PWA. Browser build activation, service-worker refresh and ticket 55 no longer apply; read the release unit as the Brain server/plugins and the relay Worker.

This records the direction from the [OpenCode updater research](../.scratch/remote-opencode/research/opencode-auto-update.md).
The update unit is a tested product release: Brain server/plugins, their pinned
OpenCode and fs-agent versions, and compatible Worker/PWA builds. OpenCode's CLI
updater is not an updater for our embedded Brain.

## Ownership and open decisions

- [28 — Brain release contract](../.scratch/remote-opencode/issues/28-brain-release-contract.md)
  settles artifact authentication, retention, safe activation, migration limits
  and emergency recovery. This document does not close that decision ticket.
- [47 — Release pipeline and emergency rollback](../.scratch/remote-opencode/issues/47-release-pipeline-and-emergency-rollback.md)
  owns CI delivery, staging, deployment locking, admission/drain, plugin reload or
  server replacement, active-release metadata and out-of-band recovery.
- [55 — Product update detection and safe PWA activation](../.scratch/remote-opencode/issues/55-product-update-detection-and-safe-pwa-activation.md)
  owns browser update detection, compatibility feedback and safe refresh. It
  consumes the release identity/compatibility contract from 28/47 rather than
  introducing another deployment path.

The recommended first transport is CI delivering verified artifacts through
authenticated Sprites exec. A fixed deployment/recovery command must work without
the embedded server or its plugin loader being healthy. Exact credentials,
retention count, drain rules and migration recovery remain decisions for ticket 28.

## What carries over from OpenCode

OpenCode V2 separates checking, installing and activating updates. Its CLI checks
at startup and every ten minutes while running, defaults to notification, and
can automatically install when configured. Installation changes files on disk;
it does not restart the running server. Local managed-service replacement and
browser build activation are separate mechanisms. These are source findings, not
an uninterrupted-update guarantee. See the [pinned-source research](../.scratch/remote-opencode/research/opencode-auto-update.md).

Use that separation for product releases. Keep OpenCode upgrades pinned, audited
and coordinated with the client and Effect versions; an independently updated
TUI or npm dependency does not constitute a Brain release. See the
[internals audit](../brain/README.md#opencode-internals-audit) and
[deployment client boundary](../tooling/deploy/README.md#connect-over-ssh).

## Proposed release sequence

1. Build, typecheck and test a reviewed product release. When the OpenCode pin
   changes, re-check the routed internal seams and relevant live boundaries.
2. Require the matching fs-agent artifact to be published and immutable before
   Brain deployment, using the [publication gate](fs-agent-releases.md#versioning-and-ci).
3. Under one deployment lock, stage verified Brain artifacts and dependencies in
   an immutable release directory. Retain the current release until activation
   succeeds. Verify bytes against an authenticated expected digest.
4. Gate new work and reach the agreed safe activation point. Prefer deferring a
   server restart until active turns finish; explicit interruption is a separate
   User choice. Define permission/question waits, lifecycle work, push/OAuth
   holds and terminal/background processes before calling this a drain contract.
5. Hot-reload compatible plugin-only changes, or switch the server release and
   restart its Service. Verify the intended release and plugin generations are
   actually active, including routed Sandbox operations, before proceeding.
6. Deploy Worker/PWA together after the Brain, retaining the existing one-release
   additive RPC compatibility window.
7. Let old browser clients detect the available compatible build and refresh
   without losing unsent input. A browser refresh does not interrupt a Brain turn.

The [deployment bootstrap](../tooling/deploy/README.md) already demonstrates release
directories, archive verification and an active symlink switch. It is not the
production pipeline: concurrent applies are unsupported, active turns must be
avoided, and retained code is not a migration rollback guarantee.

## Release identity and browser activation

A product release needs an identity distinct from the upstream OpenCode version.
Record its release ID/content digest, source revision, OpenCode pin, Brain host
interface version, fs-agent pin and supported RPC/client compatibility. Keep the
existing OpenCode-version check; it cannot detect product/plugin patches built
against the same upstream release.

Distinguish staged/installed code from the active release. A failed plugin load
can retain an older working generation, so a healthy endpoint or files on disk
alone do not establish that the candidate became active.

The PWA currently has a versioned public-shell cache and an OpenCode-version
warning, not a coordinated refresh flow. Ticket 55 must account for a waiting
service worker, multiple tabs and clients older than the compatibility window.
Deferring refresh while there is unsent input is acceptable; losing it silently
is not. Any draft persistence needs an explicit storage/privacy decision rather
than silently adding private Session data to browser storage. Keep API/auth data
out of shell caches. See the [current PWA boundaries](../pwa/README.md).

## Recovery and sleep boundaries

Recover through restricted Sprites exec independently of the broken Brain.
Retain a known recovery entrypoint and known-good release identity. Repointing
code is permitted only when the retained code is compatible with current state.
An incompatible migration needs its own recovery procedure; an optional backup
must not be assumed available. Restoring a Brain Sprite checkpoint to downgrade
code would roll back live Session state and is outside this update mechanism.

Restart continuity and remote-command cleanup are best effort, not exactly-once
side effects or zero downtime. Apply the [existing cleanup limits](../brain/README.md#brain-plugins-holds-and-crash-cleanup)
when specifying activation tests.

Prefer CI-triggered delivery over a permanently awake updater. A bounded release
hold, when needed, goes through `BrainHost`/`TaskHolds`; no polling heartbeat holds
the Brain awake between checks. A future pull-based channel manifest can reuse
the same activation/recovery path, but authentication, private-artifact access,
replay/downgrade policy and User controls need agreement first. Self-hosted
distribution and an autonomous polling daemon are not part of these tickets.

## Required failure evidence

Ticket 47 covers interrupted or concurrent staging, invalid artifacts, an
unpublished fs-agent pin, work racing activation, rejected/failing plugins,
broken server startup, migration-incompatible rollback and out-of-band recovery.
Ticket 55 covers old and multi-tab browser clients, unsent input, failed/mixed
shell installation and refresh across a Brain-first release. Neither the research
nor this proposal establishes that these cases already pass.
