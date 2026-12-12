import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRAIN, ORGANIZATION } from "../infra/brain.ts";
import {
  activeRuntime,
  rollbackRuntime,
  run,
  runtimeDigest,
  settings,
  verify,
  type Command,
} from "./deploy/bootstrap.ts";
import { rootToken } from "./sprites-root-token.ts";

// effect-boundary: operator recovery entrypoint; deploys are `alchemy deploy` (alchemy.run.ts).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const action = process.argv[2];
const selected = settings({ organization: ORGANIZATION, brain: BRAIN });

/** The `sprite` CLI with the root token (fnox `SPRITES2_TOKEN` or CI's `SPRITES2_ROOT_TOKEN`). */
function spriteCommand(): Command {
  const token = rootToken(process.env);

  if (!token) throw new Error("The Sprites root token is required; run through `fnox exec`");

  return (program, args, input) => run(program, args, input, { SPRITE_TOKEN: token });
}

try {
  switch (action) {
    case "digest":
      console.log(runtimeDigest(root));
      break;

    case "active":
      console.log(activeRuntime(spriteCommand(), selected) ?? "");
      break;

    case "rollback": {
      const result = rollbackRuntime(
        spriteCommand(),
        selected,
        // An empty failed digest is rejected, never read as "roll back whatever is active".
        process.argv[3],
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
      console.log(verify(spriteCommand(), selected));
      break;

    default:
      throw new Error(
        "Usage: node tooling/deploy.ts digest|active|rollback [<failed digest> [<replaced digest>]]|verify",
      );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Deployment command failed");
  process.exitCode = 1;
}
