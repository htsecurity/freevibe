import {tr} from "../project/pair-ui.js";
import type {Access} from "./wire.js";

export function badge(value:Access|undefined):string{
  switch(value) {
    case "ready":return tr("Conectado","Connected");
    case "signed-out":return tr("Iniciar sesión","Sign in");
    case "api":return tr("Otra facturación","Different billing");
    case "missing":return tr("Instalar","Install");
    case "disabled":return tr("Desactivado","Disabled");
    case "unknown":return tr("Sin verificar","Not verified");
    default:return tr("Comprobando…","Checking…");
  }
}
