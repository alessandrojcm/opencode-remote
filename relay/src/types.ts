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
      readonly respond: {
        readonly status: number;
        readonly headers: HeaderList;
        readonly body: string;
      };
    };
