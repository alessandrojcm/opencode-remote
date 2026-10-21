import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Stage } from "alchemy/Stage";
import { infrastructure } from "./infra/stack.ts";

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
    const githubClientId = yield* Config.String("ACCESS_GITHUB_CLIENT_ID");

    const githubClientSecret = Redacted.value(
      yield* Config.Redacted("ACCESS_GITHUB_CLIENT_SECRET"),
    );

    const zoneId = yield* Config.String("CLOUDFLARE_ZONE_ID");
    const brainOrigin = yield* Config.String("BRAIN_ORIGIN");
    const brainSpriteToken = yield* Config.Redacted("BRAIN_SPRITE_TOKEN");
    const brainPassword = yield* Config.Redacted("BRAIN_PASSWORD");

    return yield* infrastructure({
      accessTeamDomain,
      accessOrganizationName,
      ownerEmail,
      githubClientId,
      githubClientSecret,
      zoneId,
      brainOrigin,
      brainSpriteToken,
      brainPassword,
    });
  }),
);
