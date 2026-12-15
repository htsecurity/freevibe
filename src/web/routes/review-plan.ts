import { account } from "../../direct/client.js";
import type { Reviewer } from "../../guardian/reviewer.js";
import { PlaneError } from "../pipeline.js";

/** Only check login metadata. No file, diff or task is sent to check a plan. */
export async function verifyPlan(
  plan: { reviewer: Reviewer; planOnly?: boolean },
  root: string, setup = false,
): Promise<void> {
  if (plan.planOnly === false) return;
  const state = await account(plan.reviewer,root);
  if (state === "ready") return;
  const name = plan.reviewer === "codex" ? "ChatGPT" : "Claude";
  const reason = state === "api" ? {
    es: name + " indica otra facturación.", en: name + " reports another billing method.",
  } : state === "signed-out" ? {
    es: "Inicia sesión con " + name + ".", en: "Sign in with " + name + ".",
  } : {
    es: "No he podido verificar el acceso con " + name + ".", en: "Could not verify access with " + name + ".",
  };
  throw new PlaneError(409,"refused",{
    es: reason.es + (setup ? " Pulsa «Ver cuenta» y vuelve aquí." : " Compruébalo en «Mis cuentas».") + " No se ha enviado ninguna revisión.",
    en: reason.en + (setup ? " Choose “View account” and return here." : " Check “My accounts”.") + " No review was sent.",
  });
}
