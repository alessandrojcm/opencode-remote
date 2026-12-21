# Blueprint and Project setup contract

Status: accepted design. Ticket 37 implements §1–§5 in `brain/src/lifecycle/` ([Projects and Blueprint builds](../brain/README.md#projects-and-blueprint-builds)); real Sprite, Connector and Doppler acceptance is still unverified.
Decision: [ticket 27](../.scratch/remote-opencode/issues/27-blueprint-contract.md), confirmed by the User on 2026-11-05.

This contract supersedes the earlier mandatory age encryption and Brain-to-Sandbox
Secret injection proposals. It keeps Config repo ownership, Brain-owned Project
setups and the work-preserving Reset boundary. Implementation belongs to tickets
37–39; resolving the decision does not assert Connector or lifecycle acceptance.

## 1. Blueprint definition

Experiment with **KDL 2**, one UTF-8 file per Blueprint at
`blueprints/<id>.kdl` in the Brain's OpenCode Config repo. One file contains one
`blueprint` node; its positional ID matches the filename. The product schema is
`schema=1`, separate from the KDL language version. The embedded installation
script keeps a definition self-contained. There are no image or checkpoint inputs.

The v1 application schema is:

| Node/property | Meaning |
|---|---|
| `blueprint "<id>" schema=1` | Root; one string ID and the supported schema number |
| `name "<text>"` | Required display name |
| `description "<text>"` | Optional display description |
| `input "<NAME>" default="<text>" required=#true` | Repeatable public string input; both properties are optional; `required` defaults to `#false` |
| `secret "<NAME>"` | Repeatable named Project setup requirement; contains no value or provider credential |
| `install "<script>"` | Required shell script; an empty script is valid for a Blueprint with no additional installation |

Input and Secret names use uppercase shell-variable identifiers. Input values
are strings; there are no implicit numeric/boolean conversions, interpolation
expressions or external script includes in the manifest. Inputs are supplied as
`BP_<NAME>` environment variables to installation and Project setup, never
substituted into script text. A declaration with `required=#true` must resolve to
an explicit value or its default. Reject unknown supplied input names.

Valid `blueprints/node.kdl` example:

```kdl
blueprint "node" schema=1 {
    name "Node application"
    description "Node toolchain for application Working copies"
    input "NODE_VERSION" default="26"
    input "APP_MODE" required=#true
    secret "DATABASE_URL"
    install #"""
        mise use --global "node@$BP_NODE_VERSION"
        """#
}
```

This illustrates the definition, not a verified installer or a promise that
`mise` is preinstalled. Product base setup supplies its own prerequisites;
Blueprint authors supply prerequisites for their installation script.

Invalid examples, each rejected before creating a Sprite:

```kdl
// Unsupported product schema.
blueprint "node" schema=2 { name "Node"; install "" }
```

```kdl
// Inputs are strings, not numbers.
blueprint "node" schema=1 {
    name "Node"
    input "NODE_VERSION" default=26
    install ""
}
```

```kdl
// Duplicate input names are not last-one-wins application configuration.
blueprint "node" schema=1 {
    name "Node"
    input "NODE_VERSION" default="24"
    input "NODE_VERSION" default="26"
    install ""
}
```

Malformed KDL, duplicate singleton nodes/properties, unknown nodes/properties,
missing required nodes, mismatched file/Blueprint IDs, invalid variable names,
duplicate Secret declarations, missing required input values and invalid shell
syntax are also validation errors. Display a credential-safe file/field or syntax
diagnostic. Validation is not execution and does not prove that installation
will succeed. No mandatory throwaway build or revived Smoke check is added.

## 2. Versions, Project setup and build snapshots

A Blueprint version is a SHA-256 hash of its **validated build definition**:
schema, installation script, input declarations/defaults/required flags and Secret
requirements. Hash decoded values, not KDL source bytes. KDL comments/formatting
outside string values, property/declaration ordering and display name/description
do not change the version. Script content changes do. Implement a deterministic
canonical encoding and contract tests; metadata changes are not executable changes.

The Brain-owned Project setup record contains:

- The selected Blueprint ID.
- Public input values resolving the Blueprint's declarations.
- A Project setup script, empty if unnecessary. It runs from the main Working
  copy and may invoke a repository script, such as `./scripts/setup.sh`.

The record is not committed to the application or Config repo. Track its revision
separately from the Blueprint version, including changes to input values or the
setup script. Editing it saves the desired configuration; it does not execute
commands, mutate the active Sandbox or initiate Reset.

At create/Reset admission, capture one validated Blueprint definition and one
resolved Project setup revision. All stages use that snapshot even if the Config
repo or desired setup changes during the build. Record the attempted versions
and each script's result, and successful versions only for completed scripts.
Failures must not be reported as successful installation.

Out-of-date comparison uses the active Sandbox's captured definition/setup
against the current desired definition/setup. A difference offers Reset; it never
performs one. A matching attempted version with a failed script is still a setup
warning, not a successful build. A missing or invalid desired Blueprint is a
configuration error; retain the active Sandbox and report that error rather than
guessing a version or destroying it.

## 3. Build order and availability

1. **Product base setup:** establish Connector configuration and routed execution,
   install the pinned fs agent, fnox and the product's fnox Lua Connector provider,
   and configure interactive shell activation on the actual login startup path.
   Do not install Doppler, GitHub, model-provider or Sprites management tokens in
   the Sandbox. Keep existing GitHub Connector base setup; Doppler/Secrets
   Connector admission requires explicit Project selection.
   On Sprites 2 the Sandbox is a fork of the Brain-prepared template, which already
   carries sshd, rsync, the pinned fs agent and fnox; base setup finds them in place
   ([brain/README.md](../brain/README.md#projects-and-blueprint-builds)). The template
   holds product prerequisites only: Blueprints customise each Sandbox after the fork,
   never the template.
2. **Checkout/restore:** clone the repository, or restore all Working copies at
   their original paths for Reset.
3. **Route:** route the Working copies' paths to the Sandbox. From here the
   Project is available: a Session may start while the scripts below still run.
4. **Blueprint installation:** run the captured install script from the home
   directory with public inputs and no Project Secrets. The repository is already
   checked out.
5. **Project setup:** run the captured Project script from the main Working copy.
   It can use Project-configured fnox explicitly if a noninteractive command
   needs Secrets.

The scripts run in the background after the route, under the build's hold and
still cancellable (ticket 78):
OpenCode's clients give up on a request after 60 s, and a client opening a new
Project waits for the route, not for the scripts. A Session that starts early may
see tools the scripts have not installed yet. Cancelling or interrupting the
scripts leaves the Project routed and available.

A Project created without a setup of its own (a repository picked in the client)
gets Blueprint `base` and a best-effort mise attempt (`mise trust --yes`, then
`mise install`). Either command may fail, since not every repository uses mise;
the script still succeeds and nothing reports the outcome. The agent installs
anything else from a Session.

Separate **Sandbox availability** from **setup success**. A Blueprint or Project
script's nonzero exit or runtime failure becomes a visible setup warning; it does
not prevent a reachable Sandbox with its Working copies from accepting a Session.
Run Project setup after an installation-script failure and allow the agent to
inspect and repair the available Sandbox. An unsuccessful fnox lookup must not
disable Secret-free repair commands. Explicit strict fnox invocations can fail the
particular command, while leaving the Sandbox available.

Fatal resource/transport/fs-agent failures or inability to clone/restore the
Working copies are different: they do not establish a usable Project. Account for
partial resources and report the failed stage. On Reset, a failed WIP push or
infrastructure/restore failure retains the old Sandbox and blocks destructive
cutover. Script warnings alone permit cutover after routing prerequisites and all
Working copies are restored. Destroy the old Sandbox only after the successful
switch. Existing interruption/discard consent, Session/history preservation and
loss of older revert history are unchanged.

There is no automatic replay of user scripts, automatic Reset or automatic
destruction of partial resources. Lifecycle implementation must bound execution
and expose cancellation/progress; concrete timeout defaults and retry/recovery
mechanics are implementation work, not a newly approved numerical policy here.

## 4. fnox and Secrets

**fnox is the Project's loader, not a new product-owned keystore.** Projects own
their `fnox.toml` and provider choices. Development-only defaults can be plaintext;
encryption is optional. If a Project chooses an encrypted provider, it owns its
key provisioning. The product neither generates Project age identities nor
copies the User's or Brain's private keys onto Sandboxes.

Live-service credentials, including production database access, live in Doppler
and are loaded through the fnox Lua provider calling the Sprites Connector
gateway. The provider sends no Doppler bearer token; the Connector holds that
credential. The Brain and explicitly selected Project Sandboxes may be admitted;
there is no blanket admission for every Sandbox. Configure the underlying Doppler
credential for the intended project/config and read scope. Hiding its token does
not prevent authorized Sandbox code from reading the application Secrets it grants.

Development is the default fnox profile. Live-service credentials require an
explicit profile selection; they are not pulled merely because a Sandbox is
created or reset. Profile selection is not authorization. A Sandbox already
admitted to a Connector can call the permitted provider independently of a profile.

Base setup enables `eval "$(fnox activate bash)"` for interactive Bash login
shells. fnox's prompt hook loads the active Project/profile's environment-enabled
Secrets, and child processes inherit them. Blueprint Secret requirements are
names/status metadata, **not an injection allowlist**: activation can load all
eligible entries in the Project/profile, not just those named by the Blueprint.
No automatic Brain-side decrypt-and-forward pipeline is added.

Noninteractive lifecycle and routed tool commands do not inherit an interactive
terminal's environment. A Project script/command can explicitly use fnox when
needed; activation alone does not populate every agent process. Ordinary repair
commands remain usable when fnox resolution fails. Existing profiles, env filtering,
prompt-boundary reload and caching semantics remain fnox's behavior, not stronger
product guarantees.

Secret values are absent from lifecycle RPC, Blueprint details and client-visible lists.
Keep values out of argv and diagnostic/persistent product state. Treat Project
setup scripts as Secret-capable: they can call fnox and print or transform values.
Use stage/timing/exit status for product progress rather than retaining/displaying
raw setup stdout/stderr as credential-safe diagnostics. Project code can read
or disclose values it receives; activation does not promise runtime isolation.

The Brain's system-token handling and OpenCode/provider credentials keep their
existing boundaries. Ticket 36's implemented Project Secret RPC is age-specific,
not a generic plaintext/Doppler provider manager. Existing encrypted files and
Secret APIs remain in place without automatic deletion, re-encryption or migration.
Settings must distinguish supported operations from Project-owned fnox workflows.

## 5. Lifecycle and UI data contract

> **2026-12-07:** there is no product UI any more ([ADR 0005](adr/0005-stock-opencode-clients-through-cloudflare-one.md)); these operations are to be exposed as agent tools ([ticket 57](../.scratch/remote-opencode/issues/57-brain-operations-as-agent-tools.md)). The data each operation returns still applies.

Ticket 37 defines additive typed RPCs at the Brain control Location with these
inputs/outputs, rather than inventing a format in the component:

| Operation/view | Required data |
|---|---|
| Blueprint discovery/details | ID, name/description, computed version, input declarations, Secret requirement names, validation errors, Projects using it |
| Create Project | Selected repository, Blueprint ID, public input values and optional Project script; output stable Project/operation identity and observable stages |
| Edit Project setup | Explicit Project, desired Blueprint/inputs/script; output saved revision, validation errors and out-of-date status; no execution |
| Project/Sandbox status | Desired and captured Blueprint/setup versions, generation/mapping, infrastructure readiness, per-script attempted/successful result, warnings/fatal stage, operation progress |
| Reset/removal | Existing explicit User authority, busy Session/hold warnings, interruption/discard and separate history-deletion choices; output WIP/restore/switch progress and resource accounting |
| fnox status | Explicit Project scope, configured profile and requirement names/status only; no values or provider management tokens |

A ready status with warnings is different from a successfully completed
Blueprint/setup. Read-only Blueprint details show versions, requirements, usage
and out-of-date indicators. Non-Project Sessions and “Edit in a Session” remain
deferred.

## 6. Implementation and evidence boundaries

The [fnox/Connector research](../.scratch/remote-opencode/research/fnox-sprites-connectors.md)
checks fnox 1.40.0, its Lua API, interactive activation and Doppler CLI token
preflight against primary sources. Lua is the accepted integration direction;
its actual Connector/Doppler operation is **not yet tested**. The native Doppler
CLI wrapper is not an established tokenless replacement.

Ticket 37 owns parser/schema/version tests, base fnox/Lua installation and scoped
Connector integration. Ticket 38 owns failure-safe WIP/restore/cutover and script
warning acceptance. Ticket 39 owns browser evidence for these distinct states.
Local tests must use fixture values and fake provider/transport boundaries; real
Sprite/Connector proof stays opt-in and separately authorized. This document
grants no live resource creation, Connector policy change or production access.

Still deferred: mandatory temporary builds, automatic key/Secret management,
automatic migration of ticket 36 storage, and generic ambient injection into
noninteractive processes/Previews. No parser dependency is installed by this
decision. KDL syntax follows the [KDL 2 specification](https://kdl.dev/spec/).
