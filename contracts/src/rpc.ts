import { Schema } from "effect";

export { Rpc } from "@opencode/schema/rpc";

/** Control operations always boot/use this Location, even before any Project exists. */
export const brainDirectory = "/srv/brain";

/** Feature schemas spread these fields; Project identity is never a Location override. */
export const ProjectArgument = Schema.Struct({ project: Schema.NonEmptyString });
