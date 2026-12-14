/**
 * The workerd test bed for the Sprites client's workerd transport (`ExecSocket.layerFetch`,
 * `test/sprites.test.ts`). Nothing deploys this Worker; the relay runs on Fly (`relay/`).
 */
// effect-boundary: the Workers fetch export
export default {
  fetch: () => new Response("Not found", { status: 404 }),
} satisfies ExportedHandler;
