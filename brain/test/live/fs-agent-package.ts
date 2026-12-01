import { pinnedFsAgent, type FsAgentPackage } from "../../src/files/sandbox-fs-agent.ts";

/**
 * The published pin by default, or a package tarball already present on the Sandbox for a
 * pre-publication live run. The tarball must carry the same version as the Brain pin.
 */
export const liveFsAgent: FsAgentPackage = {
  ...pinnedFsAgent,
  spec: process.env.BRAIN_LIVE_FS_AGENT_PACKAGE ?? pinnedFsAgent.spec,
};
