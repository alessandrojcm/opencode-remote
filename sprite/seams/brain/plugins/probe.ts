/**
 * THROWAWAY SPIKE (ticket 24): `brain.probe`, a guarded Brain plugin with an RPC
 * method and a tool, so the probe can see where it runs and which version runs.
 * The hot-reload test rewrites PROBE_VERSION (and can break the file on purpose).
 */
import { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"
import { sandbox } from "@remote-opencode/sandbox"
import { SERVER_VERSION, type BrainHost } from "../host"

export const serverVersion = SERVER_VERSION
const PROBE_VERSION = "v1"
const BREAK_SETUP = false

const str = { type: "string" } as const
const BrainProbe = Rpc.define({
  id: "brain.probe",
  events: {},
  methods: {
    whoami: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { directory: str, version: str, instance: str, startedAt: str },
        required: ["directory", "version", "instance", "startedAt"],
        additionalProperties: false,
      },
    },
    project: {
      input: { type: "object", properties: { project: str }, required: ["project"], additionalProperties: false },
      output: {
        type: "object",
        properties: { called: str, project: str, remote: { type: "boolean" }, host: str, entries: { type: "array", items: str } },
        required: ["called", "project", "remote", "host", "entries"],
        additionalProperties: false,
      },
    },
  },
})

export default (host: BrainHost) =>
  Plugin.define({
    id: "brain.probe",
    setup: async (ctx) => {
      const instance = crypto.randomUUID().slice(0, 8)
      const startedAt = new Date().toISOString()
      const directory = ctx.location.directory
      host.log("brain.probe", "setup", { version: PROBE_VERSION, instance, directory })
      if (BREAK_SETUP) throw new Error(`brain.probe ${PROBE_VERSION} setup broken on purpose`)
      await ctx.rpc.register(BrainProbe, {
        whoami: async () => ({ directory, version: PROBE_VERSION, instance, startedAt }),
        project: async (input) => {
          // JSON Schema inputs arrive as unknown; the RPC layer has validated the shape.
          const { project } = input as { project: string }
          const box = sandbox(project)
          const entries = (await box.list(".")).map((entry: { name: string }) => entry.name).sort()
          return { called: directory, project, remote: box.remote, host: box.host, entries }
        },
      })
      await ctx.tool.transform((tools) => {
        tools.add({
          name: "brain_probe",
          options: { codemode: false },
          description: "Reports which brain.probe version is loaded. Call it when asked to run the brain probe.",
          input: Schema.Struct({}),
          output: Schema.Struct({ report: Schema.String }),
          execute: async () => {
            const report = JSON.stringify({ version: PROBE_VERSION, instance, directory })
            return { output: { report }, content: report }
          },
        })
      })
      return () => host.log("brain.probe", "cleanup", { version: PROBE_VERSION, instance, directory })
    },
  })
