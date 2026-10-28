#!/usr/bin/env node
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
import { SANDBOX_FILES_PROTOCOL_VERSION, SandboxFilesHandlers, SandboxFilesRpcs } from "./rpc.ts";

// effect-boundary: Node process entrypoint reports its protocol before the ndjson RPC stream.
function reportStartup() {
  process.stderr.write(`${JSON.stringify({ protocolVersion: SANDBOX_FILES_PROTOCOL_VERSION })}\n`);
}

// effect-boundary: Node process entrypoint must terminate when its stdio RPC peer closes stdin.
function terminateOnEof() {
  process.stdin.once("end", () => process.exit(0));
}

reportStartup();

terminateOnEof();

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
