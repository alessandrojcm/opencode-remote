import { Context, Effect, Layer, Ref, Schema, Stream } from "effect";
import { SandboxFsAgent } from "../files/sandbox-fs-agent.ts";
import { SandboxTransports } from "../routing/transport.ts";

/** Product base setup failed on a Sandbox: fatal, the Project is not usable. Credential-safe. */
export class BaseSetupError extends Schema.TaggedError<BaseSetupError>()("BaseSetupError", {
  sandbox: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** The fnox release Sandboxes run: the repository's own pin (`mise.toml`). */
export const FNOX_VERSION = "1.40.0";

/** Where base setup installs the fnox Lua provider; Projects reference this path. */
export const CONNECTOR_PROVIDER_PATH = "~/.local/share/remote-opencode/fnox/sprites-connector.lua";

/**
 * The fnox Lua provider for live-service Secrets behind a Sprites Connector. It sends no
 * Authorization header: the gateway identifies the calling Sprite and attaches the Connector's
 * own credential, so no provider token is ever on the Sandbox. Errors name only the HTTP status.
 *
 * A Project opts in from its own `fnox.toml`, under an explicit profile:
 *
 * ```toml
 * [profiles.live.providers.doppler]
 * type = "lua"
 * plugin = "~/.local/share/remote-opencode/fnox/sprites-connector.lua"
 * options = { gateway = "https://api.sprites.dev/v1/gateway/doppler/<connection>", project = "app", config = "prd" }
 * ```
 */
export const CONNECTOR_PROVIDER = `-- remote-opencode: fnox provider for Doppler through a Sprites Connector.
local http = require("fnox.http")
local json = require("fnox.json")

return {
  get = function(ctx, ref)
    local resp = http.get(ctx.options.gateway .. "/v3/configs/config/secret", {
      query = { project = ctx.options.project, config = ctx.options.config, name = ref },
      headers = { Accept = "application/json" },
    })
    if resp.status == 404 then return nil end
    if not resp.ok then error("Secrets Connector returned HTTP " .. resp.status) end
    local body = json.decode(resp.body)
    if type(body) ~= "table" or type(body.value) ~= "table" then
      error("Secrets Connector returned an unexpected response")
    end
    return body.value.computed
  end,
}
`;

const PROFILE_BEGIN = "# >>> remote-opencode fnox >>>";
const PROFILE_END = "# <<< remote-opencode fnox <<<";

/**
 * The managed region of `~/.bash_profile`, which interactive login shells (the routed
 * terminal's `"$SHELL" -l`) read. fnox loads the Project/profile environment at each prompt;
 * a failed lookup never stops the shell, so Secret-free repair stays possible. Noninteractive
 * commands are not activated: they use `fnox exec` explicitly.
 */
export const PROFILE_REGION = [
  PROFILE_BEGIN,
  'export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"',
  "if [[ $- == *i* ]] && command -v fnox >/dev/null 2>&1; then",
  '  export FNOX_DAEMON="${FNOX_DAEMON:-off}"',
  '  eval "$(fnox activate bash 2>/dev/null)" || true',
  "fi",
  PROFILE_END,
].join("\n");

/**
 * fnox at the exact pin, the Connector provider and login-shell activation. A base-image Sandbox
 * (`images/base/`) already has mise and this fnox, so nothing is downloaded; an older one gets
 * mise through its signature-verified installer, as the deployment hosts do. Idempotent; it
 * preserves every other line of the shell profile, and a new `.bash_profile` keeps reading what
 * bash read before it.
 */
export const BASE_SETUP = [
  "set -eu",
  `version=${FNOX_VERSION}`,
  'bin="$HOME/.local/bin"',
  'mkdir -p "$bin"',
  'if [ "$("$bin/fnox" --version 2>/dev/null || true)" != "fnox $version" ]; then',
  "  work=$(mktemp -d); trap 'rm -rf \"$work\"' EXIT",
  // The base image's system mise, else one in ~/.local/bin (installed when missing).
  '  mise=$(command -v mise 2>/dev/null || printf %s "$bin/mise")',
  '  if [ ! -x "$mise" ]; then',
  "    gpg --batch --keyserver hkps://keys.openpgp.org --recv-keys 24853EC9F655CE80B48E6C3A8B81C9D17413A06D >&2",
  "    curl --fail --silent --location --proto '=https' --tlsv1.2 --retry 3 --output \"$work/install.sh.sig\" https://mise.jdx.dev/install.sh.sig",
  '    gpg --batch --output "$work/install.sh" --decrypt "$work/install.sh.sig" >&2',
  '    MISE_INSTALL_PATH="$bin/mise" sh "$work/install.sh" >&2',
  "  fi",
  // A no-op when the image already holds this version.
  '  "$mise" install "fnox@$version" >&2',
  '  ln -sfn "$("$mise" where "fnox@$version")/fnox" "$bin/fnox"',
  '  [ "$("$bin/fnox" --version)" = "fnox $version" ] || { echo "fnox $version did not install" >&2; exit 1; }',
  "fi",
  'lib="$HOME/.local/share/remote-opencode/fnox"',
  'mkdir -p "$lib"',
  'provider=$(mktemp "$lib/.provider.XXXXXX")',
  "cat > \"$provider\" <<'REMOTE_OPENCODE_LUA'",
  CONNECTOR_PROVIDER.trimEnd(),
  "REMOTE_OPENCODE_LUA",
  'mv -f "$provider" "$lib/sprites-connector.lua"',
  'profile="$HOME/.bash_profile"',
  'if [ ! -e "$profile" ]; then',
  `  printf '%s\\n' 'if [ -f "$HOME/.bash_login" ]; then . "$HOME/.bash_login"; elif [ -f "$HOME/.profile" ]; then . "$HOME/.profile"; fi' > "$profile"`,
  "fi",
  "region=$(cat <<'REMOTE_OPENCODE_PROFILE'",
  PROFILE_REGION,
  "REMOTE_OPENCODE_PROFILE",
  ")",
  // Replace the managed region (or add it), leaving every other line in place.
  'next=$(mktemp "$profile.XXXXXX")',
  `sed -e '/^${PROFILE_BEGIN}$/,/^${PROFILE_END}$/d' "$profile" > "$next"`,
  'printf \'%s\\n\' "$region" >> "$next"',
  'mv -f "$next" "$profile"',
].join("\n");

/** How long base setup (including a first fnox download) may take. */
const BASE_SETUP_TIMEOUT = "10 minutes";

/** Lines of stderr kept for a failure's detail: base setup handles no Secret values. */
const KEPT_STDERR = 400;

export interface SandboxBaseSetupInterface {
  /**
   * Product base setup, before any Blueprint: the pinned fs agent, fnox, the Connector provider
   * and interactive activation. No Doppler, GitHub, model-provider or Sprites token is installed.
   */
  readonly apply: (sandbox: string) => Effect.Effect<void, BaseSetupError>;
}

export class SandboxBaseSetup extends Context.Service<
  SandboxBaseSetup,
  SandboxBaseSetupInterface
>()("@remote-opencode/SandboxBaseSetup") {
  /** Over the Sandbox's transport, with the fs agent's own installer. */
  static readonly layer = Layer.effect(
    SandboxBaseSetup,
    Effect.gen(function* () {
      const transports = yield* SandboxTransports;
      const agent = yield* SandboxFsAgent;

      return SandboxBaseSetup.of({
        apply: Effect.fn("SandboxBaseSetup.apply")(function* (sandbox: string) {
          const failed = (reason: string) => new BaseSetupError({ sandbox, reason });

          yield* agent
            .install(sandbox)
            .pipe(Effect.mapError((error) => failed(`fs agent install failed: ${error.detail}`)));

          const { code, stderr } = yield* Effect.scoped(
            Effect.gen(function* () {
              const child = yield* transports(sandbox).run("bash -s", {
                stdin: Stream.make(new TextEncoder().encode(BASE_SETUP)),
                stdout: "ignore",
              });

              const [exitCode, output] = yield* Effect.all(
                [child.exitCode, Stream.mkString(Stream.decodeText(child.stderr))],
                { concurrency: 2 },
              );

              return { code: Number(exitCode), stderr: output.trim() };
            }),
          ).pipe(
            Effect.timeoutOrElse({
              duration: BASE_SETUP_TIMEOUT,
              orElse: () => Effect.fail(failed("fnox base setup timed out")),
            }),
            Effect.catchTag("PlatformError", () =>
              Effect.fail(failed("fnox base setup could not reach the Sandbox")),
            ),
          );

          if (code !== 0)
            return yield* failed(
              `fnox base setup failed (exit ${code})${stderr ? `: ${stderr.slice(-KEPT_STDERR)}` : ""}`,
            );
        }),
      });
    }),
  );

  /** Records each Sandbox set up; `fail` returns a reason to refuse one. */
  static readonly layerTest = (
    options: {
      readonly applied?: Ref.Ref<readonly string[]>;
      readonly fail?: (sandbox: string) => string | undefined;
    } = {},
  ) =>
    Layer.effect(
      SandboxBaseSetup,
      Effect.gen(function* () {
        const applied = options.applied ?? (yield* Ref.make<readonly string[]>([]));

        return SandboxBaseSetup.of({
          apply: (sandbox) => {
            const reason = options.fail?.(sandbox);

            return reason === undefined
              ? Ref.update(applied, (names) => [...names, sandbox])
              : Effect.fail(new BaseSetupError({ sandbox, reason }));
          },
        });
      }),
    );
}
