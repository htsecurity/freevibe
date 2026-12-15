// Tiny, read-only MCP example. No network, subprocesses or filesystem access.
import { createInterface } from "node:readline";
const query = {
  name: "consultar_pista",
  description: "Consulta la disponibilidad de la pista de ejemplo a una hora. Read the sample court schedule for an hour. Demo data only.",
  inputSchema: { type: "object", properties: { hora: { type: "string", description: "HH:MM, 24-hour time" } }, required: ["hora"], additionalProperties: false },
};
function respond(request) {
  switch (request.method) {
    case "initialize": return { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "Freevibe demo", version: "1.0" } };
    case "tools/list": return { tools: [query] };
    case "tools/call": {
      const hour = request.params?.arguments?.hora;
      if (request.params?.name !== query.name || typeof hour !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(hour)) {
        return { isError: true, content: [{ type: "text", text: "Use hora in HH:MM format." }] };
      }
      const occupied = hour.startsWith("18:") || hour.startsWith("20:");
      return { content: [{ type: "text", text: JSON.stringify({ fixture: true, court: 1, hora: hour, disponible: !occupied, nextFreeHour: occupied ? Number(hour.slice(0, 2)) + 1 : null }) }] };
    }
  }
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  const result = respond(request);
  const fields = result ? { result } : { error: { code: -32601, message: "Unknown method" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...fields }) + "\n");
}
