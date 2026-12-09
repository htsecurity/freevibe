/**
 * The custom API form (web spec §9.4) as the TUI's `connectCustomApi` builds it: the id is the name's
 * slug, the key is stored as `<ID>_API_KEY`, every model gets the coder and tools tags (plus fast for
 * mini/flash/haiku names), and D23 runs in the shared `customProviderSchema`.
 */
import { customProviderSchema, type CustomProviderConfig } from "../../lib/config.js";
import { customProviderId, customProviderKeyEnv } from "../../providers/custom-names.js";
import type { CustomProviderBody } from "../schemas-admin.js";

const FAST_HINT = /mini|flash|haiku/u;

export { customProviderId as customId, customProviderKeyEnv as customKeyEnv } from "../../providers/custom-names.js";

export function buildCustomProvider(body: CustomProviderBody): CustomProviderConfig {
  const id = customProviderId(body.name);
  return customProviderSchema.parse({
    id,
    name: body.name,
    protocol: body.protocol,
    baseUrl: body.baseUrl,
    tier: body.tier,
    ...(body.key !== undefined ? { keyEnv: customProviderKeyEnv(id) } : {}),
    models: body.models.map((model) => ({ id: model, label: model, tags: ["coder", "tools", ...(FAST_HINT.test(model.toLowerCase()) ? ["fast"] : [])] })),
  });
}
