import { bills, type MiniSpec, type AppKind, type Skin } from "./math.js";

// The browser manifest replaces these literals with the actual preview code, its CSS and CSP hashes.
// User data only appears in a URI-encoded metadata value and in the escaped browser title.
const runtime = "{{MINI_RUNTIME}}";
const css = "{{MINI_CSS}}";
const signature = "{{MINI_POLICY}}";
export const mark = "{{BRAND_MARK}}";
export const maxBytes = 192_000;

export function cleanItem(value:unknown, max:number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

export function validItems(list:unknown): list is string[] {
  return Array.isArray(list) && list.length >= 2 && list.length <= 8 && list.every(v=>cleanItem(v,20)) &&
    new Set(list.map(item=>String(item).normalize("NFC").trim().toLowerCase())).size === list.length;
}

/** Decode the configuration only. Pasted HTML, scripts, event handlers and extra properties are never imported. */
export function specOf(value: unknown): MiniSpec | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const o = value as Record<string,unknown>;
  const {v,kind,skin,lang,title,items,people,cents,minutes} = o;
  if (v !== 1 || (skin !== "berry" && skin !== "mint" && skin !== "sun") ||
    (lang !== "es" && lang !== "en") || !cleanItem(title,42)) return;
  if (kind === "booking" && validItems(o.slots) && Array.isArray(o.busy)) {
    const slots = o.slots.slice().sort();
    if (slots.some(time=>!/^([01]\d|2[0-3]):[0-5]\d$/u.test(time))) return;
    const start = slots.map(s=>Number(s.slice(0,2))*60+Number(s.slice(3)));
    if (start.some((n,i)=>n-(start[i-1]??-60)<60) || o.busy.length>slots.length ||
      o.busy.some(time=>typeof time!=="string"||!slots.includes(time)) || new Set(o.busy).size!==o.busy.length) return;
    return {v,kind,skin,lang,title:title.trim(),slots,busy:slots.filter(s=>(o.busy as unknown[]).includes(s))};
  }
  if (kind === "plans" && validItems(items)) return {v,kind,skin,lang,title:title.trim(),items:items.map(x=>x.trim())};
  if (kind === "split" && typeof people === "number" && typeof cents === "number" && bills(cents,people).length)
    return {v,kind,skin,lang,title:title.trim(),people,cents};
  if (kind === "timer" && typeof minutes === "number" && Number.isInteger(minutes) && minutes > 0 && minutes <= 90)
    return {v,kind,skin,lang,title:title.trim(),minutes};
  return;
}

export function recoverApp(source:string): MiniSpec | undefined {
  if (source.length > maxBytes) return;
  const encoded = /<meta name="freevibe-app" content="([^"]{1,10000})">/u.exec(source)?.[1];
  if (!encoded) return;
  try { return specOf(JSON.parse(decodeURIComponent(encoded))); }
  catch { return; }
}

export function createApp(config:MiniSpec): string {
  const spec = specOf(config);
  if (!spec) throw new Error("Invalid app");
  const title = spec.title.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  const meta = encodeURIComponent(JSON.stringify(spec));
  return [
    "<!doctype html>", '<html lang="'+spec.lang+'"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="'+signature+'">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="freevibe-app" content="'+meta+'">',
    '<link rel="icon" href="'+mark+'"><title>'+title+'</title>',
    "<style>"+css+"</style></head>",
    '<body class="fvm-file"><main id="app"></main>',
    '<footer><img alt="" src="'+mark+'" width="25" height="25">'+(spec.lang==="es"?"Creado con Freevibe":"Made with Freevibe")+'</footer>',
    "<script>"+runtime+"</script></body></html>",
  ].join("\n");
}

export function appName(title:string): string {
  const slug = title.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/gu,"-").replace(/^-|-$/gu,"");
  return "freevibe-"+(slug || "app")+".html";
}

export function defaults(kind:AppKind, lang:"es"|"en", skin:Skin=kind==="booking"?"mint":"berry"): MiniSpec {
  const en = lang==="en";
  if (kind === "plans") return {v:1,lang,kind,title:en?"What shall we do?":"¿Qué hacemos hoy?",skin,
    items:en?["Movies","Pizza","Karaoke","Bowling","Tacos","Park"]:["Cine","Pizza","Karaoke","Bolos","Tacos","Parque"]};
  if (kind === "booking") return {v:1,lang,kind,title:en?"North Court":"Pista Norte",skin,
    slots:["17:00","18:00","19:00","20:00"],busy:["18:00"]};
  if (kind === "timer") return {v:1,lang,kind,title:en?"Focus time":"Modo foco",skin,minutes:25};
  return {v:1,lang,kind,title:en?"Dinner with friends":"Cena entre amigos",skin,cents:4750,people:4};
}
