// Types for the parts of `@remote-opencode/tailnet` (vendored tailnet-do, plain JS) the relay uses.
declare module "@remote-opencode/tailnet" {
  import { DurableObject } from "cloudflare:workers";

  /** The tailnet peer behind a connection, from Tailscale's WhoIs. */
  export interface TailnetPeer {
    readonly addr: string;
    readonly loginName: string;
    readonly displayName: string;
    readonly nodeName: string;
    readonly tags: ReadonlyArray<string> | null;
  }

  export type HeaderList = ReadonlyArray<readonly [string, string]>;

  /** A request's method, URL and headers; proxyHTTPS never hands JS the body. */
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
          readonly headers?: HeaderList;
          readonly body?: string | Uint8Array | null;
        };
      };

  export interface CertificateInfo {
    readonly domain: string;
    readonly expiry: string;
  }

  export interface TailnetStatus {
    readonly state: string;
    readonly name?: string;
    readonly addrs?: ReadonlyArray<string>;
    readonly peers?: number;
    readonly loginURL?: string;
    readonly error?: string;
    readonly certDomain?: string;
    readonly certExpiry?: string;
    readonly certError?: string;
  }

  export interface TailnetOptions {
    readonly authKey?: string;
    readonly hostname?: string;
    readonly controlURL?: string;
    readonly ephemeral?: boolean;
    readonly tags?: ReadonlyArray<string>;
    readonly acmeDirectoryURL?: string;
    readonly keepAlive?: boolean;
    readonly statePrefix?: string;
    readonly onLog?: (line: string) => void;
  }

  export interface Listening {
    readonly ready: Promise<CertificateInfo>;
    close(): void;
  }

  export interface Tailnet {
    status(): TailnetStatus;
    ready(timeoutMs?: number): Promise<TailnetStatus>;
    /** A streaming HTTPS reverse proxy on a tailnet port; see src/index.js. */
    proxyHTTPS(
      port: number,
      decide: (
        request: ProxyRequestHead,
        who: TailnetPeer | null,
      ) => ProxyDecision | Promise<ProxyDecision>,
    ): Listening;
    renewCertificate(): Promise<CertificateInfo>;
    alarm(): Promise<void>;
  }

  export class TailnetObject<Env = unknown> extends DurableObject<Env> {
    tailnetOptions(): TailnetOptions;
    onTailnet(tailnet: Tailnet): Promise<void>;
    tailnet(): Promise<Tailnet>;
    alarm(): Promise<void>;
    tailnetStatus(): Promise<TailnetStatus>;
  }
}
