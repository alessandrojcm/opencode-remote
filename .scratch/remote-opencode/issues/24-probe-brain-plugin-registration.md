# Probe Brain plugin registration on the seams server

Type: task
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md#answer). Our server registers the Brain plugins through `SdkPlugins.register`, guards the `brain.*` IDs against config `remove`s in its `ConfigPluginSource` wrapper, and hot-reloads them. All of that was read in OpenCode's source (`packages/core/src/plugin/sdk.ts`, `supervisor.ts:39-44` and `151-161`, `internal.ts:272-274`) and never run. Test it on the seams server (`spike/path-routed-seams`, `sprite/seams/server.ts`) at its pinned release, with two throwaway Brain plugins: a `brain.probe` that has an RPC method and a tool, and a minimal `brain.task`.

1. **Reach:** after `register` at boot, the plugins are active at `/srv/brain`, at `~/.config/opencode`, and at a Project Location booted for the first time (`/api/plugin` at each). Check that `/srv/brain` boots at startup with no Project present.
2. **RPC:** `POST /api/rpc/brain.probe/<method>` with `x-opencode-directory: /srv/brain` works before any Project exists, and a Project-scoped call that passes the Project as an argument works too.
3. **Guard:** with `"plugins": ["-*"]`, then `["-brain.probe"]`, then `["-brain.*"]`, first in a Project's `.opencode/opencode.json` and then in the global config, `brain.probe` is removed without the guard and stays active with it. A non-guarded `brain.reset-tool` is still removable with the guard on.
4. **Hot reload:** re-import a changed `brain.probe` with a cache-busting URL and `register` it again. Every booted Location picks up the new version, and a broken version keeps the old one running.
5. **Mid-turn reload of `brain.task`:** reload it during a long turn. The new instance finds the busy Session when it starts and re-acquires the Task before the old one releases it, so the Sprite stays `running` throughout (poll its state from outside the Sprite, as ticket 09 did).

Outcome: each item confirmed or corrected, with any change to the design in [ticket 16's Answer](16-brain-plugin-placement.md#answer).
