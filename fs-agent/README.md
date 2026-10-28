# Remote OpenCode filesystem agent

`@alessandrojcm/remote-opencode-fs-agent` serves the Sandbox filesystem to the
Brain over newline-delimited Effect RPC on stdin/stdout. It has full filesystem
access as its operating-system user: launch it only through a trusted transport,
not as a public network endpoint.

The `remote-opencode-fs-agent` executable is one self-contained bundle. It needs
Node, but no runtime npm dependencies. It writes a single JSON startup report
containing `protocolVersion` to stderr before serving RPC; stdout contains only
RPC messages. Closing stdin terminates the process.

The package root exports the shared `SandboxFilesRpcs` contract, protocol version
constant and file adapters for the Brain. That library entry uses the exact
optional Effect peer declared in `package.json`; CLI-only installs do not install
it. The package version, not the protocol version, identifies an install.

Releases are public and immutable. Pin an exact package version; downloading and
running the executable requires no npm credentials. Publication belongs to the
repository's trusted GitHub Actions workflow, never to a Sandbox.

For development, build this workspace before consumers. Normal tests pack and
install the real tarball into an isolated directory, then exercise the installed
executable and stdio RPC without installing Effect. Registry publication and
real-Sandbox installation are separate live checks.
