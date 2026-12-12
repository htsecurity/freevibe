/**
 * S8 Ayuda (P81): `/meta` carries the TUI's short `/ayuda` groups and the titles of every `/ayuda todo`
 * group, so the web's help shows the same commands in the same groups.
 */
import { describe, expect, it } from "vitest";
import { HELP_COMMANDS } from "../src/app/views/help.js";
import { commandMeta, helpMeta } from "../src/web/routes/meta.js";

describe("helpMeta", () => {
  it("names only commands /meta lists, and gives every command's group a title", () => {
    const help = helpMeta();
    const ids = new Set(commandMeta().map((command) => command.id));
    expect(help.key.map((group) => group.title.es)).toEqual(["Empezar", "Tu trabajo", "Más"]);
    for (const group of help.key) for (const id of group.ids) expect(ids.has(id), id).toBe(true);
    const titled = new Set(help.groups.map((group) => group.id));
    for (const command of HELP_COMMANDS) expect(titled.has(command.group), command.id).toBe(true);
    expect(help.groups.find((group) => group.id === "app")?.title).toEqual({ en: "App & System", es: "App y Sistema" });
  });
});
