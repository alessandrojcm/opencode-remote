import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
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

    const zoneId = yield* Config.String("CLOUDFLARE_ZONE_ID");
    const brainOrigin = yield* Config.String("BRAIN_ORIGIN");
    const brainSpriteName = yield* Config.String("BRAIN_SPRITE_NAME").pipe(Config.withDefault(""));
    const brainSpriteToken = yield* Config.Redacted("BRAIN_SPRITE_TOKEN");
    const brainPassword = yield* Config.Redacted("BRAIN_PASSWORD");

    return yield* infrastructure({
      accessTeamDomain,
      accessOrganizationName,
      ownerEmail,
      github,
      zoneId,
      brainOrigin,
      brainSpriteName,
      brainSpriteToken,
      brainPassword,
    });
  }),
);
