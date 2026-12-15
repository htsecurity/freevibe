import { reviewerPath, type Reviewer } from "../guardian/reviewer.js";
import { account } from "./client.js";
import { codexRead } from "./codex-limits.js";
import { record } from "./limits.js";
import { advisorPair,isLevel, speedLevels, modelId, type AccountModel, type ModelSelection } from "./model-types.js";
import { run } from "./process.js";
import { workflowStatus } from "./ultracode.js";

// Whitelist the fields that can leave the local client. The initialization reply also contains
// commands, account details and other unrelated configuration. Never retain the reply itself.
export function parseModels(who: Reviewer, rows: unknown): AccountModel[] {
  if (!Array.isArray(rows)) return [];
  const claude = who === "claude";
  const models = new Map<string, AccountModel>();
  const recommended = rows.find(row => record(row) && row.value === "default")?.resolvedModel;
  for (const row of rows.slice(0, 100)) {
    if (!record(row) || row.hidden === true || row.value === "default") continue;
    const id = claude ? row.resolvedModel ?? row.value : row.model;
    if (typeof id !== "string" || !modelId.test(id) || models.has(id)) continue;
    const name = row.displayName;
    const label = typeof name === "string" && /^[a-zA-Z0-9 .()+_-]{1,60}$/u.test(name) ? name : id;
    const list: unknown[] = claude ? (row.supportsEffort !== false && Array.isArray(row.supportedEffortLevels) ? row.supportedEffortLevels : [])
      : Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts.map((x: unknown) => record(x) ? x.reasoningEffort : undefined) : [];
    const levels = [...new Set(list.filter(isLevel))];
    const tiers: unknown[] = Array.isArray(row.serviceTiers) ? row.serviceTiers.map((x: unknown) => record(x) ? x.id : undefined)
      : Array.isArray(row.additionalSpeedTiers) ? row.additionalSpeedTiers.map((x: unknown) => x === "fast" ? "priority" : x) : [];
    const speeds = claude ? (row.supportsFastMode === true ? ["priority" as const] : []) : speedLevels.filter(speed => tiers.includes(speed));
    const modalities=row.inputModalities;
    const capability=Array.isArray(modalities)&&modalities.length&&modalities.every(v=>typeof v==="string")?{images:modalities.includes("image")}:{};
    models.set(id, { id, label, levels, speeds,...capability, recommended: claude ? id === recommended : row.isDefault === true, auto: !claude || row.supportsAutoMode === true });
  }
  return [...models.values()];
}

export function claudeChoices(details:Record<string,unknown>):AccountModel[] {
  const models=parseModels("claude",details.models);
  const supported=Array.isArray(details.commands)&&details.commands.some(v=>record(v)&&v.name==="advisor");
  return models.map(row=>({...row,workflow:workflowStatus(row,details),
    ...(supported?{advisors:models.map(m=>m.id).filter(id=>advisorPair(row.id,id))}:{}),
  }));
}

async function claudeModels(root: string, signal: AbortSignal): Promise<AccountModel[]> {
  const client = await reviewerPath("claude", root);
  if (!client || await account("claude", root, signal) !== "ready" || await reviewerPath("claude", root) !== client) return [];
  let body = "";
  const result = await run({ client, project: root, signal, ms: 14_000,
    args: ["--safe-mode", "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--strict-mcp-config", "--tools", "", "--no-session-persistence"],
    input: JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } }) + "\n",
    out: chunk => (body += chunk).length <= 1_048_576 });
  if (result !== 0 || signal.aborted) return [];
  for (const line of body.trim().split("\n")) {
    const data: unknown = JSON.parse(line);
    if (!record(data) || data.type !== "control_response" || !record(data.response)) continue;
    const reply = data.response;
    if (reply.request_id === "models" && reply.subtype === "success" && record(reply.response)) {
      const details = reply.response;
      return claudeChoices(details);
    }
  }
  return [];
}

// Share concurrent reads of a single project's catalog. Never cache a failed read or a bearer token.
const catalogs = new WeakMap<object, Map<Reviewer, { until: number; read: Promise<AccountModel[]> }>>();
export function accountModels(project: { root: string }, who: Reviewer): Promise<AccountModel[]> {
  const cache = catalogs.get(project) ?? new Map<Reviewer, { until: number; read: Promise<AccountModel[]> }>();
  const saved = cache.get(who);
  if (saved && saved.until > Date.now()) return saved.read;
  const signal = AbortSignal.timeout(17_000);
  const request = who === "claude" ? claudeModels(project.root, signal)
    : codexRead(signal, "model/list", data => parseModels(who, record(data) ? data.data : undefined), project.root);
  const read = request.catch(() => undefined).then(models => {
    if (!models?.length && cache.get(who)?.read === read) cache.delete(who);
    return models ?? [];
  });
  cache.set(who, { until: Date.now() + 120_000, read });
  catalogs.set(project, cache);
  return read;
}

export function selectedModel(models: readonly AccountModel[], selection: ModelSelection, automatic: boolean): AccountModel | undefined {
  return models.find(row => row.id === selection.id && (!automatic || row.auto)
    && (selection.advisor === undefined || row.advisors?.includes(selection.advisor) && advisorPair(row.id,selection.advisor))
    && (selection.speed === undefined || row.speeds.includes(selection.speed))
    && (selection.ultracode === undefined || (selection.ultracode === row.workflow && row.levels.includes("xhigh")
      && (selection.ultracode !== "xhigh" || selection.effort === "xhigh")))
    && (selection.effort === undefined || row.levels.includes(selection.effort)));
}
