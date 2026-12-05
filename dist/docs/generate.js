const LOCAL_MODEL = "@local";
const UI = {
    title: { en: "freevibe catalog: every free AI for coding", es: "Catálogo de freevibe: todas las IA gratis para programar" },
    generated: {
        en: "Generated from `catalog/*.json` by `pnpm run docs`. Do not edit by hand.",
        es: "Generado desde `catalog/*.json` con `pnpm run docs`. No lo edites a mano.",
    },
    verified: { en: "Checked against official pages on", es: "Comprobado en las páginas oficiales el" },
    otherLang: { en: "Versión en español: [catalogo.md](catalogo.md)", es: "English version: [catalog.md](catalog.md)" },
    providers: { en: "Free AI providers in the gateway", es: "Proveedores de IA gratis del gateway" },
    providersIntro: {
        en: "The gateway rotates across these. Add a key with `freevibe keys add <id>`; providers marked “no key” work from the first minute.",
        es: "El gateway va rotando entre estos. Añade una clave con `freevibe keys add <id>`; los marcados «sin clave» funcionan desde el primer minuto.",
    },
    routes: { en: "Model aliases", es: "Alias de modelo" },
    routesIntro: {
        en: "Use these names as the model in any tool. The gateway tries each candidate in order and skips the ones without a key or resting after a limit.",
        es: "Usa estos nombres como modelo en cualquier herramienta. El gateway prueba cada candidato en orden y se salta los que no tienen clave o están descansando tras un límite.",
    },
    tools: { en: "Free coding tools", es: "Herramientas gratis para programar" },
    toolsIntro: {
        en: "“Uses freevibe” means the tool accepts a custom OpenAI-compatible endpoint. `freevibe configure <id>` writes its config for you.",
        es: "«Usa freevibe» significa que la herramienta acepta un endpoint compatible con OpenAI. `freevibe configure <id>` escribe su configuración por ti.",
    },
    services: { en: "Free services to ship your app", es: "Servicios gratis para publicar tu app" },
    localModels: { en: "Models for your own computer (Ollama)", es: "Modelos para tu propio ordenador (Ollama)" },
    localIntro: {
        en: "Unlimited and private. Pick by the memory your computer has; `freevibe doctor` recommends one.",
        es: "Sin límites y privados. Elige según la memoria de tu ordenador; `freevibe doctor` te recomienda uno.",
    },
    sources: { en: "Sources", es: "Fuentes" },
    yes: { en: "yes", es: "sí" },
    no: { en: "no", es: "no" },
    unknown: { en: "unknown", es: "sin confirmar" },
    optOut: { en: "you can opt out", es: "puedes desactivarlo" },
    noKey: { en: "no key", es: "sin clave" },
    local: { en: "local", es: "local" },
    empty: { en: "Nothing listed yet.", es: "Todavía no hay nada." },
    localPick: { en: "your local model", es: "tu modelo local" },
};
const HEAD = {
    provider: { en: ["Provider", "What you get", "Limits", "Card", "Phone", "Trains on your data", "Get a key"], es: ["Proveedor", "Qué ofrece", "Límites", "Tarjeta", "Teléfono", "Entrena con tus datos", "Conseguir clave"] },
    tool: { en: ["Tool", "Free", "Uses freevibe", "Open source", "Set up", "Notes"], es: ["Herramienta", "Gratis", "Usa freevibe", "Código abierto", "Configurar", "Notas"] },
    service: { en: ["Service", "Free", "Card", "Watch out"], es: ["Servicio", "Gratis", "Tarjeta", "Cuidado con"] },
    local: { en: ["Model", "Memory", "Download", "Tool calling", "Best for"], es: ["Modelo", "Memoria", "Descarga", "Llamadas a herramientas", "Ideal para"] },
};
const TOOL_CATEGORY = {
    "agent-cli": { en: "Coding agents for the terminal", es: "Agentes de código para la terminal" },
    ide: { en: "Editors and IDEs", es: "Editores e IDE" },
    extension: { en: "Editor extensions", es: "Extensiones para el editor" },
    "app-builder": { en: "App builders in the browser", es: "Creadores de apps en el navegador" },
    "local-runtime": { en: "Run models locally", es: "Ejecutar modelos en local" },
};
const SERVICE_CATEGORY = {
    hosting: { en: "Hosting", es: "Alojamiento" },
    database: { en: "Databases", es: "Bases de datos" },
    auth: { en: "Sign-in", es: "Inicio de sesión" },
    storage: { en: "File storage", es: "Almacenamiento de archivos" },
    email: { en: "Email", es: "Correo" },
    compute: { en: "Servers and compute", es: "Servidores y cómputo" },
    dev: { en: "Developer tools", es: "Herramientas de desarrollo" },
};
const TOOL_CALLING = {
    good: { en: "good", es: "buenas" },
    ok: { en: "ok", es: "aceptables" },
    poor: { en: "poor", es: "flojas" },
    unknown: { en: "unknown", es: "sin confirmar" },
};
/** One Markdown table cell: no line breaks, pipes escaped. */
export function cell(text) {
    return text.replace(/\r?\n+/g, " ").replace(/\|/g, "\\|").trim();
}
function row(cells) {
    return `| ${cells.map(cell).join(" | ")} |`;
}
function table(head, rows) {
    return [row(head), `|${head.map(() => " --- ").join("|")}|`, ...rows.map(row)].join("\n");
}
function triState(value, lang) {
    return UI[value][lang];
}
function trains(value, lang) {
    return value === "opt-out" ? UI.optOut[lang] : UI[value][lang];
}
function keyCell(provider, lang) {
    if (provider.kind === "local")
        return `[${UI.local[lang]}](${provider.urls.signup})`;
    if (!provider.keyEnv)
        return UI.noKey[lang];
    const link = `[${provider.urls.keys.replace(/^https:\/\//, "")}](${provider.urls.keys})`;
    return provider.keyOptional ? `${UI.noKey[lang]} · ${link}` : link;
}
function providersSection(catalog, lang) {
    const providers = [...catalog.providers].sort((a, b) => a.rank - b.rank);
    const rows = providers.map((provider) => [
        `**${provider.name}** \`${provider.id}\``,
        provider.summary[lang],
        provider.limits[lang],
        triState(provider.requiresCard, lang),
        triState(provider.requiresPhone, lang),
        `${trains(provider.privacy.trainsOnFreeTier, lang)}. ${provider.privacy.note[lang]}`,
        keyCell(provider, lang),
    ]);
    return [`## ${UI.providers[lang]}`, "", UI.providersIntro[lang], "", table(HEAD.provider[lang], rows)].join("\n");
}
function routeLine(route, lang) {
    const chain = route.candidates
        .map((candidate) => (candidate.model === LOCAL_MODEL ? `${candidate.provider} (${UI.localPick[lang]})` : `${candidate.provider}/${candidate.model}`))
        .map((step) => `\`${step}\``)
        .join(" → ");
    return `- **\`${route.alias}\`**: ${route.description[lang]}\n  ${chain}`;
}
function routesSection(catalog, lang) {
    return [`## ${UI.routes[lang]}`, "", UI.routesIntro[lang], "", ...catalog.routes.map((route) => routeLine(route, lang))].join("\n");
}
function toolsSection(catalog, lang) {
    const parts = [`## ${UI.tools[lang]}`, "", UI.toolsIntro[lang]];
    const categories = Object.keys(TOOL_CATEGORY);
    for (const category of categories) {
        const tools = catalog.tools.filter((tool) => tool.category === category);
        if (tools.length === 0)
            continue;
        const rows = tools.map((tool) => [
            `[${tool.name}](${tool.url})`,
            tool.free[lang],
            tool.byok ? UI.yes[lang] : UI.no[lang],
            tool.openSource ? UI.yes[lang] : UI.no[lang],
            tool.configurator ? `\`freevibe configure ${tool.configurator}\`` : tool.install ? `\`${tool.install}\`` : "",
            tool.notes[lang],
        ]);
        parts.push("", `### ${TOOL_CATEGORY[category][lang]}`, "", table(HEAD.tool[lang], rows));
    }
    if (catalog.tools.length === 0)
        parts.push("", UI.empty[lang]);
    return parts.join("\n");
}
function servicesSection(catalog, lang) {
    const parts = [`## ${UI.services[lang]}`];
    const categories = Object.keys(SERVICE_CATEGORY);
    for (const category of categories) {
        const services = catalog.services.filter((service) => service.category === category);
        if (services.length === 0)
            continue;
        const rows = services.map((service) => [`[${service.name}](${service.url})`, service.free[lang], triState(service.requiresCard, lang), service.gotchas[lang]]);
        parts.push("", `### ${SERVICE_CATEGORY[category][lang]}`, "", table(HEAD.service[lang], rows));
    }
    if (catalog.services.length === 0)
        parts.push("", UI.empty[lang]);
    return parts.join("\n");
}
function gigabytes(value) {
    return value === undefined ? "" : `${value} GB`;
}
function localSection(catalog, lang) {
    const models = [...catalog.localModels].sort((a, b) => a.minMemoryGb - b.minMemoryGb);
    const rows = models.map((model) => [
        `**${model.name}** \`${model.id}\``,
        gigabytes(model.minMemoryGb),
        gigabytes(model.downloadGb),
        TOOL_CALLING[model.toolCalling][lang],
        model.bestFor[lang],
    ]);
    const body = models.length > 0 ? table(HEAD.local[lang], rows) : UI.empty[lang];
    return [`## ${UI.localModels[lang]}`, "", UI.localIntro[lang], "", body].join("\n");
}
function sourcesSection(catalog, lang) {
    const entries = [
        ...catalog.providers.map((item) => ({ name: item.name, sources: item.sources })),
        ...catalog.tools.map((item) => ({ name: item.name, sources: item.sources })),
        ...catalog.services.map((item) => ({ name: item.name, sources: item.sources })),
        ...catalog.localModels.map((item) => ({ name: item.name, sources: item.sources })),
    ];
    const lines = entries.map((entry) => `- ${entry.name}: ${entry.sources.map((url) => `<${url}>`).join(" · ")}`);
    return [`## ${UI.sources[lang]}`, "", ...lines].join("\n");
}
export function renderCatalogDoc(catalog, lang) {
    return [
        `# ${UI.title[lang]}`,
        "",
        `> ${UI.generated[lang]} ${UI.verified[lang]} ${catalog.verifiedAt}. ${UI.otherLang[lang]}`,
        "",
        providersSection(catalog, lang),
        "",
        routesSection(catalog, lang),
        "",
        toolsSection(catalog, lang),
        "",
        servicesSection(catalog, lang),
        "",
        localSection(catalog, lang),
        "",
        sourcesSection(catalog, lang),
        "",
    ].join("\n");
}
/** Every generated doc, relative to the repository root. */
export function generateDocs(catalog) {
    return [
        { path: "docs/catalog.md", content: renderCatalogDoc(catalog, "en") },
        { path: "docs/catalogo.md", content: renderCatalogDoc(catalog, "es") },
    ];
}
