import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Predicate, Schema } from "effect";
import { chromium } from "playwright";
import { expect, test } from "vite-plus/test";
import { clientVersion } from "../src/lib/session/version.js";

test.each([false, true])(
  "the built service worker controls the page and caches only the public shell (delayed activation: %s)",
  async (delayedActivation) => {
    const build = fileURLToPath(new URL("../build/", import.meta.url));

    const manifest = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            file: Schema.String,
            src: Schema.optional(Schema.String),
            assets: Schema.optional(Schema.Array(Schema.String)),
            css: Schema.optional(Schema.Array(Schema.String)),
          }),
        ),
      ),
    )(
      await readFile(
        fileURLToPath(new URL("../.svelte-kit/output/client/.vite/manifest.json", import.meta.url)),
        "utf8",
      ),
    );

    const terminal = Object.values(manifest).find(
      (entry) => entry.src === "src/lib/session/terminal-renderer.ts",
    );

    if (!terminal) throw new Error("wterm renderer missing from build manifest");

    const terminalAssets = [
      terminal.file,
      ...(terminal.assets ?? []),
      ...(terminal.css ?? []),
      ...Object.values(manifest).flatMap((entry) =>
        entry.src?.includes("/@wterm/") ? [entry.file] : [],
      ),
    ].map((file) => `/${file}`);

    expect(terminalAssets.some((file) => file.endsWith(".wasm"))).toBe(true);

    const rendererAssets = Object.values(manifest)
      .filter(
        (entry) =>
          entry.src?.includes("/@pierre/") ||
          entry.src?.includes("/shiki/dist/langs/") ||
          entry.src?.includes("/shiki/dist/wasm") ||
          entry.src?.includes("/@shikijs/langs/") ||
          entry.src?.includes("/@shikijs/themes/"),
      )
      .map((entry) => `/${entry.file}`);

    const requested: string[] = [];
    let fixtureEvents = false;

    const server = createServer(async (request, response) => {
      const url = new URL(request.url!, "http://localhost");
      requested.push(url.pathname);

      // Keep the real generated worker's activate event open in the lifecycle-race fixture.
      if (url.pathname === "/__activation_gate") {
        setTimeout(() => {
          response.end("ok");
        }, 1500);

        return;
      }

      if (fixtureEvents && url.pathname === "/api/oc/api/event") {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(
          `data: ${JSON.stringify({ id: "evt_fixture", created: 1, type: "server.connected", data: {}, location: { directory: "/projects/one" } })}\n\n`,
        );

        return;
      }

      if (/^\/(api|auth|oauth|cdn-cgi)(\/|$)/.test(url.pathname)) {
        response.writeHead(401, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
        response.end("private-response-canary");

        return;
      }

      const file = resolve(build, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);

      const extensions = new Map([
        [".js", "text/javascript"],
        [".css", "text/css"],
        [".svg", "image/svg+xml"],
        [".html", "text/html"],
        [".webmanifest", "application/manifest+json"],
        [".woff2", "font/woff2"],
      ]);

      try {
        const content = await readFile(file);
        response.writeHead(200, {
          "Content-Type": extensions.get(extname(file)) ?? "application/octet-stream",
        });

        if (delayedActivation && url.pathname === "/service-worker.js")
          response.end(
            `${content.toString("utf8")}\nself.addEventListener('activate', event => event.waitUntil(fetch('/__activation_gate')));`,
          );
        else response.end(content);
      } catch {
        if (url.pathname.startsWith("/_app/") || url.pathname === "/service-worker.js") {
          response.writeHead(404, { "Content-Type": "text/plain" });
          response.end("Missing built asset");

          return;
        }

        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(await readFile(resolve(build, "index.html")));
      }
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();

    if (!address || Predicate.isString(address))
      throw new Error("Missing local test server address");
    const origin = `http://127.0.0.1:${address.port}`;
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const workerDiagnostics: string[] = [];
    context.on("serviceworker", (worker) => {
      worker.on("console", (message) =>
        workerDiagnostics.push(`worker ${message.type()}: ${message.text()}`),
      );
    });
    context.on("requestfailed", (request) => {
      workerDiagnostics.push(
        `${request.method()} ${new URL(request.url()).pathname}: ${request.failure()?.errorText}`,
      );
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(5000);

    try {
      await page.goto(origin);

      try {
        await page.waitForFunction(
          async () => {
            const registration = await navigator.serviceWorker.getRegistration();

            return (
              registration?.active?.state === "activated" &&
              navigator.serviceWorker.controller !== null
            );
          },
          undefined,
          { timeout: 5000 },
        );
        await page.reload();
        await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      } catch (cause) {
        const lifecycle = await page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();

          return {
            installing: registration?.installing?.state,
            waiting: registration?.waiting?.state,
            active: registration?.active?.state,
            controller: navigator.serviceWorker.controller?.state,
          };
        });

        throw new Error(
          `Service worker failed to control the initial page: ${JSON.stringify({ lifecycle, workerDiagnostics })}`,
          { cause },
        );
      }

      const shell = await page.evaluate(async () => {
        await fetch("/api/oc/api/info");
        await fetch("/auth/login?returnTo=%2F");
        await fetch("/oauth/callback?code=private-code");
        await fetch("/cdn-cgi/access/logout");
        const entries: { url: string; body: string }[] = [];

        for (const key of await caches.keys()) {
          const cache = await caches.open(key);

          for (const request of await cache.keys())
            entries.push({ url: request.url, body: await (await cache.match(request))!.text() });
        }

        return entries;
      });

      expect(shell.length).toBeGreaterThan(3);
      expect(shell.every((entry) => !/\/(api|auth|oauth|cdn-cgi)(\/|\?)/.test(entry.url))).toBe(
        true,
      );
      expect(shell.every((entry) => !entry.body.includes("private-response-canary"))).toBe(true);
      expect(shell.some((entry) => new URL(entry.url).pathname === "/")).toBe(true);
      expect(terminalAssets.every((asset) => !requested.includes(asset))).toBe(true);
      expect(shell.every((entry) => !terminalAssets.includes(new URL(entry.url).pathname))).toBe(
        true,
      );
      expect(rendererAssets.length).toBeGreaterThan(0);
      expect(rendererAssets.every((asset) => !requested.includes(asset))).toBe(true);
      expect(shell.every((entry) => !rendererAssets.includes(new URL(entry.url).pathname))).toBe(
        true,
      );
      fixtureEvents = true;
      await page.route("**/api/oc/**", async (route) => {
        const path = new URL(route.request().url()).pathname.replace("/api/oc", "");
        const directory = "/projects/one";
        const location = { directory };

        const session = {
          id: "ses_one",
          projectID: "project_one",
          title: "Fixture",
          location,
          time: { created: 1, updated: 1, idle: 1 },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        };

        if (path === "/api/event") {
          await route.continue();

          return;
        }

        if (path === "/api/pty") {
          await route.fulfill({ status: 503 });

          return;
        }

        const bodyFor = () => {
          if (path === "/api/info")
            return { version: clientVersion, pid: 1, urls: [], paths: { tmp: "/tmp" } };

          if (path === "/api/project")
            return [
              {
                id: "project_one",
                canonical: directory,
                sandboxes: [],
                time: { created: 1, updated: 1, active: 1 },
              },
            ];

          if (path === "/api/session") return { data: [session], cursor: {} };

          if (path === "/api/session/active") return { data: {} };

          if (path === "/api/session/ses_one") return { location, data: session };

          if (path.endsWith("/message")) return { data: [], cursor: {} };

          return { location, data: [] };
        };

        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(bodyFor()),
        });
      });
      await page.goto(`${origin}/?directory=%2Fprojects%2Fone&session=ses_one`);
      await page.getByRole("button", { name: "Terminal", exact: true }).click();
      await page.getByRole("button", { name: "Open Sandbox terminal" }).click();
      await expect.poll(() => requested).toContain(terminalAssets[0]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await context.setOffline(true);
      await page.goto(`${origin}/?directory=%2Fprojects%2Fone&session=ses_away`);
      await expect.poll(() => page.locator("body").textContent()).toContain("Remote OpenCode");
      expect(
        await page.evaluate(async () =>
          (
            await Promise.all(
              (await caches.keys()).map(async (key) =>
                (await (await caches.open(key)).keys()).map((request) => request.url),
              ),
            )
          )
            .flat()
            .some((url) => url.includes("ses_away")),
        ),
      ).toBe(false);
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      });
    }
  },
  30000,
);
