import { Context, Effect, Layer, Schema } from "effect";

const key = "remote-opencode.sign-in-id";
const uuid = Schema.String.check(Schema.isUUID(4));

export class IdentityUnavailable extends Schema.TaggedError<IdentityUnavailable>()(
  "IdentityUnavailable",
  {},
) {}

export class SignInIdentity extends Context.Service<
  SignInIdentity,
  {
    readonly id: Effect.Effect<string, IdentityUnavailable>;
  }
>()("@remote-opencode/pwa/SignInIdentity") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const id = yield* Effect.cached(
        Effect.try({
          try: () => {
            const stored = localStorage.getItem(key);

            if (Schema.is(uuid)(stored)) return stored;
            const created = crypto.randomUUID();
            localStorage.setItem(key, created);

            return created;
          },
          catch: () => new IdentityUnavailable(),
        }),
      );

      return SignInIdentity.of({ id });
    }),
  );

  static layerTest(id: string) {
    return Layer.succeed(this, this.of({ id: Effect.succeed(id) }));
  }
}
