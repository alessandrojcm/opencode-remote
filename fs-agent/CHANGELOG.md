# @alessandrojcm/remote-opencode-fs-agent

## 0.3.2

### Patch Changes

- Point `repository.url` at the renamed GitHub repository, `alessandrojcm/opencode-remote`, which npm trusted publishing requires to match.

## 0.3.1

### Patch Changes

- e221d28: Rebuild with TypeScript 7.0.2: the packed type declarations and manifest changed, with no runtime or protocol change.

## 0.3.0

### Minor Changes

- Align the optional Effect peer with OpenCode 2.4.3 (Effect 4.1.0). Directory entries now use Effect's `FileSystem.readDirectoryEntries` types (`File`, `Directory`, `SymbolicLink`, …), `glob` accepts `dot`, and `scan` accepts `ignore`; the filesystem protocol is version 3. `EntryType` and `DirectoryEntry` are no longer exported.

## 0.2.0

### Minor Changes

- Align the optional Effect peer with the embedded Brain's OpenCode release and update the filesystem protocol for bigint metadata and lstat.

## 0.1.2

### Patch Changes

- 1a6bf7e: Restore the executable mode of the `remote-opencode-fs-agent` bin in the published tarball, which 0.1.1 lost in the release workflow's artifact transfer.

## 0.1.1

### Patch Changes

- bbc418a: Document credential-free public installs and trusted publishing ownership.
