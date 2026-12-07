import { createInterface } from "node:readline";

// ACP transcript shape from agy 1.5.19. A concurrent prompt may take ownership of the turn.
const sessionId = "native-agy-test";
let model = "gemini-test-a";
let effort = "high";
let active;
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const ok = (id, result) => write({ id, result });
const reject = (id, code, message) => write({ id, error: { code, message } });
const update = (sessionUpdate, fields) => write({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...fields } } });
const options = (values) => values.map((value) => ({ value, name: value }));
const catalog = () => ({ configOptions: [
  { id: "pick-model", category: "model", type: "select", currentValue: model, options: [
    { group: "Models", options: options(["gemini-test-a", "gemini-test-b", "claude-reserved-for-editors"]) },
  ] },
  { id: "pick-effort", category: "thought_level", type: "select", currentValue: effort, options: options(model.endsWith("-a") ? ["low", "high"] : ["high"]) },
] });
const chunk = (text) => ({ type: "text", text });
function end(id) {
  update("agent_message_chunk", { content: chunk("acknowledged") });
  ok(id, { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 4, thoughtTokens: 2, totalTokens: 14 } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    if (params.clientInfo.name !== "ensemble" || !process.argv.includes("acp")) process.exit(1);
    ok(id, { protocolVersion: 1, agentInfo: { version: "1.5.19" }, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } });
  } else if (method === "session/new" || method === "session/resume") {
    if (process.env.FAKE_AGY_AUTH) reject(id, -32000, "Authentication required");
    else if (method === "session/resume" && params.sessionId !== sessionId) reject(id, -32602, "No such session");
    else ok(id, { sessionId, ...catalog() });
  } else if (method === "session/set_config_option") {
    if (params.configId === "pick-model") model = params.value;
    if (params.configId === "pick-effort") effort = params.value;
    ok(id, catalog());
  } else if (method === "session/close") ok(id, {});
  else if (method === "session/cancel" && active !== undefined) {
    ok(active, { stopReason: "cancelled" });
    active = undefined;
  } else if (method === "session/prompt") {
    if (active !== undefined) {
      ok(active, { stopReason: "end_turn" });
      active = undefined;
      setTimeout(() => end(id), 70);
    } else if (params.prompt[0].text.includes("[hold]")) {
      active = id;
      update("agent_thought_chunk", { content: chunk("Working") });
    } else if (params.prompt[0].text.includes("[fail]")) reject(id, -32603, "Model unavailable");
    else end(id);
  }
}
