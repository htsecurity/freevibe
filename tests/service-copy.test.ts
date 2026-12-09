/**
 * Web spec §5.8, §7.3, §11 S2: every Localized in the shared copy has non-empty es and en, the 15 sandbox
 * failure kinds each get their own filled sentence, and no card a builder returns keeps a `{placeholder}`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CardSpec, Localized } from "../src/agent/service/card-spec.js";
import * as cards from "../src/agent/service/cards.js";
import * as copy from "../src/agent/service/copy.js";
import { formatBytes, sandboxFailureText } from "../src/agent/service/copy-sandbox.js";
import type { EngineKind, FolderRefusal, LostReason, SandboxFailure } from "../src/agent/sandbox/types.js";
import type { PermissionRequest } from "../src/agent/types.js";
import { commandRequest, fileRequest, NOW, ORIGIN, RED_REQUEST, ZONE } from "./app-views-fixtures.js";

const isLocalized = (value: unknown): value is Localized =>
  typeof value === "object" && value !== null && "es" in value && "en" in value && Object.keys(value).length === 2;

/** Every Localized pair reachable from a value, with its path. */
function pairs(value: unknown, at: string): [string, Localized][] {
  if (isLocalized(value)) return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => pairs(item, `${at}[${index}]`));
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([key, item]) => pairs(item, `${at}.${key}`));
  return [];
}

const ALL_FAILURES: readonly SandboxFailure[] = [
  { kind: "no-engine" },
  { kind: "engine-stopped", engine: "docker-desktop" },
  { kind: "remote-engine" },
  { kind: "image-missing" },
  { kind: "image-mismatch" },
  { kind: "unsupported-arch", arch: "x64" },
  { kind: "probe", item: "P7" },
  { kind: "unattended-unavailable", why: "tier" },
  { kind: "lost", reason: "engine-changed" },
  { kind: "folder", reason: "home" },
  { kind: "copy-too-large", files: 250_000, bytes: 3_400_000_000 },
  { kind: "copy-changed" },
  { kind: "disk-space", freeBytes: 1_250_000_000 },
  { kind: "busy", runId: "run-42" },
  { kind: "vm-busy", runId: "run-43" },
];

const PLACEHOLDER = /\{\w+\}/u;

function cardTexts(card: CardSpec): Localized[] {
  return [card.title, ...card.body, ...card.options.flatMap((option) => [option.label, ...(option.detail ? [option.detail] : []), ...(option.note ? [option.note.prompt] : [])]), ...(card.links ?? []).map((link) => link.label)];
}

describe("shared copy (§5.8)", () => {
  it("every Localized has non-empty es and en", () => {
    const found = pairs(copy, "copy");
    expect(found.length).toBeGreaterThan(80);
    for (const [at, text] of found) {
      expect(text.es.trim(), at).not.toBe("");
      expect(text.en.trim(), at).not.toBe("");
    }
  });

  it("the TUI views and commands keep no inline copy of the moved strings", () => {
    const moved = [copy.AFTER_CHANGES_COPY.title.es, copy.AUTO_HOST_NOTICE.es, copy.AUTO_MODE_DETAIL.es, copy.FULL_MODE_COPY.title.es, copy.PAID_COPY.unknownTitle.es, copy.QUOTA_COPY.saved.es];
    const files = ["src/app/views", "src/app/commands"].flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith(".ts")).map((name) => join(dir, name)));
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const text of moved) expect(source.includes(text), `${file}: ${text}`).toBe(false);
    }
  });
});

describe("sandbox failure texts (§7.3)", () => {
  it("covers the 15 kinds with distinct, filled sentences in both languages", () => {
    const texts = ALL_FAILURES.map(sandboxFailureText);
    expect(new Set(ALL_FAILURES.map((failure) => failure.kind)).size).toBe(15);
    expect(new Set(texts.map((text) => text.es)).size).toBe(15);
    for (const text of texts) {
      expect(text.es).not.toMatch(PLACEHOLDER);
      expect(text.en).not.toMatch(PLACEHOLDER);
    }
    expect(sandboxFailureText({ kind: "engine-stopped", engine: "docker-desktop" }).es).toBe("Docker Desktop está instalado pero parado. Ábrelo y vuelve a intentarlo.");
    expect(sandboxFailureText({ kind: "copy-too-large", files: 250_000, bytes: 3_400_000_000 })).toEqual({
      en: "The project is too large to copy (250,000 files, 3.4 GB).",
      es: "El proyecto es demasiado grande para copiarlo (250.000 archivos, 3,4 GB).",
    });
    expect(sandboxFailureText({ kind: "lost", reason: "vm-stopped" }).es).toBe("Se ha perdido el sandbox (la VM se paró). La tarea se ha parado; no se ejecutó nada en tu ordenador.");
  });

  it("fills every engine, lost reason, folder reason and unattended why with non-empty es and en", () => {
    // Records keyed by the unions, so a new member fails to compile until it is listed here.
    const engines: Record<EngineKind, true> = { "colima-freevibe": true, "colima-other": true, "docker-desktop": true, orbstack: true, "rancher-desktop": true, "docker-engine": true };
    const lost: Record<LostReason, true> = { "docker-error": true, "inspect-mismatch": true, "engine-changed": true, "vm-changed": true, "vm-stopped": true, timeout: true };
    const folders: Record<FolderRefusal, true> = { home: true, "filesystem-root": true, "system-folder": true, "inside-freevibe-home": true, "inside-work-root": true, "ancestor-of-freevibe": true };
    const whys: Record<"tier" | "platform" | "gate-closed", true> = { tier: true, platform: true, "gate-closed": true };
    const failures: SandboxFailure[] = [
      ...(Object.keys(engines) as EngineKind[]).map((engine): SandboxFailure => ({ kind: "engine-stopped", engine })),
      ...(Object.keys(lost) as LostReason[]).map((reason): SandboxFailure => ({ kind: "lost", reason })),
      ...(Object.keys(folders) as FolderRefusal[]).map((reason): SandboxFailure => ({ kind: "folder", reason })),
      ...(Object.keys(whys) as ("tier" | "platform" | "gate-closed")[]).map((why): SandboxFailure => ({ kind: "unattended-unavailable", why })),
    ];
    for (const failure of failures) {
      const text = sandboxFailureText(failure);
      expect(text.es, JSON.stringify(failure)).not.toMatch(PLACEHOLDER);
      expect(text.en, JSON.stringify(failure)).not.toMatch(PLACEHOLDER);
      expect(text.es).not.toMatch(/\(\)|undefined/u);
      expect(text.en).not.toMatch(/\(\)|undefined/u);
    }
    // Distinct reasons give distinct sentences, in both languages.
    const lostTexts = failures.filter((failure) => failure.kind === "lost").map(sandboxFailureText);
    expect(new Set(lostTexts.map((text) => text.en)).size).toBe(Object.keys(lost).length);
    expect(new Set(lostTexts.map((text) => text.es)).size).toBe(Object.keys(lost).length);
  });

  it("formats sizes per language", () => {
    expect(formatBytes(512)).toEqual({ en: "512 B", es: "512 B" });
    expect(formatBytes(1_500)).toEqual({ en: "1.5 kB", es: "1,5 kB" });
    expect(formatBytes(2_000_000)).toEqual({ en: "2.0 MB", es: "2,0 MB" });
  });
});

describe("card builders fill every placeholder", () => {
  const built: readonly CardSpec[] = [
    cards.permissionCard(RED_REQUEST, { firstCommand: true }),
    cards.permissionCard(commandRequest("npm run build")),
    cards.permissionCard({ ...commandRequest("npm test", { projectTask: true }), afterChanges: true, otherAgent: true } as PermissionRequest, { otherAgentClient: "web" }),
    cards.permissionCard({ ...commandRequest("npm test", { projectTask: true }), afterChanges: true, otherAgent: true } as PermissionRequest),
    cards.permissionCard(fileRequest()),
    cards.questionCard({ kind: "repeating", tool: "read_file", times: 4 }),
    cards.questionCard({ kind: "markup-leak", origin: ORIGIN }),
    cards.questionCard({ kind: "markup-leak", origin: { provider: "groq", model: "openai/gpt-oss-120b" } }),
    cards.quotaCard({ model: "freevibe/agent", waitUntil: { at: NOW, basis: "freevibe" }, localModel: "qwen3.5", addKeySuggestions: ["Groq"] }, ZONE),
    cards.fullModeCard(),
    cards.paidModelCard({ model: "Claude Sonnet", inputPrice: "$3.00", outputPrice: "$15.00", provider: "OpenRouter", needsConnect: true, pricingUrl: "https://openrouter.ai/x" }),
    cards.unknownPriceCard({ modelId: "x/y", provider: "OpenRouter" }),
    cards.trustFolderCard({ keyless: { name: "Kilo", hourlyLimit: 200, sharedNetwork: true, mayTrain: true }, localSuggestion: "qwen3.5" }),
    cards.trustFolderCard({}),
    cards.chatOnlyCard(),
    cards.homeFolderCard(),
    cards.refusedFolderCard("system-folder"),
    cards.undoCard(),
    cards.undoOverwriteCard(),
    cards.sandboxApplyCard(3),
    cards.sandboxResetCard({ total: 14, deleted: 0, hidden: 4 }),
    cards.providersTestCard(),
    cards.planApplyCard(true),
    cards.localSetupCard(),
    cards.keyRemoveCard("groq"),
    cards.gatewayStartCard(),
  ];

  it("no title, body, label, detail or note keeps a {placeholder}, and every text is non-empty", () => {
    for (const card of built) {
      for (const text of cardTexts(card)) {
        expect(text.es, card.title.es).not.toMatch(PLACEHOLDER);
        expect(text.en, card.title.en).not.toMatch(PLACEHOLDER);
        expect(text.es.trim()).not.toBe("");
        expect(text.en.trim()).not.toBe("");
      }
    }
  });

  it("the default and cancel values are among the options, or the cancel is the permission deny", () => {
    for (const card of built) {
      const values = card.options.map((option) => option.value);
      expect(values, card.title.es).toContain(card.defaultValue);
      if (!values.includes(card.cancelValue)) expect(card.cancelValue).toBe("deny");
    }
  });

  it("yes/cancel confirms preselect Cancel", () => {
    for (const card of [cards.fullModeCard(), cards.undoCard(), cards.sandboxResetCard({ total: 2, deleted: 0, hidden: 0 }), cards.keyRemoveCard("groq")]) {
      expect(card.defaultValue).toBe("cancel");
      expect(card.cancelValue).toBe("cancel");
    }
  });
});
