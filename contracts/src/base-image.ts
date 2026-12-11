/**
 * The base container image of the Brain and Sandbox Sprites (`images/base/`), built by the
 * `Base image` workflow and pinned here as `repository:tag@sha256:digest`. This is the only pin:
 * `tooling/sprites-tokens.ts` creates the Sandbox template and the deployment hosts from it.
 *
 * `ref` is null until the first build on main is pinned; Sprites are then created from the
 * Sprites base image, as before. To bump it, copy the reference from the workflow run's summary
 * into `ref` in a pull request (`images/base/README.md`). A Sprite's image is fixed at creation,
 * so a new pin applies only to Sprites created afterwards.
 */
/** Where the base image is published, and the reference Sprites are created from. */
export interface BaseImagePin {
  readonly repository: string;
  /** `repository:tag@sha256:digest`, or null for the stock Sprites image. */
  readonly ref: string | null;
}

export const BaseImage: BaseImagePin = {
  repository: "ghcr.io/alessandrojcm/remote-opencode-base",
  ref: "ghcr.io/alessandrojcm/remote-opencode-base:sha-700f6a37f9f1@sha256:2ed8e586c23c8520e84d2e547ef7aca3981ba32f53c5fd2c7d00e5d69aacf936",
};

/** A pinned reference: the repository, an explicit tag other than `latest`, and a digest. */
export const BASE_IMAGE_REF =
  /^([a-z0-9.-]+(?:\/[a-z0-9._-]+)+):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})@sha256:[a-f0-9]{64}$/;

/** Whether `ref` is a pin of `repository` that Sprites accepts (explicit tag, never `latest`). */
export function isBaseImageRef(repository: string, ref: string) {
  const match = BASE_IMAGE_REF.exec(ref);

  return match !== null && match[1] === repository && match[2] !== "latest";
}
