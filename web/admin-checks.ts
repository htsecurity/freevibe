/**
 * Hand validators for the S8 answers (§2.10: the browser ships no zod). Each checks the fields the page
 * reads and drops a malformed answer (the caller then shows its failure line). Pure.
 */
import type {
  ApplyOutcomeWire, AuditLineWire, ConfigurePreview, CustomSaved, DoctorSectionWire, IdePreview, KeySaved, OnboardingState, PrivacyRowWire,
  ProviderRowWire, ProviderTestRun, ReloadResult, SettingsSavedView, SettingsView, ShellOption, SystemStatus, ToolsCatalog, UsageRowWire,
} from "../src/web/protocol-admin.js";
import type { CommandMeta, MetaResponse } from "../src/web/protocol.js";

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);
const hasStrings = (value: Rec, ...names: readonly string[]): boolean => names.every((name) => typeof value[name] === "string");
const isLocalized = (value: unknown): boolean => isRecord(value) && hasStrings(value, "es", "en");

/** An array whose every item passes `item`; the array is then trusted as `T[]`. */
const listOf = <T>(item: (value: Rec) => boolean) => (data: unknown): readonly T[] | undefined =>
  Array.isArray(data) && data.every((value) => isRecord(value) && item(value)) ? (data as T[]) : undefined;

const recordIf = <T>(test: (value: Rec) => boolean) => (data: unknown): T | undefined => (isRecord(data) && test(data) ? (data as T) : undefined);

/** What Ayuda reads from /meta (P81): every command and the TUI's help groups. */
export interface HelpMeta {
  readonly commands: readonly CommandMeta[];
  readonly help: NonNullable<MetaResponse["help"]>;
}

const isCommand = (value: unknown): boolean =>
  isRecord(value) && hasStrings(value, "id", "group", "web") && isLocalized(value.summary) && isRecord(value.names) && Array.isArray(value.names.es) && Array.isArray(value.names.en);
const isHelpGroups = (value: unknown): boolean =>
  isRecord(value) && Array.isArray(value.key) && value.key.every((group) => isRecord(group) && isLocalized(group.title) && Array.isArray(group.ids))
  && Array.isArray(value.groups) && value.groups.every((group) => isRecord(group) && hasStrings(group, "id") && isLocalized(group.title));

export const adminChecks = {
  helpMeta: recordIf<HelpMeta>((data) => Array.isArray(data.commands) && data.commands.every(isCommand) && isHelpGroups(data.help)),
  providers: listOf<ProviderRowWire>((row) => hasStrings(row, "id", "name", "status", "privacy") && isLocalized(row.privacyNote) && typeof row.needsKey === "boolean"),
  keySaved: recordIf<KeySaved>((data) => (data.verdict === "ok" || data.verdict === "unreachable") && typeof data.proven === "boolean" && typeof data.ms === "number"
    && (data.restart === "now" || data.restart === "after-turn") && (data.credit === undefined || isRecord(data.credit))),
  customSaved: recordIf<CustomSaved>((data) => hasStrings(data, "id")),
  testRun: recordIf<ProviderTestRun>((data) => hasStrings(data, "state") && Array.isArray(data.rows)),
  reload: recordIf<ReloadResult>((data) => data.restart === "now" || data.restart === "after-turn"),
  settings: recordIf<SettingsView>((data) => hasStrings(data, "lang", "mode", "shell") && typeof data.webShell === "boolean"),
  settingsSaved: recordIf<SettingsSavedView>((data) => hasStrings(data, "lang", "mode", "restart")),
  shells: listOf<ShellOption>((row) => hasStrings(row, "path", "label")),
  privacy: listOf<PrivacyRowWire>((row) => hasStrings(row, "provider", "name", "verdict") && isLocalized(row.note)),
  usage: listOf<UsageRowWire>((row) => hasStrings(row, "provider", "name", "state") && isRecord(row.today) && Array.isArray(row.meters)),
  tools: recordIf<ToolsCatalog>((data) => Array.isArray(data.targets) && Array.isArray(data.editors) && Array.isArray(data.groups)
    && data.groups.every((group) => isRecord(group) && isLocalized(group.title) && Array.isArray(group.items) && group.items.every((item) => isRecord(item) && hasStrings(item, "id", "name") && isLocalized(item.summary)))),
  configurePreview: recordIf<ConfigurePreview>((data) => hasStrings(data, "previewId", "status") && Array.isArray(data.files) && Array.isArray(data.notes)),
  idePreview: recordIf<IdePreview>((data) => hasStrings(data, "previewId", "editor", "extension", "command") && typeof data.installable === "boolean" && Array.isArray(data.steps)),
  outcome: recordIf<ApplyOutcomeWire>((data) => data.state === "pending" || data.state === "done" || (data.state === "failed" && isLocalized(data.reason))),
  status: recordIf<SystemStatus>((data) => hasStrings(data, "version") && isRecord(data.gateway) && typeof data.providersReady === "number"),
  doctor: listOf<DoctorSectionWire>((row) => isLocalized(row.title) && Array.isArray(row.checks)
    && row.checks.every((check) => isRecord(check) && hasStrings(check, "status") && isLocalized(check.label) && (check.fix === undefined || isLocalized(check.fix)))),
  audit: listOf<AuditLineWire>((row) => typeof row.at === "number" && hasStrings(row, "event") && isRecord(row.fields)),
  onboarding: recordIf<OnboardingState>((data) => typeof data.needsLanguage === "boolean" && typeof data.onboarded === "boolean" && typeof data.keysReady === "number" && isRecord(data.openrouter) && isRecord(data.ollama)),
} as const;
