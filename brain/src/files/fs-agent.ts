/**
 * The fs agent: this machine's files served as `SandboxFilesRpcs` (newline-delimited JSON
 * RPC) on stdin/stdout. The Brain's agent file backend uploads the bundle to a Sandbox and
 * runs it over ssh; it exits when stdin closes. Bundled with its dependencies (Effect, and the
 * `glob` release FSUtil uses), so the Sandbox needs only `node`.
 */
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeStdio from "@effect/platform-node/NodeStdio";
import { Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { LocalFiles } from "./local.ts";
import { SandboxFilesHandlers, SandboxFilesRpcs } from "./rpc.ts";

RpcServer.layer(SandboxFilesRpcs).pipe(
  Layer.provide(SandboxFilesHandlers),
  Layer.provide(LocalFiles.layer),
  Layer.provide(RpcServer.layerProtocolStdio),
  Layer.provide(RpcSerialization.layerNdjson),
  Layer.provide(NodeStdio.layer),
  Layer.provide(NodeFileSystem.layer),
  Layer.launch,
  NodeRuntime.runMain,
);
