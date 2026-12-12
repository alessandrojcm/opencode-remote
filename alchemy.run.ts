import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { SpritesSdk } from "@remote-opencode/sprites";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Stage } from "alchemy/Stage";
import { brain, brainProviders, SpritesRootToken } from "./infra/brain.ts";
import { githubAccessConfig, infrastructure } from "./infra/stack.ts";
import { rootToken } from "./tooling/sprites-root-token.ts";
import { nodeExec } from "./tooling/sprites-tokens.ts";

/** The Sprites API with the root token, for the Brain's resources and actions. */
const sprites = Layer.unwrap(
  Effect.gen(function* () {
    // CI's `SPRITES2_ROOT_TOKEN`, else the operator's fnox `SPRITES2_TOKEN`; blank counts as unset.
    const value = rootToken(process.env);

    if (value === undefined)
      return yield* Effect.die(
        new Error(
          "The Sprites root token is required: SPRITES2_ROOT_TOKEN (CI) or fnox SPRITES2_TOKEN",
        ),
      );

    const token = Redacted.make(value);

    return Layer.mergeAll(
      SpritesSdk.layer(token).pipe(Layer.provide(nodeExec)),
      Layer.succeed(SpritesRootToken, token),
    );
  }),
);

export default Alchemy.Stack(
  "RemoteOpenCode",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      brainProviders().pipe(Layer.provide(sprites)),
    ),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const stage = yield* Stage;

    if (stage !== "production") {
      return yield* Effect.die(
        new Error(`RemoteOpenCode is production-only; refusing stage ${JSON.stringify(stage)}`),
      );
    }

    const accessTeamDomain = yield* Config.String("ACCESS_TEAM_DOMAIN");
    const accessOrganizationName = yield* Config.String("ACCESS_ORGANIZATION_NAME");
    const ownerEmail = yield* Config.String("ACCESS_OWNER_EMAIL");
    const github = yield* githubAccessConfig;

    const gatewayPostureRuleId = yield* Config.schema(
      Schema.String.check(Schema.isUUID()),
      "ACCESS_GATEWAY_POSTURE_ID",
    );

    const zoneId = yield* Config.String("CLOUDFLARE_ZONE_ID");
    const deployed = yield* brain.pipe(Effect.provide(sprites));

    return yield* infrastructure({
      accessTeamDomain,
      accessOrganizationName,
      ownerEmail,
      github,
      gatewayPostureRuleId,
      zoneId,
      brainOrigin: deployed.origin,
      brainRelayToken: deployed.relayToken,
      brainPassword: deployed.password,
    });
  }),
);
