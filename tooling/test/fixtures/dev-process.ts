import { startLocalGateway } from "../../dev-runtime.ts";
import { serveFrontend } from "../../dev-process.ts";

const gateway = await startLocalGateway({
  credentials: {
    origin: "https://brain-fixture.sprites.app",
    spriteToken: "fixture",
    password: "fixture",
  },
});

console.log(`Local gateway ready at ${gateway.origin}`);

await serveFrontend(gateway);
