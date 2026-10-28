# fs agent releases

Only `@alessandrojcm/remote-opencode-fs-agent` is public. Add a changeset for a
change to its shipped code, contract or packaging:

```sh
mise exec -- pnpm exec changeset
```

Choose patch for compatible fixes, minor for compatible additions and major for
breaking changes. The numeric RPC protocol version is a separate compatibility
check, not the install identity; bump it when the wire contract breaks.

On `main`, CI creates a release PR with the version, changelog, exact Brain pin
and lockfile update. Merging that PR publishes via the isolated Alchemy release
stack. See [release setup](../docs/fs-agent-releases.md) for npm bootstrap and OIDC.
