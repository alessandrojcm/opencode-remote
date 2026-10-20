import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import type { Sandbox } from "../src/core.ts";

/**
 * The disk holding the contract's fixture directory, seen independently of the implementation
 * under test. `create` makes a fresh directory containing `dir/a.txt` ("alpha") and returns its
 * real path.
 */
export interface ContractDisk {
  readonly create: () => Promise<string>;
  readonly readText: (file: string) => Promise<string>;
  readonly remove: (directory: string) => Promise<void>;
}

/** This machine's disk: the default, for implementations whose files are local. */
export const localDisk: ContractDisk = {
  create: async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sandbox-contract-")));

    mkdirSync(path.join(root, "dir"));
    writeFileSync(path.join(root, "dir", "a.txt"), "alpha");

    return root;
  },
  readText: async (file) => readFileSync(file, "utf8"),
  remove: async (directory) => rmSync(directory, { recursive: true, force: true }),
};

/**
 * One behaviour contract for every `@remote-opencode/sandbox` implementation. `open` receives a
 * fresh directory on `disk` (this machine unless given); a routed implementation runs it through
 * its remote seams.
 */
export function sandboxContract(
  name: string,
  open: (directory: string) => Sandbox,
  expected: { readonly remote: boolean; readonly host: string },
  disk: ContractDisk = localDisk,
) {
  describe(name, () => {
    let root = "";
    let box: Sandbox;

    beforeAll(async () => {
      root = await disk.create();
      box = open(root);
    });

    afterAll(() => disk.remove(root));

    test("reports where it runs", () => {
      expect(box.remote).toBe(expected.remote);
      expect(box.host).toBe(expected.host);
      expect(box.directory).toBe(root);
    });

    test("reads, writes, lists and stats relative to its directory", async () => {
      expect(await box.readText("dir/a.txt")).toBe("alpha");
      await box.write("dir/b.txt", "beta");
      expect(await disk.readText(path.join(root, "dir", "b.txt"))).toBe("beta");
      await box.write("dir/c.bin", new Uint8Array([0, 255]));
      expect([...(await box.read("dir/c.bin"))]).toEqual([0, 255]);

      expect((await box.list("dir")).toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: "a.txt", type: "file" },
        { name: "b.txt", type: "file" },
        { name: "c.bin", type: "file" },
      ]);

      const info = await box.stat("dir");
      expect(info.type).toBe("directory");
      expect((await box.stat("dir/a.txt")).size).toBe(5);
    });

    test("carries node's errno codes", async () => {
      await expect(box.readText("missing.txt")).rejects.toMatchObject({ code: "ENOENT" });
      await expect(box.readText("dir")).rejects.toMatchObject({ code: "EISDIR" });
    });

    test("runs argv without a shell and strings through sh -c", async () => {
      expect(await box.run(["printf", "%s|", "a b", "$HOME"])).toEqual({
        code: 0,
        stdout: "a b|$HOME|",
        stderr: "",
      });

      const shell = await box.run("pwd; echo oops >&2; exit 3");
      expect(shell).toEqual({ code: 3, stdout: `${root}\n`, stderr: "oops\n" });
    });

    test("uses cwd, env and stdin", async () => {
      expect((await box.run("pwd", { cwd: "dir" })).stdout).toBe(`${path.join(root, "dir")}\n`);

      expect((await box.run(["sh", "-c", "echo $PROBE"], { env: { PROBE: "x y" } })).stdout).toBe(
        "x y\n",
      );

      expect((await box.run(["cat"], { stdin: "from string" })).stdout).toBe("from string");

      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode("from "));
          controller.enqueue(new TextEncoder().encode("stream"));
          controller.close();
        },
      });

      expect((await box.run(["cat"], { stdin: stream })).stdout).toBe("from stream");
      expect((await box.run(["cat"])).stdout).toBe("");
    });

    test("reports a missing command or cwd as 127", async () => {
      expect((await box.run(["definitely-not-a-command-31"])).code).toBe(127);
      expect((await box.run(["true"], { cwd: "no-such-dir" })).code).toBe(127);
    });

    test("streams stdout before the process exits", async () => {
      const execution = box.exec("echo first; sleep 2; echo second");
      const reader = execution.stdout.getReader();
      const started = Date.now();
      const first = await reader.read();

      expect(new TextDecoder().decode(first.value)).toBe("first\n");
      expect(Date.now() - started).toBeLessThan(1500);
      execution.kill();
      await reader.cancel();
      await execution.exited;
    });

    test("aborting kills the process", async () => {
      const controller = new AbortController();
      const execution = box.exec(["sleep", "10"], { signal: controller.signal });

      setTimeout(() => controller.abort(), 100);
      expect(await execution.exited).toBe(143);
    });
  });
}
