import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  deployRuntime,
  loadState,
  localDirectory,
  prepareOperator,
  provision,
  run,
  settings,
  verify,
} from "./dogfood/bootstrap.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const selected = settings(process.env);
const action = process.argv[2] ?? "plan";
const state = path.join(localDirectory(root, selected), "state.json");

// Sprites 2: the `sprite` CLI acts with the root token (fnox `SPRITES2_TOKEN`); it never reaches a
// Sprite. fnox also exports the Sprites 1 `SPRITE_TOKEN`, which must not be used here.
if (selected.transport === "sprites-internal") {
  const admin = process.env.SPRITES2_ROOT_TOKEN || process.env.SPRITES2_TOKEN;

  if (admin) process.env.SPRITE_TOKEN = admin;
  else delete process.env.SPRITE_TOKEN;
}

try {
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
      const digest = deployRuntime(run, selected, loadState(state, selected, false), root);
      console.log(`Deployed Brain runtime ${digest} to ${selected.brain}; Sandbox unchanged`);
      console.log(verify(run, selected));
      break;
    }

    case "verify":
      console.log(verify(run, selected));
      break;
    default:
      throw new Error("Usage: node tooling/dogfood.ts plan|apply|deploy|verify");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Dogfood bootstrap failed");
  console.error(
    "No automatic cleanup or destruction is performed. Retain .dogfood/state.json and rerun after correcting the failure.",
  );
  process.exitCode = 1;
}
