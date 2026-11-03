import { self } from "$app/service-worker";
import { immutable } from "$app/manifest";
import { version } from "$app/env";
import optionalAssets from "virtual:optional-lazy-assets";

const prefix = "remote-opencode-shell-";
const cacheName = `${prefix}${version}`;

const shell = [
  "/",
  "/favicon.svg",
  "/manifest.webmanifest",
  ...immutable.map((asset) => `/${asset.path}`).filter((asset) => !optionalAssets.includes(asset)),
];

const assets = new Set(shell);

// effect-boundary: service-worker install's waitUntil Promise contract; this context has no app runtime
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);

      for (const path of shell) {
        const response = await fetch(path, {
          credentials: "omit",
          redirect: "error",
          cache: "reload",
        });

        if (!response.ok || response.type === "opaque") throw new Error("Public shell unavailable");
        await cache.put(path, response);
      }
    })(),
  );
});

// effect-boundary: service-worker activation's waitUntil Promise contract
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      }

      await self.clients.claim();
    })(),
  );
});

// effect-boundary: service-worker respondWith requires a Response Promise
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;

  const decodedPath = url.pathname.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

  if (/^\/(api|auth|oauth|cdn-cgi)(\/|$)/i.test(decodedPath)) return;
  const navigation = event.request.mode === "navigate";

  if (!navigation && (!assets.has(url.pathname) || url.search)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);

      // No runtime writes: never store API responses or a Session/deep-link URL as a cache key.
      return (await cache.match(navigation ? "/" : url.pathname)) ?? fetch(event.request);
    })(),
  );
});
