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
} from "./dogfood/bootstrap.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const selected = settings(process.env);
const action = process.argv[2] ?? "plan";
const state = path.join(localDirectory(root, selected), "state.json");

/**
 * Sprites 2: the `sprite` CLI acts with CI's short-lived deploy token (a file), else the root
 * token (fnox `SPRITES2_TOKEN`); it never reaches a Sprite. fnox also exports the Sprites 1
 * `SPRITE_TOKEN`, which must not be used here. Only actions that reach a Sprite select it, so
 * the local `plan` and `digest` neither need nor read a token.
 */
function selectSpriteToken() {
  if (selected.transport !== "sprites-internal") return;

  const token = spriteToken(process.env);

  if (token) process.env.SPRITE_TOKEN = token;
  else delete process.env.SPRITE_TOKEN;
}

try {
  if (action !== "plan" && action !== "digest") selectSpriteToken();

  switch (action) {
    case "plan":
      console.log(
        JSON.stringify(
          {
            ...selected,
            actions: [
              "Create or verify ownership of two persistent Sprites (never destroy)",
              "Install toolchains and key-only SSH; transfer only public SSH keys to Sandbox",
              "Clone the committed source ref on Sandbox; preserve existing checkout on rerun",
              "Install emitted Brain runtime, private credentials and Sprite Services",
              "Leave Cloudflare bindings, model auth and GitHub Connectors unchanged",
            ],
          },
          null,
          2,
        ),
      );
      break;
    case "apply": {
      if (!process.env.SPRITE_TOKEN)
        throw new Error(
          selected.transport === "sprites-internal"
            ? "SPRITES2_TOKEN is required"
            : "SPRITE_TOKEN is required",
        );
      const owned = loadState(state, selected);
      const result = provision(run, selected, owned, root, process.env.SPRITE_TOKEN);
      prepareOperator(run, selected, root);
      console.log(
        `Provisioned ${selected.brain} and ${selected.sandbox}; source ${result.revision}, runtime ${result.digest}`,
      );
      console.log(verify(run, selected));
      console.log(
        selected.transport === "sprites-internal"
          ? `Connect: sprite console -o ${selected.organization} -s ${selected.brain}, then run dogfood`
          : `Connect: ssh -F .dogfood/ssh-config -t ${selected.brain} /home/sprite/.local/bin/dogfood`,
      );
      break;
    }

    case "deploy": {
      const digest = deployRuntime(run, selected, ownedState(state, selected, process.env), root);
      console.log(`Deployed Brain runtime ${digest} to ${selected.brain}; Sandbox unchanged`);
      console.log(verify(run, selected));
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
        "Usage: node tooling/dogfood.ts plan|apply|deploy|digest|active|rollback [<failed digest> [<replaced digest>]]|verify",
      );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Dogfood bootstrap failed");
  console.error(
    "No automatic cleanup or destruction is performed. Retain .dogfood/state.json and rerun after correcting the failure.",
  );
  process.exitCode = 1;
}
