/**
 * The Sprites 2 setup that joins the Brain to its Sandboxes over the internal network. The root
 * token makes it once (`tooling/sprites-tokens.ts setup`); the Brain's restricted child token
 * can neither label Sprites nor create grants, so it only relies on it:
 *
 * - an org service grant `grant` lets Sprites labelled `brainLabel` reach the `service` of
 *   Sprites labelled `sandboxLabel`;
 * - the Brain's Sprite carries `brainLabel`;
 * - the Sandbox template carries `sandboxLabel`, and every fork of it inherits the label
 *   (the Brain checkpoints it and forks it per Project).
 */
export const SandboxNetwork = {
  grant: "remote-opencode-sshd",
  service: "sshd",
  brainLabel: "remote-opencode-brain",
  sandboxLabel: "remote-opencode-sandbox",
  template: "sbx-template",
} as const;
