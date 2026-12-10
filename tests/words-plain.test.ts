import { afterAll, describe, expect, it } from "vitest";
import { firstRunPrompt } from "../src/app/views/first-run.js";
import { footerLines, type FooterModel } from "../src/app/views/footer.js";
import { helpFor, HELP_COMMANDS } from "../src/app/views/help.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";

afterAll(() => setLang("en"));

const MUSE = "kilo/muse-ember-1.1";
const newUser: WelcomeModel = {
  version: "0.4.0",
  folder: "~/proyectos/app",
  git: false,
  mode: "ask",
  model: MUSE,
  facts: { name: "Muse Ember 1.1", isFree: true, inputPer1M: 0, outputPer1M: 0 },
  ready: [{ name: "Kilo AI Gateway", keyless: true }],
  instructions: [],
  effort: "medium",
  isolated: false,
  roles: { advisor: MUSE, worker: MUSE, architect: MUSE },
};

function welcome(model: WelcomeModel, lang: Lang): string {
  return plain(welcomeLines(model, viewContext(100, lang))).join("\n");
}

function summary(id: string, lang: Lang): string {
  return HELP_COMMANDS.find((entry) => entry.id === id)?.summary[lang] ?? "";
}

describe("welcome card in plain words", () => {
  it("hides the Team row while every role is the session's own model", () => {
    expect(welcome(newUser, "en")).not.toContain("Team:");
    expect(welcome(newUser, "es")).not.toContain("Equipo:");
  });

  it("still shows the roles that use another model", () => {
    const text = welcome({ ...newUser, roles: { advisor: "groq/openai/gpt-oss-120b", worker: MUSE } }, "en");
    expect(text).toContain("Team: Advisor GPT-OSS 120B");
    expect(text).not.toContain("Worker");
  });

  it("does not count services while only the built-in keyless one is ready", () => {
    expect(welcome(newUser, "en")).not.toMatch(/\bAPI\b|AI service/u);
    expect(welcome(newUser, "es")).not.toMatch(/\bAPI\b|servicio/u);
  });

  it("counts connected AI services in words once the user has added one", () => {
    const connected: WelcomeModel = { ...newUser, ready: [{ name: "Kilo AI Gateway", keyless: true }, { name: "Groq", keyless: false }] };
    expect(welcome(connected, "en")).toContain("2 AI services");
    expect(welcome(connected, "es")).toContain("2 servicios de IA");
    expect(welcome({ ...newUser, ready: [{ name: "Groq", keyless: false }] }, "en")).toContain("1 AI service");
    expect(welcome({ ...newUser, ready: [] }, "es")).toContain("sin servicio de IA (/conectar)");
  });

  it("says in plain words that commands run on the user's own computer, and the safer choice", () => {
    expect(welcome(newUser, "en")).toContain("The AI runs commands on your own computer. Safer: /sandbox");
    expect(welcome(newUser, "es")).toContain("La IA ejecuta comandos en tu propio ordenador. Más seguro: /sandbox");
    expect(welcome({ ...newUser, isolated: true }, "en")).not.toContain("your own computer");
  });
});

describe("status line in plain words", () => {
  const after: FooterModel = {
    model: MUSE, turnRequests: 0, mode: "ask", chatOnly: false, running: false, meters: [],
    context: { estimate: 6_000, limit: 200_000 },
    last: { origin: { model: MUSE, provider: "kilo" }, privacy: "yes" },
  };

  it("says how full the conversation memory is instead of 'ctx'", () => {
    expect(plain(footerLines(after, viewContext(120, "en"))).join(" ")).toContain("memory 3% of 200k");
    expect(plain(footerLines(after, viewContext(120, "es"))).join(" ")).toContain("memoria 3% de 200k");
    expect(plain(footerLines(after, viewContext(120, "en"))).join(" ")).not.toContain("ctx");
  });

  it("keeps the privacy warning, in words that say what may happen", () => {
    expect(plain(footerLines(after, viewContext(120, "en"))).join(" ")).toContain("! may train on what you send");
    expect(plain(footerLines(after, viewContext(120, "es"))).join(" ")).toContain("! puede entrenar con lo que envías");
  });

  it("never drops the privacy warning on a narrow terminal: it moves to the second line", () => {
    const lines = plain(footerLines(after, viewContext(40, "en")));
    expect(lines.join(" ")).toContain("may train on what you send");
  });
});

describe("first-run card in plain words", () => {
  const keyless = { name: "Kilo AI Gateway", hourlyLimit: 200, sharedNetwork: true, mayTrain: true };
  const body = (lang: Lang): string => plain(firstRunPrompt({ folder: "~/p", keyless }, viewContext(100, lang)).body ?? []).join(" ");

  it("spells the free limit out and names the command the README teaches", () => {
    expect(body("en")).toContain("up to 200 requests per hour, shared with your network");
    expect(body("en")).toContain("/connect");
    expect(body("en")).not.toMatch(/req\/h|\/apis/u);
    expect(body("es")).toContain("hasta 200 peticiones por hora, compartidas con tu red");
    expect(body("es")).toContain("/conectar");
    expect(body("es")).not.toMatch(/pet\.\/h|\/apis/u);
  });
});

describe("/help in plain words", () => {
  it("describes the everyday commands without jargon", () => {
    expect(summary("/modelo", "en")).toBe("Choose which AI answers (or let freevibe choose)");
    expect(summary("/modelo", "es")).toBe("Elige qué IA responde (o deja que freevibe elija)");
    expect(summary("/maxcost", "en")).toBe("Spending limit in dollars: paid AI stops when it is reached");
    expect(summary("/maxcost", "es")).toBe("Límite de gasto en dólares: la IA de pago para al alcanzarlo");
    expect(summary("/sandbox", "en")).toBe("Run the AI in a safe box: it works on a copy, away from your files");
    expect(summary("/sandbox", "es")).toBe("Ejecuta la IA en una caja segura: trabaja en una copia, lejos de tus archivos");
  });

  it("says what effort, compact and context mean for the user", () => {
    expect(summary("/esfuerzo", "en")).toBe("How hard the AI thinks before it answers (low, medium, high, max)");
    expect(summary("/esfuerzo", "es")).toBe("Cuánto razona la IA antes de responder (bajo, medio, alto, máx)");
    expect(summary("/compactar", "en")).toBe("Summarize the conversation to free the AI's memory");
    expect(summary("/compactar", "es")).toBe("Resume la conversación para liberar memoria de la IA");
    expect(summary("/contexto", "en")).toBe("See what fills the AI's memory (its context)");
    expect(summary("/contexto", "es")).toBe("Ver qué ocupa la memoria de la IA (su contexto)");
  });

  it("keeps the short /help short: the mode rules are in /help all, the usage footnote stays", () => {
    for (const lang of ["en", "es"] as const) {
      const short = plain(helpFor("", viewContext(100, lang))).join(" ").replace(/\s+/gu, " ");
      expect(short).not.toContain("PowerShell");
      expect(short).not.toMatch(/Auto mode: |Modo Auto: |Full permissions: This|Permisos completos: Solo/u);
      expect(short).not.toMatch(/X\/Y/u);
      expect(short).toContain(lang === "es" ? "* Solo cuenta lo que pasa por freevibe" : "* Counts only what goes through freevibe");
      expect(short).toContain(lang === "es" ? "Qué puede hacer la IA sin preguntar en Auto y en Permisos completos: /ayuda todo" : "What Auto and Full permissions let the AI do without asking: /help all");
      const all = plain(helpFor(lang === "es" ? "todo" : "all", viewContext(100, lang))).join(" ").replace(/\s+/gu, " ");
      expect(all).toContain("PowerShell");
      expect(all).toMatch(/X\/Y/u);
      expect(all).toMatch(/Auto mode: |Modo Auto: /u);
      expect(all).toMatch(/Full permissions: |Permisos completos: /u);
    }
  });
});
