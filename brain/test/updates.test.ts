import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, Ref, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { SPRITE_GATEWAY_LIST } from "../src/lifecycle/github.ts";
import { ClaudeCode, type ClaudeCodeInstall } from "../src/updates/claude-code.ts";
import { PinRequests, type PinRequest } from "../src/updates/pin-requests.ts";

const root = mkdtempSync(path.join(tmpdir(), "brain-updates-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * A fake npm: `view` resolves `latest` to 2.1.355 and echoes the known exact versions; `install`
 * writes a `claude` reporting the version, except 9.9.9, which installs one that reports nothing.
 * Every call is appended to `calls`.
 */
function fakeNpm(installed: string | undefined) {
  const directory = mkdtempSync(path.join(root, "npm-"));
  const prefix = path.join(directory, "prefix");
  const npm = path.join(directory, "npm");
  const calls = path.join(directory, "calls");

  mkdirSync(path.join(prefix, "bin"), { recursive: true });

  const claude = (version: string) =>
    `#!/bin/sh\n${version === "9.9.9" ? "exit 1" : `echo '${version} (Claude Code)'`}\n`;

  if (installed !== undefined) {
    writeFileSync(path.join(prefix, "bin", "claude"), claude(installed));
    chmodSync(path.join(prefix, "bin", "claude"), 0o755);
  }

  writeFileSync(
    npm,
    `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(calls)}
case "$1" in
  view)
    case "$2" in
      @anthropic-ai/claude-code@latest) echo 2.1.355 ;;
      @anthropic-ai/claude-code@2.1.346|@anthropic-ai/claude-code@2.1.355|@anthropic-ai/claude-code@9.9.9) echo "\${2##*@}" ;;
      *) echo "npm error 404" >&2; exit 1 ;;
    esac ;;
  install)
    for last; do :; done
    version="\${last##*@}"
    bin="$4/bin/claude"
    if [ "$version" = 9.9.9 ]; then printf '%s' ${JSON.stringify(claude("9.9.9"))} > "$bin"
    else printf '#!/bin/sh\\necho "%s (Claude Code)"\\n' "$version" > "$bin"; fi
    chmod 755 "$bin" ;;
esac
`,
  );
  chmodSync(npm, 0o755);

  return {
    prefix,
    layer: ClaudeCode.layer({ prefix, npm }).pipe(Layer.provide(NodeServices.layer)),
    calls: () => readFileSync(calls, "utf8").trim().split("\n"),
  };
}

const install = (layer: Layer.Layer<ClaudeCode>, requested: string) =>
  Effect.runPromise(
    Effect.flatMap(ClaudeCode, (claude) => claude.install(requested)).pipe(
      Effect.result,
      Effect.provide(layer),
    ),
  );

const published = { latest: "2.1.355", "2.1.346": "2.1.346", "2.1.355": "2.1.355" };

const claudeContract: readonly [string, () => Layer.Layer<ClaudeCode>][] = [
  ["layer", () => fakeNpm("2.1.346").layer],
  ["layerTest", () => ClaudeCode.layerTest(published, "2.1.346")],
];

const success = (result: Result.Result<ClaudeCodeInstall, { readonly reason: string }>) =>
  Result.isSuccess(result) ? result.success : result.failure.reason;

describe.each(claudeContract)("ClaudeCode.%s", (_, layer) => {
  test("resolves a dist-tag to an exact version and reports what it replaced", async () => {
    expect(success(await install(layer(), "latest"))).toEqual({
      version: "2.1.355",
      previous: "2.1.346",
    });
  });

  test("installing the current version is a no-op success", async () => {
    expect(success(await install(layer(), "2.1.346"))).toEqual({
      version: "2.1.346",
      previous: "2.1.346",
    });
  });

  test("an unpublished version is refused", async () => {
    expect(success(await install(layer(), "0.0.1"))).toBe(
      "npm has no @anthropic-ai/claude-code@0.0.1",
    );
  });

  test("an argument that is neither a version nor a tag never reaches npm", async () => {
    expect(success(await install(layer(), "--registry=http://evil"))).toBe(
      "Give an exact version (X.Y.Z) or an npm dist-tag such as latest",
    );
  });
});

describe("ClaudeCode.layer", () => {
  test("installs into the prefix exactly as host setup does", async () => {
    const npm = fakeNpm("2.1.346");

    await install(npm.layer, "2.1.355");

    expect(npm.calls()).toEqual([
      "view @anthropic-ai/claude-code@2.1.355 version",
      `install --global --prefix ${npm.prefix} --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2.1.355`,
    ]);
  });

  test("a version that fails verification is replaced by the previous one", async () => {
    const npm = fakeNpm("2.1.346");

    expect(success(await install(npm.layer, "9.9.9"))).toBe(
      "Claude Code 9.9.9 did not install; 2.1.346 was reinstalled",
    );
    expect(npm.calls().at(-1)).toMatch(/@anthropic-ai\/claude-code@2\.1\.346$/);
    expect(success(await install(npm.layer, "2.1.346"))).toEqual({
      version: "2.1.346",
      previous: "2.1.346",
    });
  });

  test("a first install has no previous version", async () => {
    expect(success(await install(fakeNpm(undefined).layer, "latest"))).toEqual({
      version: "2.1.355",
      previous: undefined,
    });
  });
});

const GATEWAY = "http://sprite.internal/v1/gateway/github/conn";
const REPOSITORY = "o/remote";

/** A fake Connector gateway that records each request and answers with `respond`. */
function gateway(respond: (request: Request) => Response) {
  const requests: Request[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);

    requests.push(request);

    return respond(request);
  };

  const client = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.Fetch, fetch));

  return {
    requests,
    layer: PinRequests.layer(GATEWAY, REPOSITORY).pipe(Layer.provide(client)),
    discovered: PinRequests.layerDiscovered(REPOSITORY).pipe(Layer.provide(client)),
  };
}

const pin = (layer: Layer.Layer<PinRequests>, input: PinRequest) =>
  Effect.runPromise(
    Effect.flatMap(PinRequests, (pins) => pins.request(input)).pipe(
      Effect.result,
      Effect.provide(layer),
    ),
  );

const pinContract: readonly [string, () => Layer.Layer<PinRequests>][] = [
  ["layer", () => gateway(() => new Response(null, { status: 204 })).layer],
  [
    "layerTest",
    () =>
      Layer.unwrap(
        Effect.map(Ref.make<readonly PinRequest[]>([]), (requests) =>
          PinRequests.layerTest(requests, REPOSITORY),
        ),
      ),
  ],
];

describe.each(pinContract)("PinRequests.%s", (_, layer) => {
  test("a request returns the workflow's runs page", async () => {
    const result = await pin(layer(), { target: "opencode", version: "latest" });

    expect(Result.isSuccess(result) ? result.success : result.failure.reason).toEqual({
      runs: `https://github.com/${REPOSITORY}/actions/workflows/update-pins.yml`,
    });
  });

  test("a malformed version is refused", async () => {
    const result = await pin(layer(), { target: "claude-code", version: "1.0; rm -rf /" });

    expect(Result.isFailure(result) ? result.failure.reason : undefined).toBe(
      "Give an exact version (X.Y.Z) or an npm dist-tag such as latest",
    );
  });
});

describe("PinRequests.layer", () => {
  test("dispatches update-pins.yml on main through the gateway, without credentials", async () => {
    const fake = gateway(() => new Response(null, { status: 204 }));

    await pin(fake.layer, { target: "claude-code", version: "2.1.355" });

    const [request] = fake.requests;

    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(
      `${GATEWAY}/repos/${REPOSITORY}/actions/workflows/update-pins.yml/dispatches`,
    );
    expect(request?.headers.get("authorization")).toBeNull();
    expect(await request?.json()).toEqual({
      ref: "main",
      inputs: { target: "claude-code", version: "2.1.355" },
    });
  });

  test("a refused dispatch is a credential-safe error", async () => {
    const fake = gateway(
      () => new Response('{"message":"Resource not accessible"}', { status: 403 }),
    );

    const result = await pin(fake.layer, { target: "opencode", version: "latest" });

    expect(Result.isFailure(result) ? result.failure.reason : undefined).toBe(
      `GitHub refused to start update-pins.yml; check that the Brain's GitHub Connector can run workflows on ${REPOSITORY}`,
    );
  });

  test("discovers the Connector from the Sprite's gateway list", async () => {
    const fake = gateway((request) =>
      request.url.startsWith(SPRITE_GATEWAY_LIST)
        ? Response.json({ connections: [{ provider: "github", gateway_base_url: GATEWAY }] })
        : new Response(null, { status: 204 }),
    );

    const result = await pin(fake.discovered, { target: "opencode", version: "2.6.7" });

    expect(Result.isSuccess(result)).toBe(true);
    expect(fake.requests.at(-1)?.url).toBe(
      `${GATEWAY}/repos/${REPOSITORY}/actions/workflows/update-pins.yml/dispatches`,
    );
  });
});

describe("PinRequests.layerUnavailable", () => {
  test("explains that no Connector is configured", async () => {
    const result = await pin(PinRequests.layerUnavailable, {
      target: "opencode",
      version: "latest",
    });

    expect(Result.isFailure(result) ? result.failure.reason : undefined).toMatch(
      /No GitHub Connector is configured/,
    );
  });
});
