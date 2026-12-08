import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  SessionMessage,
  Form,
  Permission,
  Model,
  Agent,
  Command,
  Skill,
} from "@opencode/client/effect";
import type { Schema } from "effect";
import { clientVersion } from "../../src/lib/session/version.js";

export const directory = "/projects/one";
export const sessionID = "ses_one";
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

/** `session.create` body keys the Worker admits (`worker/src/gateway-policy.ts`). */
const gatewaySessionCreateKeys = ["title", "agent", "model", "metadata", "location", "permissions"];

interface FixtureSelection {
  model?: Schema.Codec.Encoded<typeof Model.Ref>;
  agent?: string;
}

interface FixtureServer {
  intercept?: (request: Request) => Response | Promise<Response> | undefined;
}

interface FixtureEventData {
  readonly sessionID?: string;
  readonly assistantMessageID?: string;
  readonly ordinal?: number;
  readonly delta?: string;
}

export function fixtureBrain() {
  let running = false;
  let sequence = 0;
  let selectedID = sessionID;
  const selection: FixtureSelection = {};
  const requests: Request[] = [];
  const server: FixtureServer = {};
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();

  const messages: Schema.Codec.Encoded<typeof SessionMessage.Info>[] = [
    { id: "msg_first", type: "user", text: "Review the routing boundary", time: { created: 1 } },
  ];

  const permissions: Schema.Codec.Encoded<typeof Permission.Request>[] = [];
  const forms: Schema.Codec.Encoded<typeof Form.Info>[] = [];
  const models: Schema.Codec.Encoded<typeof Model.Info>[] = [];
  const agents: Schema.Codec.Encoded<typeof Agent.Info>[] = [];
  const commands: Schema.Codec.Encoded<typeof Command.Info>[] = [];
  const skills: Schema.Codec.Encoded<typeof Skill.Info>[] = [];

  const session = () => ({
    id: selectedID,
    ...selection,
    projectID: "project_one",
    title: "Routing review",
    location: { directory },
    time: { created: 1, updated: running ? 3 : 1, idle: running ? undefined : 2 },
    cost: 0,
    tokens,
  });

  const emit = (type: string, data: FixtureEventData = {}) => {
    const event = {
      id: `evt_${++sequence}`,
      created: sequence,
      type,
      data,
      location: { directory },
      durable: { aggregateID: sessionID, seq: sequence, version: 1 },
    };

    for (const stream of streams)
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    const intercepted = server.intercept?.(request);

    if (intercepted) return intercepted;
    const path = new URL(request.url).pathname.replace("/api/oc", "");

    if (path === "/api/event") {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.add(controller);
          request.signal.addEventListener(
            "abort",
            () => {
              if (streams.delete(controller)) controller.close();
            },
            { once: true },
          );
        },
        cancel() {
          streams.clear();
        },
      });

      queueMicrotask(() => {
        emit("server.connected");
      });

      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }

    if (path === "/api/info")
      return Response.json({ version: clientVersion, pid: 1, urls: [], paths: { tmp: "/tmp" } });

    if (path === "/api/project")
      return Response.json([
        {
          id: "project_one",
          canonical: directory,
          name: "Remote OpenCode",
          sandboxes: [],
          time: { created: 1, updated: 1, active: 1 },
        },
      ]);

    if (path === "/api/agent" || path === "/api/model")
      return Response.json({
        location: { directory },
        data: path === "/api/model" ? models : agents,
      });

    if (path === "/api/command" || path === "/api/skill")
      return Response.json({
        location: { directory },
        data: path === "/api/command" ? commands : skills,
      });

    if (path.endsWith("/command") || path.endsWith("/shell")) {
      running = true;
      emit("session.execution.started", { sessionID });

      return new Response(null, { status: 204 });
    }

    if (path.endsWith("/compact"))
      return Response.json({
        location: { directory },
        data: {
          id: "msg_compact",
          sessionID,
          type: "compaction",
          payload: {},
          delivery: "steer",
          time: { created: 3 },
        },
      });

    if (path === "/api/session" && request.method === "POST") {
      // Mirrors the gateway's deny-by-default `session.create` body allowlist: any other key,
      // even null, and any other Location is rejected before reaching the Brain.
      const body = await request.clone().json();

      if (
        Object.keys(body).some((key) => !gatewaySessionCreateKeys.includes(key)) ||
        body.location?.directory !== directory
      )
        return new Response("Forbidden", { status: 403 });

      selectedID = "ses_new";

      return Response.json({ location: { directory }, data: session() });
    }

    if (path === "/api/session") return Response.json({ data: [session()], cursor: {} });

    if (path.endsWith("/agent") && request.method === "POST") {
      selection.agent = (await request.json()).agent;

      return new Response(null, { status: 204 });
    }

    if (path.endsWith("/model") && request.method === "POST") {
      selection.model = (await request.json()).model;

      return new Response(null, { status: 204 });
    }

    if (path === "/api/session/active")
      return Response.json({ data: running ? { [sessionID]: { type: "running" } } : {} });

    if (path.endsWith("/prompt")) {
      const body = await request.json();
      messages.push({ id: "msg_prompt", type: "user", text: body.text, time: { created: 3 } });
      running = true;
      emit("session.execution.started", { sessionID });

      return Response.json({
        location: { directory },
        data: {
          id: "msg_inbox",
          sessionID,
          type: "user",
          payload: { text: body.text },
          delivery: "steer",
          time: { created: 3 },
        },
      });
    }

    if (path.endsWith("/interrupt")) {
      running = false;
      emit("session.execution.interrupted", { sessionID });

      return Response.json({ interrupted: true });
    }

    if (path.endsWith("/message")) return Response.json({ data: messages, cursor: {} });

    if (path.endsWith("/permission"))
      return Response.json({ location: { directory }, data: permissions });

    if (path.endsWith("/form")) return Response.json({ location: { directory }, data: forms });

    if (path.includes("/permission/") && path.endsWith("/reply")) {
      permissions.splice(0);

      return new Response(null, { status: 204 });
    }

    if (path.includes("/form/") && path.endsWith("/reply")) {
      forms.splice(0);

      return new Response(null, { status: 204 });
    }

    if (path === `/api/session/${selectedID}`)
      return Response.json({ location: { directory }, data: session() });

    return new Response("Fixture route missing", { status: 404 });
  };

  return {
    requests,
    emit,
    messages,
    session,
    server,
    permissions,
    forms,
    models,
    agents,
    commands,
    skills,
    get connections() {
      return streams.size;
    },
    get running() {
      return running;
    },
    end() {
      for (const stream of streams) stream.close();
      streams.clear();
    },
    layer: FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
  };
}
