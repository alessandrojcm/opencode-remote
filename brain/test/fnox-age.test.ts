import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { expect, test } from "vite-plus/test";
import { FnoxAge, FnoxAgeError } from "../src/config-repos/fnox-age.ts";

test("real fnox age encryption uses a FIFO stdin and preserves values without placing them in argv", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fnox-age-test-"));
  const binary = execFileSync("which", ["fnox"], { encoding: "utf8" }).trim();
  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  const identity = path.join(root, "identity");
  const argvLog = path.join(root, "argv");
  const wrapper = path.join(root, "fnox wrapper");
  const secret = "local-test-only-SECRET\n\n";
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", identity]);
  const recipient = readFileSync(`${identity}.pub`, "utf8").trim();
  writeFileSync(
    wrapper,
    `#!${python}
import os
import stat
import sys

if "set" in sys.argv and not stat.S_ISFIFO(os.fstat(0).st_mode):
    print("fnox stdin must be a FIFO", file=sys.stderr)
    sys.exit(1)

with open(${JSON.stringify(argvLog)}, "w") as log:
    log.write("\\n".join(sys.argv[1:]))

os.execv(${JSON.stringify(binary)}, [${JSON.stringify(binary)}, *sys.argv[1:]])
`,
    {
      mode: 0o700,
    },
  );

  const runtime = ManagedRuntime.make(
    FnoxAge.layer(wrapper).pipe(Layer.provide(NodeServices.layer)),
  );

  try {
    const ciphertext = await runtime.runPromise(
      Effect.flatMap(FnoxAge, (fnox) => fnox.encrypt([recipient], Redacted.make(secret))),
    );

    expect(ciphertext).not.toContain(secret);
    expect(readFileSync(argvLog, "utf8")).not.toContain(secret);
    const config = path.join(root, "fnox.toml");
    writeFileSync(
      config,
      `[providers.age]\ntype = "age"\nkey_file = ${JSON.stringify(identity)}\nrecipients = ${JSON.stringify([recipient])}\n[secrets]\nSECRET = { provider = "age", value = "${ciphertext}" }\n`,
    );

    const decrypted = execFileSync(
      binary,
      ["--no-daemon", "--non-interactive", "-c", config, "get", "SECRET"],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: root, FNOX_CONFIG_DIR: root, FNOX_AGE_KEY_FILE: identity },
      },
    );

    expect(decrypted).toBe(`${secret}\n`);

    const decoded = await runtime.runPromise(
      Effect.flatMap(FnoxAge, (fnox) => fnox.decrypt(config, "SECRET")),
    );

    expect(Redacted.value(decoded)).toBe(secret);
    expect(readFileSync(argvLog, "utf8")).not.toContain(secret);
    await expect(
      runtime.runPromise(
        Effect.flatMap(FnoxAge, (fnox) => fnox.encrypt(["bad-recipient"], Redacted.make(secret))),
      ),
    ).rejects.toThrow("Unable to encrypt");
  } finally {
    await runtime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("fnox failure does not return stderr or the supplied value", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fnox-age-failure-"));
  const wrapper = path.join(root, "failed-fnox");
  const secret = "local-only-failure-value";
  writeFileSync(wrapper, "#!/bin/sh\ncat >&2\nexit 1\n", { mode: 0o700 });

  const runtime = ManagedRuntime.make(
    FnoxAge.layer(wrapper).pipe(Layer.provide(NodeServices.layer)),
  );

  try {
    const result = await runtime.runPromise(
      Effect.flatMap(FnoxAge, (fnox) => fnox.encrypt(["age1example"], Redacted.make(secret))).pipe(
        Effect.flip,
      ),
    );

    expect(result.reason).not.toContain(secret);
    expect(String(result)).not.toContain(secret);
  } finally {
    await runtime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["real", "memory"] as const)(
  "FnoxAge %s layer follows the same safe output contract",
  async (backend) => {
    const secret = "local-contract-value";
    const root = mkdtempSync(path.join(os.tmpdir(), "fnox-contract-"));
    const identity = path.join(root, "key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", identity]);
    const recipient = readFileSync(`${identity}.pub`, "utf8").trim();

    const fake = FnoxAge.layerTest((recipients) =>
      recipients.length === 0
        ? Effect.fail(
            new FnoxAgeError({ reason: "Unable to encrypt Secret with fnox age provider" }),
          )
        : Effect.succeed(
            Buffer.from("age-encryption.org/v1\nfixture-ciphertext").toString("base64"),
          ),
    );

    const layer =
      backend === "memory"
        ? fake
        : FnoxAge.layer(execFileSync("which", ["fnox"], { encoding: "utf8" }).trim()).pipe(
            Layer.provide(NodeServices.layer),
          );

    const runtime = ManagedRuntime.make(layer);

    try {
      const output = await runtime.runPromise(
        Effect.flatMap(FnoxAge, (fnox) => fnox.encrypt([recipient], Redacted.make(secret))),
      );

      expect(Buffer.from(output, "base64").toString()).toMatch(/^age-encryption\.org\/v1\n/);
      expect(output).not.toContain(secret);
      await expect(
        runtime.runPromise(
          Effect.flatMap(FnoxAge, (fnox) => fnox.encrypt([], Redacted.make(secret))),
        ),
      ).rejects.toThrow("Unable to encrypt");
    } finally {
      await runtime.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
