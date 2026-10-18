# Cloudflare infrastructure

Alchemy is pinned at the workspace root (`2.0.0-beta.83`). Its Node platform
dependency is pinned alongside Effect. Use the local CLI:

```sh
mise exec -- pnpm exec alchemy --help
```

Ticket 33 owns the actual stack: Worker, static assets, domain, Access and secrets.
Ticket 26 does not create a deployable stack or provision resources. Sprites are
runtime infrastructure and must not be managed by Alchemy.
