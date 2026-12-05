import { readFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { runHeadless } from "../src/agent/headless.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it("declines writes unless the caller gave explicit edit permission", async () => {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream(({ body }, res) => {
    const messages = body.messages as Array<{ role: string }>;
    if (messages.some(({ role }) => role === "tool")) {
      replyJson(res, 200, chatJson("Done"));
      return;
    }
    replyJson(res, 200, {
      ...chatJson(""),
      choices: [{ index: 0, message: { role: "assistant", tool_calls: [{
        id: "write-note", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "note.txt", content: "hello\n" }) },
      }] }, finish_reason: "tool_calls" }],
    });
  });
  cleanup.push(upstream.close);
  const config = testConfig();
  const catalog = testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" });
  const gateway = await startEmbeddedGateway({ load: async () => ({ config, catalog, keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
  const options = { executor, gateway, lang: "en" as const, prompt: "Create note.txt containing hello." };
  expect((await runHeadless(options)).code).toBe(3);
  await expect(readFile(project.path("note.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await runHeadless({ ...options, allowEdits: true })).code).toBe(0);
  expect(await readFile(project.path("note.txt"), "utf8")).toBe("hello\n");
});
