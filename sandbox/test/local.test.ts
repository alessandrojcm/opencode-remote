import { sandbox } from "../src/index.ts";
import { sandboxContract } from "./contract.ts";

sandboxContract("local @remote-opencode/sandbox", sandbox, { remote: false, host: "local" });
