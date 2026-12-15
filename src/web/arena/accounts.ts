/** Local, explicitly requested discovery. A fresh client list and a live owner session are
 * required again at start. The gateway catalog and the judge never include account models. */
import { accountRef, exactAccount, type ArenaAccount } from "../../arena/account.js";
import { arenaCopiesRoot } from "../../arena/paths.js";
import { account } from "../../direct/client.js";
import { accountModels } from "../../direct/project-models.js";
import type { Reviewer } from "../../guardian/reviewer.js";
import { PlaneError } from "../pipeline.js";
import type { ArenaModelWire } from "../protocol-arena.js";
import type { RouteContext } from "../routes/types.js";

const clients: readonly Reviewer[] = ["claude", "codex"];

function requireTools(): never {
  throw new PlaneError(403, "forbidden", {
    es: "Activa las herramientas locales en Ajustes y vuelve a abrir Arena para usar tus cuentas.",
    en: "Enable local tools in Settings and reopen Arena to use your accounts.",
  });
}

export async function accountChoices(context: RouteContext, requested?: readonly string[], projectRoot?: string) {
  const { services, session } = context;
  const owner = session?.key;
  const enabled = async (): Promise<boolean> => owner !== undefined && (await services.features()).webShell && services.auth.hasLiveSession(owner);
  if (!await enabled()) requireTools();
  const project = { root: projectRoot ?? arenaCopiesRoot() };
  const plans = new Map<string, ArenaAccount>();
  const models: ArenaModelWire[] = [];
  const wanted = clients.filter(who => !requested || requested.some(ref => ref.startsWith(`account/${who}/`)));
  const lists = await Promise.all(wanted.map(async who => {
    if (await account(who, project.root) !== "ready" || !await enabled()) return [];
    return accountModels(project, who).catch(() => []);
  }));
  if (!await enabled()) requireTools();
  for (const [i, who] of wanted.entries()) {
    for (const { id, label } of lists[i] ?? []) {
      const ref = accountRef(who, id);
      if (!exactAccount(id) || plans.has(ref) || (requested && !requested.includes(ref))) continue;
      plans.set(ref, { who, id, enabled });
      models.push({ ref, name: label, provider: who, providerName: who === "claude" ? "Claude Code" : "Codex",
        account: who, free: false, inPer1M: 0, outPer1M: 0 });
    }
  }
  if (requested?.some(ref => !plans.has(ref))) {
    throw new PlaneError(409, "refused", {
      es: "Ese modelo ya no está disponible en tu cuenta. Revisa Mis cuentas y actualiza la lista de Arena.",
      en: "That model is no longer available on your plan. Check My accounts and refresh the Arena list.",
    }, undefined, undefined, { reason: "account-unavailable" });
  }
  return { models, plans };
}
