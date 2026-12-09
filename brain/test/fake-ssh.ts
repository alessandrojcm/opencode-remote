import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * A fake `ssh` for local routing tests: it records the host and remote line it was asked to
 * run, then runs the line locally with `sh -c`, exactly as sshd would hand it to the remote
 * shell. The "Sandboxes" therefore share this machine's disk; tests assert where each call was
 * sent, not physical isolation (that needs real Sprites).
 *
 * It exists for the ssh transport Layer's own tests: give that Layer `{ command }` rather than
 * putting the fake on PATH. Tests of anything above the transport provide
 * `SandboxTransports.layerLocal` instead.
 */
export interface FakeSsh {
  readonly bin: string;
  /** The fake `ssh` executable, for `SandboxTransports.layer(() => ({ command }))`. */
  readonly command: string;
  readonly log: string;
  readonly calls: () => readonly { readonly host: string; readonly line: string }[];
  readonly env: Readonly<Record<string, string>>;
}

export function createFakeSsh(): FakeSsh {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "fake-ssh-")));
  const bin = path.join(root, "bin");
  const log = path.join(root, "calls.jsonl");

  mkdirSync(bin);
  writeFileSync(log, "");

  writeFileSync(
    path.join(bin, "ssh"),
    `#!/bin/sh
# Skip ssh options (with their arguments), take the host, join the rest like ssh does.
while [ $# -gt 0 ]; do
  case "$1" in
    -T|-tt|-t) shift ;;
    -[BbcDEeFIiJLlmOoPpQRSWw]) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
host="$1"; shift
line="$*"
node -e 'process.stdout.write(JSON.stringify({host:process.argv[1],line:process.argv[2]})+"\\n")' "$host" "$line" >> "${log}"
FAKE_SANDBOX="$host" exec sh -c "$line"
`,
  );

  chmodSync(path.join(bin, "ssh"), 0o755);

  return {
    bin,
    command: path.join(bin, "ssh"),
    log,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line)),
  };
}

/** Puts the fake ssh first on this process's PATH (for in-process seams). */
export function useFakeSsh(fake: FakeSsh) {
  process.env.PATH = fake.env.PATH;
}
