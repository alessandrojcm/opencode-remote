import { SandboxNetwork, brainDirectory } from "@remote-opencode/contracts";
import { Config, Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { pinnedFsAgent, type FsAgentPackage } from "./files/sandbox-fs-agent.ts";
import { SPRITE_API_SOCKET, SpriteHoldsMode } from "./holds/sprite-holds.ts";
import { SandboxTransportKind } from "./routing/sprites-transport.ts";

const AbsolutePath = Schema.String.check(Schema.isPattern(/^\//));

const SandboxName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/));

const SpriteLabel = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/));

const Ssh = Schema.Struct({
  command: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(Schema.String)),
  /** Directories put ahead of the Sandbox's PATH; the transport's default when absent. */
  path: Schema.optional(Schema.Array(Schema.String)),
});

/**
 * How Project plugin directories reach the Sandboxes. `copy` (the default) mirrors them to each
 * Sandbox; `none` is for a local fixture whose Sandboxes share the Brain's disk, so the
 * directories are already in place.
 */
export const PluginMirrorMode = Schema.Literals(["copy", "none"]);

export type PluginMirrorMode = typeof PluginMirrorMode.Type;

/**
 * Provisioned Sandbox routes. Until Project creation owns these records, a JSON file lists
 * each Working copy prefix and its Sandbox, plus optional ssh settings per Sandbox.
 */
export const RoutesFile = Schema.Struct({
  sandboxes: Schema.optional(
    Schema.Record(SandboxName, Schema.Struct({ ssh: Schema.optional(Ssh) })),
  ),
  pluginMirror: Schema.optional(PluginMirrorMode),
  routes: Schema.Array(Schema.Struct({ prefix: AbsolutePath, sandbox: SandboxName })),
});

export type RoutesFile = typeof RoutesFile.Type;

/** A listen port; unlike `Config.Port`, 0 asks the OS for a free one (tests use it). */
const ListenPort = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }));

export const ProjectRoutesFile = Schema.Record(Schema.String, SandboxName);

/** The Brain's settings could not be read: a missing password or an unreadable routes file. */
export class BrainConfigError extends Schema.TaggedError<BrainConfigError>()("BrainConfigError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.reason;
  }
}

export interface BrainConfig {
  readonly password: Redacted.Redacted<string>;
  readonly hostname: string;
  readonly port: number;
  readonly routes: RoutesFile;
  /** The Control plane's RPC Location (`/srv/brain`), booted before the Brain reports ready. */
  readonly brainDirectory: string;
  /** Where Brain plugin files are; by default beside the server (`findPluginDirectory`). */
  readonly pluginDirectory: Option.Option<string>;
  /** `off` lets config remove guarded Brain plugins: a debugging escape hatch, never config. */
  readonly pluginGuard: "on" | "off";
  /** The Sprite runtime's API socket for holds; none off a Sprite. */
  readonly spriteApi: Option.Option<string>;
  /** Which runtime API on that socket carries holds: Tasks (Sprites 1) or the keep-awake lease (Sprites 2). */
  readonly spriteHolds: SpriteHoldsMode;
  /**
   * `BRAIN_SANDBOX_TRANSPORT`: how Sandboxes are reached, `sprite-proxy` (the default) or
   * `sprites-internal` (the Sprites 2 internal network, no token on the transport path).
   */
  readonly sandboxTransport: SandboxTransportKind;
  /**
   * The Brain's private Sprites token file: read once at boot for Project creation's Sprites API
   * calls, and by the `sprite-proxy` ProxyCommand at each connection.
   */
  readonly sandboxTokenFile: Option.Option<string>;
  /**
   * What Sandboxes install as the fs agent: the pinned registry package, unless
   * `BRAIN_FS_AGENT_PACKAGE` names another `npm install` argument (an `npm pack` tarball of the
   * same version, for tests and development).
   */
  readonly fsAgent: FsAgentPackage;
  /** Project creation: where Working copies live and how Sandboxes are made. */
  readonly lifecycle: LifecycleConfig;
}

/**
 * How Project creation makes Sandboxes: `sprites` (a Sprite each, over ssh), `local` (a fixture
 * whose Sandboxes share the Brain's disk) or `none` (creation explains what is missing).
 */
export const SandboxProvisionerMode = Schema.Literals(["sprites", "local", "none"]);

export interface LifecycleConfig {
  /** `BRAIN_PROJECTS_ROOT`: Working copies are `<root>/<owner>/<repo>` on Sandboxes. */
  readonly projectsRoot: string;
  /**
   * `BRAIN_SANDBOX_PROVISIONER`; `sprites` by default when the token file is set and, for
   * `sprite-proxy`, an organisation too.
   */
  readonly provisioner: typeof SandboxProvisionerMode.Type;
  /** `BRAIN_SPRITES_ORG`: the organisation new Sandboxes' `sprite proxy` reaches (`sprite-proxy`). */
  readonly organization: Option.Option<string>;
  /** `BRAIN_SPRITE_CLI`: the `sprite` CLI the ssh ProxyCommand runs (`sprite-proxy`). */
  readonly spriteCli: string;
  /**
   * `sprites-internal` only: `BRAIN_SANDBOX_LABEL` (default `SandboxNetwork.sandboxLabel`), the
   * label the org `sshd` grant targets. Sandboxes inherit it from the template; the one-time
   * setup (`tooling/sprites-tokens.ts`) labels the template and the Brain and makes the grant.
   */
  readonly sandboxLabel: string;
  /**
   * `sprites-internal` only: `BRAIN_SANDBOX_TEMPLATE` (default `SandboxNetwork.template`), the
   * labelled template Sprite every Sandbox is forked from. The Brain checkpoints its contents.
   */
  readonly sandboxTemplate: string;
  /** `BRAIN_GITHUB_GATEWAY`: the Brain's GitHub Connector `gateway_base_url`, for the picker. */
  readonly githubGateway: Option.Option<string>;
}

/** Reads and validates the routes file; no file means no routes. */
export const readRoutesFile = Effect.fn("BrainConfig.readRoutesFile")(function* (
  file: Option.Option<string>,
) {
  if (Option.isNone(file)) return { routes: [] } satisfies RoutesFile;

  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(file.value)
    .pipe(
      Effect.mapError(
        (cause) => new BrainConfigError({ reason: `Cannot read routes file ${file.value}`, cause }),
      ),
    );

  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RoutesFile))(text).pipe(
    Effect.mapError(
      (cause) => new BrainConfigError({ reason: `Invalid routes file ${file.value}`, cause }),
    ),
  );
});

const readPassword = Effect.gen(function* () {
  const inline = yield* Config.option(Config.Redacted("BRAIN_PASSWORD"));

  // The environment provider treats an empty variable as unset.
  if (Option.isSome(inline)) return inline.value;

  const file = yield* Config.option(Config.String("BRAIN_PASSWORD_FILE"));

  if (Option.isNone(file))
    return yield* new BrainConfigError({
      reason: "BRAIN_PASSWORD or BRAIN_PASSWORD_FILE is required",
    });

  const fs = yield* FileSystem.FileSystem;

  const password = yield* fs.readFileString(file.value).pipe(
    Effect.map((text) => text.trim()),
    Effect.mapError(
      (cause) => new BrainConfigError({ reason: `Cannot read password file ${file.value}`, cause }),
    ),
  );

  if (password === "")
    return yield* new BrainConfigError({ reason: `Password file ${file.value} is empty` });

  return Redacted.make(password);
});

/**
 * `BRAIN_SPRITE_API`: a socket path, or `none`. Unset means the runtime's own socket when this
 * process runs on a Sprite (the socket exists), otherwise none.
 */
const spriteApi = Effect.gen(function* () {
  const configured = yield* Config.option(Config.String("BRAIN_SPRITE_API"));

  if (Option.isSome(configured))
    return configured.value === "none" ? Option.none() : Option.some(configured.value);

  const fs = yield* FileSystem.FileSystem;
  const onSprite = yield* fs.exists(SPRITE_API_SOCKET).pipe(Effect.orElseSucceed(() => false));

  return onSprite ? Option.some(SPRITE_API_SOCKET) : Option.none();
});

/** The Brain's settings from its environment: password, listen address and routes file. */
export const brainConfig: Effect.Effect<
  BrainConfig,
  BrainConfigError | Config.ConfigError,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  const password = yield* readPassword;
  const hostname = yield* Config.String("BRAIN_HOSTNAME").pipe(Config.withDefault("127.0.0.1"));
  const port = yield* Config.schema(ListenPort, "PORT").pipe(Config.withDefault(4096));
  const routes = yield* readRoutesFile(yield* Config.option(Config.String("BRAIN_ROUTES")));

  const directory = yield* Config.schema(AbsolutePath, "BRAIN_DIRECTORY").pipe(
    Config.withDefault(brainDirectory),
  );

  const pluginDirectory = yield* Config.option(
    Config.schema(AbsolutePath, "BRAIN_PLUGIN_DIRECTORY"),
  );

  const pluginGuard = yield* Config.schema(
    Schema.Literals(["on", "off"]),
    "BRAIN_PLUGIN_GUARD",
  ).pipe(Config.withDefault("on" as const));

  const sandboxTokenFile = yield* Config.option(
    Config.schema(AbsolutePath, "BRAIN_SANDBOX_TOKEN_FILE"),
  );

  const organization = yield* Config.option(Config.String("BRAIN_SPRITES_ORG"));

  const sandboxTransport = yield* Config.schema(
    SandboxTransportKind,
    "BRAIN_SANDBOX_TRANSPORT",
  ).pipe(Config.withDefault("sprite-proxy" as const));

  const provisioner = yield* Config.schema(
    SandboxProvisionerMode,
    "BRAIN_SANDBOX_PROVISIONER",
  ).pipe(
    Config.withDefault(
      Option.isSome(sandboxTokenFile) &&
        (Option.isSome(organization) || sandboxTransport === "sprites-internal")
        ? ("sprites" as const)
        : ("none" as const),
    ),
  );

  return {
    password,
    hostname,
    port,
    routes,
    brainDirectory: directory,
    pluginDirectory,
    pluginGuard,
    spriteApi: yield* spriteApi,
    spriteHolds: yield* Config.schema(SpriteHoldsMode, "BRAIN_SPRITE_HOLDS").pipe(
      Config.withDefault("tasks" as const),
    ),
    sandboxTransport,
    sandboxTokenFile,
    fsAgent: {
      ...pinnedFsAgent,
      spec: yield* Config.String("BRAIN_FS_AGENT_PACKAGE").pipe(
        Config.withDefault(pinnedFsAgent.spec),
      ),
    },
    lifecycle: {
      projectsRoot: yield* Config.schema(AbsolutePath, "BRAIN_PROJECTS_ROOT").pipe(
        Config.withDefault("/projects"),
      ),
      provisioner,
      organization,
      spriteCli: yield* Config.String("BRAIN_SPRITE_CLI").pipe(Config.withDefault("sprite")),
      sandboxLabel: yield* Config.schema(SpriteLabel, "BRAIN_SANDBOX_LABEL").pipe(
        Config.withDefault(SandboxNetwork.sandboxLabel),
      ),
      sandboxTemplate: yield* Config.schema(SpriteLabel, "BRAIN_SANDBOX_TEMPLATE").pipe(
        Config.withDefault(SandboxNetwork.template),
      ),
      githubGateway: yield* Config.option(
        Config.schema(Schema.String.check(Schema.isPattern(/^https:\/\//)), "BRAIN_GITHUB_GATEWAY"),
      ),
    },
  };
});
