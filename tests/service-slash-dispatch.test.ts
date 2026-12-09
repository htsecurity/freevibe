/**
 * slash-dispatch.ts (web spec §1.2, D8; S3 part 1): every HELP_COMMANDS id routes to what the web does
 * with it (WEB_PARITY: an action, a panel, an info card), and an argument the shared parsers reject is
 * refused with the TUI's usage words. The parsers moved here from the TUI's command modules, which
 * re-export them, so both clients read `/modo completo`, `/esfuerzo alto` or `/sandbox aplicar` alike.
 */
import { describe, expect, it } from "vitest";
import * as modeCommand from "../src/app/commands/mode.js";
import * as sandboxCommand from "../src/app/commands/sandbox.js";
import { HELP_COMMAND_IDS, WEB_PARITY } from "../src/agent/service/parity.js";
import { dispatchSlash, parseEffort, sandboxActionFor, sessionModeFor } from "../src/agent/service/slash-dispatch.js";

describe("shared parsers", () => {
  it("modes, Full by any of its names", () => {
    expect(["completo", "FULL", "total"].map(sessionModeFor)).toEqual(["full", "full", "full"]);
    expect(["manual", "editar", "auto", "plan", "nada"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto", "plan", undefined]);
  });

  it("effort in es and en", () => {
    expect(["bajo", "medium", "ALTO", "máximo", "xhigh", "mucho"].map(parseEffort)).toEqual(["low", "medium", "high", "max", "max", undefined]);
  });

  it("sandbox subcommands in es and en; nothing from the prototype", () => {
    expect(["aplicar", "apply", "parar-vm", "red", "Entrar", "toString", "__proto__"].map(sandboxActionFor)).toEqual(["apply", "apply", "vm-stop", "net", "enter", undefined, undefined]);
  });

  it("the TUI command modules re-export them", () => {
    expect(modeCommand.sessionModeFor).toBe(sessionModeFor);
    expect(sandboxCommand.sandboxActionFor).toBe(sandboxActionFor);
  });
});

describe("dispatchSlash", () => {
  it("routes every help id the way WEB_PARITY says (bare command)", () => {
    for (const id of HELP_COMMAND_IDS) expect(dispatchSlash(id, "").kind, id).toBe(WEB_PARITY[id].web);
  });

  it("carries a parsed argument", () => {
    expect(dispatchSlash("/modo", "completo")).toEqual({ kind: "panel", id: "/modo", value: { mode: "full" } });
    expect(dispatchSlash("/esfuerzo", "alto")).toEqual({ kind: "panel", id: "/esfuerzo", value: { effort: "high" } });
    expect(dispatchSlash("/sandbox", "aplicar")).toEqual({ kind: "panel", id: "/sandbox", value: { sandbox: "apply", rest: "" } });
    expect(dispatchSlash("/sandbox", "net offline")).toEqual({ kind: "panel", id: "/sandbox", value: { sandbox: "net", rest: "offline" } });
    expect(dispatchSlash("/maxcost", "5")).toEqual({ kind: "panel", id: "/maxcost", value: { maxcost: { kind: "set", usd: 5 } } });
    expect(dispatchSlash("/nuevo", "")).toEqual({ kind: "action", id: "/nuevo" });
  });

  it("refuses an argument the parser rejects, with the usage in es and en", () => {
    for (const [id, arg] of [["/modo", "rapido"], ["/esfuerzo", "mucho"], ["/sandbox", "volar"], ["/maxcost", "abc"]] as const) {
      const outcome = dispatchSlash(id, arg);
      expect(outcome.kind, id).toBe("refused");
      if (outcome.kind === "refused") {
        expect(outcome.message.es.length).toBeGreaterThan(0);
        expect(outcome.message.en.length).toBeGreaterThan(0);
      }
    }
  });
});
