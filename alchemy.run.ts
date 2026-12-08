import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Stage } from "alchemy/Stage";
import { githubAccessConfig, infrastructure } from "./infra/stack.ts";

export default Alchemy.Stack(
  "RemoteOpenCode",
  {
    providers: Cloudflare.providers(),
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
    const brainOrigin = yield* Config.String("BRAIN_ORIGIN");
    const brainSpriteName = yield* Config.String("BRAIN_SPRITE_NAME").pipe(Config.withDefault(""));
    const brainRelayToken = yield* Config.Redacted("BRAIN_RELAY_TOKEN");

    const brainSpriteToken = yield* Config.option(Config.Redacted("BRAIN_SPRITE_TOKEN")).pipe(
      Config.map(Option.getOrUndefined),
    );

    const brainPassword = yield* Config.Redacted("BRAIN_PASSWORD");

    return yield* infrastructure({
      accessTeamDomain,
      accessOrganizationName,
      ownerEmail,
      github,
      gatewayPostureRuleId,
      zoneId,
      brainOrigin,
      brainSpriteName,
      brainRelayToken,
      brainSpriteToken,
      brainPassword,
    });
  }),
);
