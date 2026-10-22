import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

/**
 * The platform `fetch` client with redirects left unfollowed, so a redirect can never carry the
 * Sprite token, OpenCode password or an Access request somewhere else.
 */
export const manualRedirectHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
);
