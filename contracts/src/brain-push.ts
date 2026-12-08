import { Rpc } from "@opencode/schema/rpc";
import { Schema } from "effect";
import { isCanonicalDirectory } from "./boundary.ts";

/**
 * Browser push services the Brain may POST to. An endpoint is a capability URL chosen by the
 * browser, so anything else (another host, a port, credentials) would turn subscribe into a
 * Brain-side request forgery. The same hosts belong in the Brain's egress allowlist. Apple's is
 * listed for desktop Safari; iOS delivery is parked and unverified.
 */
const pushHosts = [
  { exact: "fcm.googleapis.com" },
  { suffix: ".push.services.mozilla.com" },
  { suffix: ".notify.windows.com" },
  { suffix: ".push.apple.com" },
] as const;

/** Longest endpoint accepted; real ones are a few hundred characters. */
const MAX_ENDPOINT = 1024;

/**
 * A Web Push endpoint the Brain will send to: HTTPS on the default port of a known push service,
 * with a path, no credentials and no fragment. Queries are allowed (Windows puts its token there).
 */
export const isPushEndpoint = (value: string) => {
  if (value.length > MAX_ENDPOINT) return false;
  const url = URL.parse(value);

  return (
    !!url &&
    url.protocol === "https:" &&
    url.port === "" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    url.pathname.length > 1 &&
    pushHosts.some((host) =>
      "exact" in host ? url.hostname === host.exact : url.hostname.endsWith(host.suffix),
    )
  );
};

/** The PWA's random per-browser Sign-in id (`x-sign-in-id`); the Worker injects it into inputs. */
export const SignInId = Schema.String.check(Schema.isUUID(4));

export const PushEndpoint = Schema.String.check(
  Schema.makeFilter(isPushEndpoint, { expected: "a known Web Push service endpoint" }),
);

/** OpenCode Session IDs, restricted to characters that are safe in a query string and a tag. */
export const PushSessionID = Schema.String.check(Schema.isPattern(/^ses_[A-Za-z0-9]{1,64}$/));

/** `PushSubscription.toJSON()`: an uncompressed P-256 key and a 16-byte secret, base64url. */
export const PushSubscription = Schema.Struct({
  endpoint: PushEndpoint,
  /** Milliseconds since the epoch after which the browser drops the subscription, if known. */
  expirationTime: Schema.NullOr(Schema.Finite),
  keys: Schema.Struct({
    p256dh: Schema.String.check(Schema.isPattern(/^B[A-Za-z0-9_-]{86}=?$/)),
    auth: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}(==)?$/)),
  }),
});

export type PushSubscription = typeof PushSubscription.Type;

/**
 * What a notification is about. `completed`, `failed` and `stopped` (inactivity) report a turn's
 * observed end; `ended` is a turn whose end the Brain did not observe (outcome unknown);
 * `permission` and `question` are waits for the User.
 */
export const PushKind = Schema.Literals([
  "completed",
  "failed",
  "stopped",
  "ended",
  "permission",
  "question",
]);

export type PushKind = typeof PushKind.Type;

/**
 * The encrypted Web Push message body. The service worker builds the notification text from
 * `kind` and `project` and the target from `directory`/`sessionID` (`/?directory=…&session=…`),
 * so the Brain never sends a URL, a credential or any Session content.
 */
export const PushPayload = Schema.Struct({
  v: Schema.Literal(1),
  kind: PushKind,
  directory: Schema.String.check(
    Schema.makeFilter(isCanonicalDirectory, { expected: "a canonical Project directory" }),
  ),
  sessionID: PushSessionID,
  /** The Project's display name (the directory's last segment). */
  project: Schema.String.check(Schema.isMaxLength(128)),
  /**
   * When the Brain recorded the notice (ms since the epoch). A push that arrives after a newer
   * one for the same Session (a late retry or an aborted request the provider had accepted)
   * must not replace it: the service worker re-shows the newer notification silently instead.
   */
  at: Schema.Finite,
});

export type PushPayload = typeof PushPayload.Type;

const Owned = { signInId: SignInId };

/**
 * `brain.push`, called at the Brain's RPC Location. Every input carries the caller's Sign-in id,
 * which the Worker takes from `x-sign-in-id`; a browser cannot name another Sign-in's
 * subscription. See `docs/push-delivery.md` for the delivery protocol.
 */
export const BrainPushRpc = Rpc.define({
  id: "brain.push",
  methods: {
    /** The VAPID public key to subscribe with, and this Sign-in's current subscription. */
    status: {
      input: Schema.Struct(Owned),
      output: Schema.Struct({
        vapidPublicKey: Schema.String,
        endpoint: Schema.NullOr(Schema.String),
      }),
    },
    /**
     * Stores or refreshes this Sign-in's one subscription, replacing its previous endpoint. An
     * endpoint already owned by another Sign-in is refused, never transferred.
     */
    subscribe: {
      input: Schema.Struct({ ...Owned, subscription: PushSubscription }),
      output: Schema.Struct({ result: Schema.Literals(["subscribed", "owned-elsewhere", "full"]) }),
    },
    /** Removes this Sign-in's subscription; another Sign-in's endpoint reads as `not-found`. */
    unsubscribe: {
      input: Schema.Struct({ ...Owned, endpoint: Schema.String }),
      output: Schema.Struct({ result: Schema.Literals(["removed", "not-found"]) }),
    },
    /**
     * A presence lease: `visible` with a Session suppresses that Session's notifications on every
     * device until the lease ends. Renew before `leaseSeconds`; send `visible: false` on hide.
     */
    presence: {
      input: Schema.Struct({
        ...Owned,
        sessionID: Schema.NullOr(PushSessionID),
        visible: Schema.Boolean,
      }),
      output: Schema.Struct({ leaseSeconds: Schema.Finite }),
    },
  },
  events: {},
});
