import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeRuntime,
  deployRuntime,
  loadState,
  localDirectory,
  ownedState,
  prepareOperator,
  provision,
  rollbackRuntime,
  run,
  runtimeDigest,
  settings,
  spriteToken,
  verify,
} from "./deploy/bootstrap.ts";
import {
  agentsRepository,
  syncAgentsConfig,
  trySyncAgentsConfig,
  type AgentsSync,
} from "./deploy/agents-config.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const selected = settings(process.env);
const action = process.argv[2];
const state = path.join(localDirectory(root), "state.json");

function reportAgentsSync(result: AgentsSync) {
  if (result.outcome === "synced") console.log(`Synced agents-config ${result.revision}`);
  else
    console.warn(
      // An annotation, so CI shows the warning on a green deploy.
      `${process.env.GITHUB_ACTIONS ? "::warning::" : "Warning: "}agents-config sync failed (${result.reason}); the Brain keeps its previous synced config`,
    );
}

/**
 * The `sprite` CLI (which reads `SPRITE_TOKEN`) acts with CI's short-lived deploy token (a file),
 * else the root token (fnox `SPRITES2_TOKEN`); it never reaches a Sprite. Only actions that reach
 * a Sprite select it, so the local `digest` neither needs nor reads a token.
 */
function selectSpriteToken() {
  const token = spriteToken(process.env);

  if (token) process.env.SPRITE_TOKEN = token;
  else delete process.env.SPRITE_TOKEN;
}

try {
  if (action && action !== "digest") selectSpriteToken();

  switch (action) {
    case "apply": {
      if (!process.env.SPRITE_TOKEN) throw new Error("SPRITES2_TOKEN is required");
      const owned = loadState(state, selected);
      const repository = agentsRepository(process.env);

      // Sync before activation, as `deploy` does.
      const result = provision(run, selected, owned, root, process.env.SPRITE_TOKEN, () =>
        reportAgentsSync(trySyncAgentsConfig(run, selected, owned, repository)),
      );

      prepareOperator(run, selected, root);
      console.log(
        `Provisioned ${selected.brain} and ${selected.sandbox}; source ${result.revision}, runtime ${result.digest}`,
      );
      console.log(verify(run, selected));
      console.log(
        `Connect: sprite console -o ${selected.organization} -s ${selected.brain}, then run dogfood`,
      );
      break;
    }

    case "deploy": {
      const owned = ownedState(state, selected, process.env);
      const repository = agentsRepository(process.env);

      // Before activation, so the restarted Brain's startup pull of ~/.agents can't race it.
      reportAgentsSync(trySyncAgentsConfig(run, selected, owned, repository));
      const digest = deployRuntime(run, selected, owned, root);
      console.log(`Deployed Brain runtime ${digest} to ${selected.brain}; Sandbox unchanged`);
      console.log(verify(run, selected));
      break;
    }

    case "agents-sync": {
      const revision = syncAgentsConfig(
        run,
        selected,
        ownedState(state, selected, process.env),
        agentsRepository(process.env),
      );

      console.log(`Synced agents-config ${revision} on ${selected.brain}`);
      break;
    }

    case "digest":
      console.log(runtimeDigest(root));
      break;

    case "active":
      console.log(activeRuntime(run, selected, ownedState(state, selected, process.env)) ?? "");
      break;

    case "rollback": {
      const result = rollbackRuntime(
        run,
        selected,
        ownedState(state, selected, process.env),
        // An empty failed digest is rejected, never read as "roll back whatever is active".
        process.argv[3],
        // Empty before the first activation, when nothing was replaced.
        process.argv[4] || undefined,
      );

      console.log(
        result.outcome === "rolled-back"
          ? `Rolled ${selected.brain} back from ${result.from} to ${result.to}`
          : `The failed release did not replace the active ${result.active}; ${selected.brain} unchanged`,
      );
      break;
    }

    case "verify":
      console.log(verify(run, selected));
      break;
    default:
      throw new Error(
        "Usage: node tooling/deploy.ts apply|deploy|agents-sync|digest|active|rollback [<failed digest> [<replaced digest>]]|verify",
      );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Deployment failed");
  console.error(
    "No automatic cleanup or destruction is performed. Retain .dogfood/sprites-2/state.json and rerun after correcting the failure.",
  );
  process.exitCode = 1;
}
