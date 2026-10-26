import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Predicate } from "effect";
import { chromium } from "playwright";
import { expect, test } from "vite-plus/test";

test("the built service worker caches only the public shell, never API, auth or Session navigation responses", async () => {
  const build = fileURLToPath(new URL("../build/", import.meta.url));

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://localhost");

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
      response.end(content);
    } catch {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(await readFile(resolve(build, "index.html")));
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();

  if (!address || Predicate.isString(address)) throw new Error("Missing local test server address");
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(5000);

  try {
    await page.goto(origin);
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration())?.active,
      undefined,
      { timeout: 5000 },
    );
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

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
    expect(shell.every((entry) => !/\/(api|auth|oauth|cdn-cgi)(\/|\?)/.test(entry.url))).toBe(true);
    expect(shell.every((entry) => !entry.body.includes("private-response-canary"))).toBe(true);
    expect(shell.some((entry) => new URL(entry.url).pathname === "/")).toBe(true);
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
}, 30000);
