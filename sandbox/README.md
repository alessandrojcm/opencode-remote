# Sandbox

`@remote-opencode/sandbox` gives OpenCode plugins explicit file and process access on the
machine that holds a Project directory:

```ts
import { sandbox } from "@remote-opencode/sandbox";

const box = sandbox(ctx.location.directory);
await box.readText("package.json");
await box.run(["git", "rev-parse", "HEAD"]);
```

`sandbox(directory)` returns `{ remote, host, directory, read, readText, write, list, stat,
exec, run }`. Relative paths and the default cwd resolve against `directory`; errors carry node's
errno `code`; a missing command or cwd exits 127; a string command runs as `sh -c`.

This package is the local implementation (`remote: false`, plain `node:fs` and
`child_process`), so a plugin written against it runs unchanged under stock OpenCode. On the
Brain the same specifier resolves to the routed implementation in `brain/src/sandbox-module.ts`,
where a Project path is on its Sandbox (`remote: true`) and other paths stay local.

`test/contract.ts` is the shared behaviour contract; the Brain runs it against its routed
backend, installed by the `SandboxModuleLive` Layer and reached through the module's own
`sandbox()` export. Run `mise exec -- pnpm --filter @remote-opencode/sandbox test`.
