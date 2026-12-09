/**
 * Herramientas (web spec §2.6 tools): the catalog's tools by group, the `freevibe configure` targets and
 * the IDE editors, plus the previews the page shows. A preview is the same plan `freevibe configure <id>`
 * and `freevibe ide` make; every text that leaves the server goes through the plane's redactor, so the
 * gateway token a config file holds is never in a preview (SC-12). The plan itself stays on the server.
 */
import { toolCategoryLabel } from "../../commands/tools.js";
import { SECRET_FILE_MODE, PLAIN_FILE_MODE, isUnchanged } from "../../configure/apply.js";
import { EDITOR_IDS, EDITORS, locateEditorCli, spawnPlanFor, type EditorSpec } from "../../configure/ide/editors.js";
import { EXTENSIONS, isExtensionKey, type ExtensionSpec } from "../../configure/ide/extensions.js";
import { TARGETS } from "../../configure/registry.js";
import { planContext, planTarget } from "../../configure/run.js";
import type { DetectContext, ModelAlias, Plan, Target } from "../../configure/types.js";
import type { Catalog } from "../../catalog/schema.js";
import type { UserConfig } from "../../lib/config.js";
import { installArgs } from "../../commands/ide.js";
import type { SpawnPlan } from "../../configure/ide/editors.js";
import type { ConfigurePreview, IdePreview, PreviewFile, ToolsCatalog } from "../protocol-admin.js";

const DEFAULT_EXTENSION = "kilo";

export function toolsCatalog(catalog: Catalog): ToolsCatalog {
  const targetIds = new Set(TARGETS.map((target) => target.id));
  const groups = [...new Set(catalog.tools.map((tool) => tool.category))].map((group) => ({
    id: group,
    title: toolCategoryLabel(group),
    items: catalog.tools.filter((tool) => tool.category === group).map((tool) => {
      const configurable = tool.configurator !== undefined && targetIds.has(tool.configurator);
      return {
        id: tool.id,
        name: tool.name,
        group,
        summary: tool.free,
        url: tool.url,
        configurable,
        ...(configurable && tool.configurator !== undefined ? { configureTarget: tool.configurator } : {}),
      };
    }),
  }));
  return {
    groups,
    targets: TARGETS.map((target) => ({ id: target.id, name: target.name, kind: target.kind, mode: target.mode })),
    editors: EDITOR_IDS.map((id) => ({ id, name: EDITORS[id].name })),
  };
}

export const findConfigureTarget = (id: string): Target | undefined => TARGETS.find((target) => target.id === id);

export function configurePlan(target: Target, machine: DetectContext, config: UserConfig, alias: ModelAlias, makeDefault: boolean): Promise<Plan> {
  return planTarget(target, planContext(machine, config, alias, makeDefault));
}

function previewFile(file: Plan["files"][number], redact: (text: string) => string): PreviewFile {
  return {
    path: file.path,
    ...(file.before !== undefined ? { before: redact(file.before) } : {}),
    after: redact(file.after),
    mode: file.sensitive ? SECRET_FILE_MODE : PLAIN_FILE_MODE,
    unchanged: isUnchanged(file),
  };
}

export function configurePreviewOf(previewId: string, plan: Plan, redact: (text: string) => string): ConfigurePreview {
  return {
    previewId,
    status: plan.status,
    files: plan.files.map((file) => previewFile(file, redact)),
    notes: plan.notes.map((note) => ({ es: redact(note.es), en: redact(note.en) })),
    ...(plan.snippet !== undefined ? { snippet: redact(plan.snippet.text) } : {}),
    ...(plan.run !== undefined ? { run: redact(plan.run) } : {}),
  };
}

export interface IdePlan {
  readonly spec: EditorSpec;
  readonly extension: ExtensionSpec;
  readonly cli: string | undefined;
  readonly spawn: SpawnPlan | undefined;
  readonly preview: Omit<IdePreview, "previewId">;
}

export function extensionFor(key: string | undefined): ExtensionSpec | undefined {
  const wanted = key ?? DEFAULT_EXTENSION;
  return isExtensionKey(wanted) ? EXTENSIONS[wanted] : undefined;
}

/** What `freevibe ide --editor <id> --extension <key> --print` would show, as data. */
export async function idePlan(spec: EditorSpec, extension: ExtensionSpec, machine: DetectContext, config: UserConfig, redact: (text: string) => string): Promise<IdePlan> {
  const cli = await locateEditorCli(spec, machine);
  const args = installArgs(extension.id, machine.env);
  const spawn = cli !== undefined ? await spawnPlanFor(cli, spec, args, machine) : undefined;
  const ctx = planContext(machine, config, "coder", false);
  const steps = extension.steps(ctx).map((step) => ({ es: redact(step.es), en: redact(step.en) }));
  return {
    spec,
    extension,
    cli,
    spawn,
    preview: { editor: spec.name, extension: extension.name, installable: spawn !== undefined, command: redact(`"${cli ?? spec.commands[0] ?? spec.id}" ${args.join(" ")}`), steps },
  };
}
