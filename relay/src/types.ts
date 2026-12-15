/** The caller behind a request, from `tailscale serve`'s `Tailscale-User-Login` header. */
export interface TailnetIdentity {
  readonly loginName: string;
}

export type HeaderList = ReadonlyArray<readonly [string, string]>;

/** A request's method, URL and headers; `decide` never sees the body. */
export interface ProxyRequestHead {
  readonly method: string;
  readonly url: string;
  readonly headers: HeaderList;
}

export type ProxyDecision =
  | {
      readonly forward: {
        readonly url: string;
        readonly headers: HeaderList;
        readonly label: string;
      };
    }
  | {
      /**
       * Ask the Brain for a pairing code (`POST url`), then answer with `pairingRedirect` on the
       * Brain's reply: the relay pairs the owner's device itself.
       */
      readonly pair: {
        readonly url: string;
        readonly headers: HeaderList;
        readonly label: string;
        /** The node's own origin, where the paired app will reach the Brain. */
        readonly origin: string;
      };
    }
  | Answer;

/** A decision the relay answers itself. */
export interface Answer {
  readonly respond: ProxyResponse;
}

/** An answer the relay gives itself, without the Brain's. */
export interface ProxyResponse {
  readonly status: number;
  readonly headers: HeaderList;
  readonly body: string;
}
