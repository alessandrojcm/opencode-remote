/**
 * THROWAWAY SPIKE — creates one labelled Devbox, exercises bash/write/read,
 * prints timing only, then deletes it. It never prints NSC_TOKEN.
 *
 * Run with the scoped spike token: `fnox exec -- pnpm probe:namespace`
 * Run with local `devbox login` browser credentials: `pnpm probe:namespace:browser`
 * Keep a failed/successful box for manual inspection: `--keep`.
 */
import { fromBearerToken } from "@namespacelabs/sdk/auth";
import { createDevboxClient, type Devbox } from "@namespacelabs/sdk/devbox";

const token = process.env.NSC_TOKEN;
const keep = process.argv.includes("--keep");
const useBrowserAuth = process.argv.includes("--browser-auth");

if (!token && !useBrowserAuth) {
  throw new Error("NSC_TOKEN is required; run this probe through `fnox exec --`.");
}

const client = useBrowserAuth
  ? createDevboxClient()
  : createDevboxClient({ tokenSource: fromBearerToken(token!) });
const name = `brain-devbox-spike-${Date.now().toString(36)}`;
let devbox: Devbox | undefined;

console.log(useBrowserAuth ? "Credential source: local devbox browser sign-in" : "Credential source: NSC_TOKEN via fnox");

async function measure<T>(label: string, operation: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  const result = await operation();
  console.log(`${label}: ${(performance.now() - startedAt).toFixed(0)} ms`);
  return result;
}

try {
  const createdDevbox = await measure("create and boot", () =>
    client.devboxes.create({
      name,
      imageName: "builtin:default",
      size: "s",
      ephemeral: true,
      labels: { "opencode-spike": "brain-to-devbox" },
    }),
  );
  devbox = createdDevbox;
  console.log(`Devbox: ${devbox.info.id} (${devbox.info.state})`);


  const bash = await measure("bash", () =>
    createdDevbox.exec(["sh", "-lc", "printf 'brain-to-devbox\\n'"]),
  );
  const edit = await measure("edit", () =>
    createdDevbox.exec([
      "sh",
      "-lc",
      "printf 'written-by-brain-to-devbox-spike\\n' > /tmp/brain-to-devbox-spike.txt",
    ]),
  );
  const read = await measure("read", () =>
    createdDevbox.exec(["sh", "-lc", "cat /tmp/brain-to-devbox-spike.txt"]),
  );

  for (const [label, result] of [
    ["bash", bash],
    ["edit", edit],
    ["read", read],
  ] as const) {
    if (result.exitCode !== 0) {
      throw new Error(`${label} exited ${String(result.exitCode)}: ${result.error ?? result.stderr}`);
    }
  }

  if (bash.stdout !== "brain-to-devbox\n" || read.stdout !== "written-by-brain-to-devbox-spike\n") {
    throw new Error("Devbox command output did not match the expected write/read round trip.");
  }

  console.log("Result: Devbox bash, edit, and read round trip succeeded.");
}  catch (e) {
  console.error(e)
}
finally {
  const createdDevbox = devbox;
  if (createdDevbox && !keep) {
    await measure("delete", () => createdDevbox.delete());
  } else if (createdDevbox) {
    console.log(`Kept Devbox for inspection: ${createdDevbox.info.id}`);
  }
  client.close();
}
